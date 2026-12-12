import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendWhatsAppMessage } from "../_shared/whatsapp-client.ts";
import { logNodeExecution } from "../_shared/workflow-execution-log.ts";
import { rejectUnlessUserOrService } from "../_shared/inbound-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const MAX_DELAY_MS = 20000;

interface ExecuteDispatchRequest {
  campaignId: string;
  sequenceId: string;
  contactPhone: string;
  contactName?: string;
  contactId?: string;
  customFields?: Record<string, string>;
  // For resumed executions
  executionId?: string;
  startFromStepIndex?: number;
}

interface DispatchStep {
  id: string;
  step_type: string;
  step_order: number;
  message_type: string | null;
  message_content: string | null;
  message_media_url: string | null;
  message_buttons: unknown[] | null;
  delay_value: number | null;
  delay_unit: string | null;
  condition_type: string | null;
  condition_config: Record<string, unknown> | null;
}

interface InstanceData {
  id: string;
  name: string;
  phone: string;
  provider: string;
  external_instance_id: string;
  external_instance_token: string;
  status: string;
}

interface CampaignData {
  id: string;
  name: string;
  status: string;
  instance_id: string;
  user_id: string;
  instances: InstanceData;
}

// ============= Formatting helpers =============

const formatLineBreaks = (text: string | null | undefined): string | null => {
  if (!text) return null;
  return text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
};

const getActionForMessageType = (messageType: string | null): string => {
  const actionMap: Record<string, string> = {
    text: "message.send_text",
    image: "message.send_image",
    video: "message.send_video",
    ptv: "message.send_ptv",
    audio: "message.send_audio",
    document: "message.send_document",
    sticker: "message.send_sticker",
    location: "message.send_location",
    contact: "message.send_contact",
    buttons: "message.send_buttons",
    list: "message.send_list",
    poll: "message.send_poll",
    media: "message.send_media",
  };
  return actionMap[messageType || "text"] || "message.send_text";
};

// Converte um passo salvo pelo DispatchSequenceBuilder no config que o whatsapp-client entende.
// Texto: message_content; botões: message_content + message_buttons; lista: message_content;
// mídia (image/video/audio/document/...): message_media_url + message_content como legenda.
const buildStepConfig = (step: DispatchStep): Record<string, unknown> => {
  const type = step.message_type || "text";
  const content = formatLineBreaks(step.message_content) || "";

  if (type === "text" || type === "message") {
    return { content, text: content };
  }
  if (type === "buttons") {
    return { text: content, content, buttons: Array.isArray(step.message_buttons) ? step.message_buttons : [] };
  }
  if (type === "list") {
    return { text: content, content, title: "", buttonText: "Selecionar" };
  }

  const config: Record<string, unknown> = {
    url: step.message_media_url || "",
    caption: content,
  };
  if (type === "document") {
    const fromUrl = (step.message_media_url || "").split("?")[0].split("/").pop() || "";
    config.filename = decodeURIComponent(fromUrl) || "document";
  }
  return config;
};

interface VariableContext {
  contactName: string;
  contactPhone: string;
  campaignName: string;
  customFields: Record<string, string>;
}

// Variáveis aceitas na tela de sequências de disparo ({nome}, {telefone}, {email}) e no
// seletor geral ({{name}}, {{phone}}); campos personalizados por {campo} ou {{campo}}.
const replaceVariables = (text: string, ctx: VariableContext): string => {
  const values: Record<string, string> = {
    nome: ctx.contactName,
    name: ctx.contactName,
    primeiro_nome: ctx.contactName.split(" ")[0] || "",
    first_name: ctx.contactName.split(" ")[0] || "",
    telefone: ctx.contactPhone,
    phone: ctx.contactPhone,
    email: ctx.customFields.email || "",
    campanha: ctx.campaignName,
    campaign: ctx.campaignName,
  };
  for (const [key, value] of Object.entries(ctx.customFields)) {
    if (value !== undefined && value !== null && !(key in values)) values[key] = String(value);
  }
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}|\{([\w.-]+)\}/g, (match, doubleKey, singleKey) => {
    const key = String(doubleKey || singleKey);
    return key in values ? values[key] : match;
  });
};

const applyVariablesToConfig = (config: Record<string, unknown>, ctx: VariableContext): void => {
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return replaceVariables(value, ctx);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = visit(v);
      return out;
    }
    return value;
  };
  for (const key of Object.keys(config)) {
    if (key === "url") continue; // não mexe em URLs de mídia
    config[key] = visit(config[key]);
  }
};

const calculateDelayMs = (value: number | null, unit: string | null): number => {
  const amount = Number(value) || 0;
  if (amount <= 0) return 0;
  switch (unit) {
    case "seconds": return amount * 1000;
    case "hours": return amount * 3600000;
    case "days": return amount * 86400000;
    case "minutes":
    default: return amount * 60000;
  }
};

// Espera a confirmação de entrega (webhook_events) antes do próximo passo, para manter a ordem.
async function waitForMessageDelivery(supabase: any, messageId?: string | null, zaapId?: string | null, timeoutMs = 5000) {
  const ids = [messageId, zaapId].filter((id): id is string => typeof id === "string" && /^[\w.:@-]+$/.test(id));
  if (ids.length === 0) return false;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const { data, error } = await supabase
      .from("webhook_events")
      .select("event_type, raw_event")
      .in("message_id", ids);

    if (!error && data && data.length > 0) {
      for (const event of data) {
        const status = event.raw_event?.body?.status;
        if (
          status === "SENT" || status === "DELIVERED" || status === "READ" ||
          ["message_status", "message_received", "message_delivered", "message_read", "played", "read_by_me"].includes(event.event_type)
        ) {
          return true;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  console.log(`[DispatchSequence] Sem confirmação de entrega para ${ids.join(",")}; seguindo após pausa de segurança.`);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  return false;
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  const unauthorized = await rejectUnlessUserOrService(req, corsHeaders);
  if (unauthorized) return unauthorized;

  const startTime = Date.now();

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = (await req.json().catch(() => ({}))) as Partial<ExecuteDispatchRequest> & {
      startFromNodeId?: string;
      triggerContext?: Record<string, unknown>;
    };

    const sequenceId = body.sequenceId;
    const trigger = body.triggerContext || {};
    const contactPhone = String(body.contactPhone || trigger.respondentPhone || trigger.contactPhone || "").replace(/\D/g, "");
    const contactName = String(body.contactName || trigger.respondentName || trigger.contactName || "");
    const contactId = body.contactId;
    const customFields = (body.customFields || {}) as Record<string, string>;
    const executionId = body.executionId;
    let startFromStepIndex = typeof body.startFromStepIndex === "number" ? body.startFromStepIndex : undefined;
    const startFromNodeId = body.startFromNodeId;
    const isResumed = Boolean(executionId && (startFromStepIndex !== undefined || startFromNodeId));

    if (!sequenceId || !contactPhone) {
      return jsonResponse({ error: "sequenceId e contactPhone são obrigatórios" }, 400);
    }

    // Algumas chamadas (ex.: execute-call-action) mandam só a sequência: a campanha vem dela.
    let campaignId = body.campaignId;
    if (!campaignId) {
      const { data: sequenceRow } = await supabase
        .from("dispatch_sequences")
        .select("campaign_id")
        .eq("id", sequenceId)
        .maybeSingle();
      campaignId = sequenceRow?.campaign_id;
      if (!campaignId) return jsonResponse({ error: "Sequence not found" }, 404);
    }

    console.log(`[DispatchSequence] Start: sequence=${sequenceId} campaign=${campaignId} contact=${contactPhone}${isResumed ? ` (resume ${executionId})` : ""}`);

    // Get campaign with instance
    const { data: campaign, error: campaignError } = await supabase
      .from("dispatch_campaigns")
      .select(`
        id, name, status, instance_id, user_id,
        instances!inner(
          id, name, phone, provider,
          external_instance_id, external_instance_token, status
        )
      `)
      .eq("id", campaignId)
      .single();

    if (campaignError || !campaign) {
      console.error("[DispatchSequence] Campaign not found:", campaignError);
      return new Response(
        JSON.stringify({ error: "Campaign not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const typedCampaign = campaign as unknown as CampaignData;
    const instance = typedCampaign.instances;
    const userId = typedCampaign.user_id;

    if (instance.status !== "connected") {
      return new Response(
        JSON.stringify({ error: "Instance is not connected" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get sequence steps
    const { data: steps, error: stepsError } = await supabase
      .from("dispatch_sequence_steps")
      .select("*")
      .eq("sequence_id", sequenceId)
      .order("step_order", { ascending: true });

    if (stepsError || !steps || steps.length === 0) {
      console.log("[DispatchSequence] No steps found for sequence, returning gracefully");
      return new Response(
        JSON.stringify({ success: true, warning: "No steps found for this sequence", stepsProcessed: 0, stepsFailed: 0, totalSteps: 0 }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const typedSteps = steps as DispatchStep[];

    // Retomada por passo específico (manage-workflow-execution manda o id do passo).
    if (startFromNodeId) {
      const nodeIndex = typedSteps.findIndex((s) => s.id === startFromNodeId);
      if (nodeIndex >= 0) startFromStepIndex = nodeIndex;
    }

    // Get webhook config
    const { data: webhookConfig } = await supabase
      .from("webhook_configs")
      .select("url, is_active")
      .eq("user_id", userId)
      .eq("category", "messages")
      .maybeSingle();

    const webhookUrl = (webhookConfig?.is_active && webhookConfig?.url)
      ? webhookConfig.url
      : "";

    console.log(`[DispatchSequence] ${typedSteps.length} steps, webhook: ${webhookUrl}`);

    let stepsProcessed = isResumed ? (startFromStepIndex || 0) : 0;
    let stepsFailed = 0;
    const startIndex = isResumed ? (startFromStepIndex || 0) : 0;

    // If resumed, mark as running
    if (isResumed && executionId) {
      await supabase
        .from("sequence_executions")
        .update({ status: "running", updated_at: new Date().toISOString() })
        .eq("id", executionId);
    }

    // Workflow execution history: one row per real run, reused across pause/resume
    // (via the same executionId) so a single logical run shows up as one entry
    // in the Execuções tab.
    let workflowExecutionId: string = crypto.randomUUID();
    try {
      if (isResumed && executionId) {
        workflowExecutionId = executionId;
        await supabase.from("workflow_executions").update({ status: "running" }).eq("id", workflowExecutionId);
      } else {
        const { data: newExecution, error: newExecutionError } = await supabase
          .from("workflow_executions")
          .insert({
            user_id: userId,
            campaign_id: campaignId,
            sequence_id: sequenceId,
            sequence_type: "dispatch",
            status: "running",
            trigger_type: "dispatch",
            trigger_payload: { contactPhone, contactName: contactName || "", contactId: contactId || null, customFields: customFields || {} },
          })
          .select("id")
          .single();
        if (newExecutionError) throw newExecutionError;
        if (newExecution?.id) workflowExecutionId = newExecution.id;
      }
    } catch (err) {
      console.error("[DispatchSequence] Failed to create/resume workflow_executions row (non-fatal):", err);
    }

    for (let i = startIndex; i < typedSteps.length; i++) {
      const step = typedSteps[i];
      const nodeStartedAt = new Date();

      console.log(`[DispatchSequence] Processing step ${i + 1}/${typedSteps.length}: ${step.step_type}`);

      // Handle DELAY steps
      if (step.step_type === "delay") {
        const delayMs = calculateDelayMs(step.delay_value, step.delay_unit);

        if (delayMs > MAX_DELAY_MS) {
          // Long delay - persist and pause
          const resumeAt = new Date(Date.now() + delayMs);
          console.log(`[DispatchSequence] ⏱️ Long delay: ${delayMs}ms. Pausing until ${resumeAt.toISOString()}`);

          const { data: savedExecution, error: saveError } = await supabase
            .from("sequence_executions")
            // upsert: numa execução retomada a linha já existe e só muda de passo/horário.
            .upsert({
              id: workflowExecutionId, // reuse the same id as workflow_executions so resume can correlate them
              user_id: userId,
              campaign_id: campaignId,
              sequence_id: sequenceId,
              trigger_context: { contactPhone, contactName: contactName || "", contactId: contactId || null, customFields: customFields || {}, campaignType: "dispatch" },
              current_node_index: i + 1,
              nodes_data: typedSteps,
              destinations: [{ phone: contactPhone, name: contactName || "" }],
              status: "paused",
              resume_at: resumeAt.toISOString(),
              nodes_processed: stepsProcessed,
              nodes_failed: stepsFailed,
            })
            .select()
            .single();

          if (saveError) {
            console.error("[DispatchSequence] Failed to save execution state:", saveError);
            const effectiveDelay = Math.min(delayMs, MAX_DELAY_MS);
            await new Promise(resolve => setTimeout(resolve, effectiveDelay));
          } else {
            console.log(`[DispatchSequence] ✅ Execution ${savedExecution.id} paused`);
            await logNodeExecution(supabase, {
              executionId: workflowExecutionId, userId, nodeId: step.id, nodeType: "delay",
              status: "success", startedAt: nodeStartedAt,
              output: { scheduled: true, resumeAt: resumeAt.toISOString() },
            });
            await supabase.from("workflow_executions").update({ status: "waiting" }).eq("id", workflowExecutionId);
            return new Response(
              JSON.stringify({ success: true, status: "paused", executionId: savedExecution.id, resumeAt: resumeAt.toISOString(), stepsProcessed }),
              { headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        } else if (delayMs > 0) {
          console.log(`[DispatchSequence] ⏱️ Short delay: ${delayMs}ms`);
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }

        await logNodeExecution(supabase, {
          executionId: workflowExecutionId, userId, nodeId: step.id, nodeType: "delay",
          status: "success", startedAt: nodeStartedAt,
          output: { waitedMs: Math.min(delayMs, MAX_DELAY_MS) },
        });
        stepsProcessed++;
        continue;
      }

      // Handle MESSAGE steps
      if (step.step_type === "message") {
        const action = getActionForMessageType(step.message_type);
        const config = buildStepConfig(step);

        // Apply dynamic variable substitution
        const varCtx: VariableContext = {
          contactName: contactName || "",
          contactPhone: contactPhone,
          campaignName: typedCampaign.name,
          customFields: (customFields || {}) as Record<string, string>,
        };
        applyVariablesToConfig(config, varCtx);

        const payload = {
          action,
          node: {
            id: step.id,
            type: step.message_type || "text",
            order: step.step_order,
            config,
          },
          campaign: {
            id: typedCampaign.id,
            name: typedCampaign.name,
          },
          instance: {
            id: instance.id,
            name: instance.name,
            phone: instance.phone || "",
            provider: instance.provider,
            externalId: instance.external_instance_id || "",
            externalToken: instance.external_instance_token || "",
          },
          destination: {
            phone: contactPhone,
            jid: `${contactPhone}@s.whatsapp.net`,
            name: contactName || "",
          },
        };

        try {
          const sendStart = Date.now();
          const result = await sendWhatsAppMessage(payload);
 
          const responseTimeMs = Date.now() - sendStart;
          const responseData = result.details || result;
 
          // Log to dispatch_sequence_logs AND group_message_logs in parallel
          const logStatus = result.ok ? "sent" : "failed";
          const logError = result.ok ? null : `HTTP ${result.status}: ${JSON.stringify(responseData)}`;
          const now = new Date().toISOString();

          await Promise.all([
            supabase.from("dispatch_sequence_logs").insert({
              user_id: userId,
              sequence_id: sequenceId,
              step_id: step.id,
              contact_id: contactId || null,
              status: logStatus,
              sent_at: now,
              error_message: logError,
            }),
            (async () => {
              const { error: gmlError } = await supabase.from("group_message_logs").insert({
                group_campaign_id: campaignId,
                user_id: userId,
                recipient_phone: contactPhone,
                status: logStatus,
                sent_at: now,
                sequence_id: sequenceId,
                node_type: step.message_type || "text",
                node_order: step.step_order,
                campaign_name: typedCampaign.name,
                group_name: contactName || "",
                instance_name: instance.name,
                instance_id: instance.id,
                error_message: logError,
                response_time_ms: responseTimeMs,
                payload: {
                  ...payload,
                  providerUrl: result.requestUrl,
                  providerBody: result.requestBody,
                  curl: result.curl,
                } as any,
              });
              if (gmlError) {
                console.error("[DispatchSequence] group_message_logs insert FAILED:", JSON.stringify(gmlError));
              }
            })(),
          ]);

          if (result.ok) {
            console.log(`[DispatchSequence] ✅ Step ${step.step_order} sent to ${contactPhone} (${responseTimeMs}ms)`);
            stepsProcessed++;
            await logNodeExecution(supabase, {
              executionId: workflowExecutionId, userId, nodeId: step.id, nodeType: step.message_type || "text",
              status: "success", startedAt: nodeStartedAt,
              input: config, output: { status: logStatus, responseTimeMs },
            });

            // Wait for message delivery to ensure sequential receipt
            await waitForMessageDelivery(supabase, result.messageId, result.zaapId);
          } else {
            console.error(`[DispatchSequence] ❌ Step ${step.step_order} failed: HTTP ${result.status}`);
            stepsFailed++;
            await logNodeExecution(supabase, {
              executionId: workflowExecutionId, userId, nodeId: step.id, nodeType: step.message_type || "text",
              status: "error", startedAt: nodeStartedAt,
              input: config, error: { message: `HTTP ${result.status}`, details: responseData },
            });
            // Respect the order and stop the sequence on failure
            break;
          }
        } catch (err) {
          stepsFailed++;
          console.error(`[DispatchSequence] ❌ Error sending step ${step.step_order}:`, err);

          const errMsg = err instanceof Error ? err.message : "Unknown error";
          await logNodeExecution(supabase, {
            executionId: workflowExecutionId, userId, nodeId: step.id, nodeType: step.message_type || "text",
            status: "error", startedAt: nodeStartedAt,
            input: config, error: { message: errMsg },
          });
          await Promise.all([
            supabase.from("dispatch_sequence_logs").insert({
              user_id: userId,
              sequence_id: sequenceId,
              step_id: step.id,
              contact_id: contactId || null,
              status: "failed",
              error_message: errMsg,
            }),
            (async () => {
              const { error: gmlError } = await supabase.from("group_message_logs").insert({
                group_campaign_id: campaignId,
                user_id: userId,
                recipient_phone: contactPhone,
                status: "failed",
                sent_at: new Date().toISOString(),
                sequence_id: sequenceId,
                node_type: step.message_type || "text",
                node_order: step.step_order,
                campaign_name: typedCampaign.name,
                group_name: contactName || "",
                instance_name: instance.name,
                instance_id: instance.id,
                error_message: errMsg,
              });
              if (gmlError) {
                console.error("[DispatchSequence] group_message_logs insert FAILED:", JSON.stringify(gmlError));
              }
            })(),
          ]);
          // Respect the order and stop the sequence on failure
          break;
        }
      }
    }

    // If resumed, mark execution as completed
    if (isResumed && executionId) {
      await supabase
        .from("sequence_executions")
        .update({
          status: stepsFailed === 0 ? "completed" : "partial",
          nodes_processed: stepsProcessed,
          nodes_failed: stepsFailed,
          updated_at: new Date().toISOString(),
        })
        .eq("id", executionId);
    }

    // Update contact progress if contactId provided
    if (contactId) {
      await supabase
        .from("dispatch_campaign_contacts")
        .update({
          current_step: typedSteps.length,
          sequence_completed_at: new Date().toISOString(),
          status: "completed",
        })
        .eq("id", contactId);
    }

    // Finalize this run's workflow_executions row (observability, non-fatal)
    try {
      await supabase.from("workflow_executions")
        .update({
          status: stepsFailed === 0 ? "success" : "error",
          finished_at: new Date().toISOString(),
          duration_ms: Date.now() - startTime,
          error_message: stepsFailed > 0 ? `${stepsFailed} step(s) failed` : null,
        })
        .eq("id", workflowExecutionId);
    } catch (err) {
      console.error("[DispatchSequence] Failed to finalize workflow_executions row (non-fatal):", err);
    }

    const elapsed = Date.now() - startTime;
    const allSucceeded = stepsFailed === 0 && stepsProcessed > 0;
    console.log(`[DispatchSequence] ${allSucceeded ? '✅' : '⚠️'} Complete: ${stepsProcessed} processed, ${stepsFailed} failed (${elapsed}ms)`);

    return new Response(
      JSON.stringify({
        success: allSucceeded,
        stepsProcessed,
        stepsFailed,
        totalSteps: typedSteps.length,
        elapsedMs: elapsed,
        ...(stepsFailed > 0 ? { error: `${stepsFailed} step(s) failed to send via webhook` } : {}),
      }),
      { status: allSucceeded ? 200 : 207, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error) {
    console.error("[DispatchSequence] Fatal error:", error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
