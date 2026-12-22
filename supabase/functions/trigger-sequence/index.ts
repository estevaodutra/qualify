// deploy: 2026-05-13
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isDefaultGroupVariable, nodeCustomDestination, parseMessageDestination } from "../_shared/workflow-rules.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface FieldMapping {
  sourceField: string;
  variableName: string;
}

interface TriggerConfig {
  fieldMappings?: FieldMapping[];
  webhookId?: string;
}

interface MessageSequence {
  id: string;
  name: string;
  active: boolean;
  group_campaign_id: string;
  user_id: string;
  trigger_type: string;
  trigger_config: TriggerConfig | null;
}

interface GroupCampaign {
  id: string;
  name: string;
  instance_id: string | null;
  config?: Record<string, unknown>;
}

/**
 * Extract a value from a nested object using dot notation path
 * e.g., extractField({ user: { name: "João" } }, "user.name") returns "João"
 */
function extractField(payload: Record<string, unknown>, path: string): string {
  const value = path.split('.').reduce((obj: unknown, key: string) => {
    if (obj && typeof obj === 'object' && key in (obj as Record<string, unknown>)) {
      return (obj as Record<string, unknown>)[key];
    }
    return undefined;
  }, payload);
  
  // Convert to string, handling different types
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * Apply field mappings to extract custom fields from payload
 */
function applyFieldMappings(
  payload: Record<string, unknown>,
  mappings: FieldMapping[]
): Record<string, string> {
  const customFields: Record<string, string> = {};
  
  for (const mapping of mappings) {
    const value = extractField(payload, mapping.sourceField);
    customFields[mapping.variableName] = value;
  }
  
  return customFields;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** Janela em que o MESMO conteúdo reenviado por um sistema externo conta como repetição. */
const REPEATED_REQUEST_MS = 10_000;

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Blocos cujo resultado volta na resposta do webhook: só com eles quem chamou precisa esperar o fluxo. */
const RESPONDING_NODES = ["webhook_response", "create_group", "group_create"];

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const url = new URL(req.url);
    
    // Parse the incoming payload first
    let payload: Record<string, unknown> = {};
    const bodyText = await req.text();
    let bodyProblem: string | null = null;
    if (bodyText.trim()) {
      try {
        let parsed = JSON.parse(bodyText);
        // O N8N pode mandar o item dentro de uma lista.
        if (Array.isArray(parsed)) parsed = parsed.length === 1 ? parsed[0] : { items: parsed };
        if (parsed && typeof parsed === "object") payload = parsed;
        else bodyProblem = "Os dados recebidos não são um objeto JSON.";
      } catch (parseError) {
        console.error("[TriggerSequence] Failed to parse JSON payload:", parseError);
        bodyProblem = "Os dados recebidos não são um JSON válido.";
      }
    }

    // Extract sequence ID from URL path, search params, or payload
    const pathParts = url.pathname.split('/').filter(Boolean);
    const lastPathPart = pathParts[pathParts.length - 1];
    
    const sequenceId = (lastPathPart && lastPathPart !== "trigger-sequence") 
      ? lastPathPart 
      : (url.searchParams.get("id") || url.searchParams.get("sequenceId") || (payload.sequenceId as string) || (payload.sequence_id as string));

    if (!sequenceId) {
      return new Response(
        JSON.stringify({ 
          error: "Sequence ID is required (either in URL path /trigger-sequence/{sequence-id}, query param ?id=..., or payload sequenceId)",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    console.log(`[TriggerSequence] Received request for sequence: ${sequenceId}`);

    // Extract triggerId if provided (used to select specific branch from trigger node)
    const triggerIdFromUrl = url.searchParams.get("triggerId");

    console.log(`[TriggerSequence] Payload received:`, JSON.stringify(payload).substring(0, 500));

    // Fetch the sequence
    let effectiveSequenceId = sequenceId;
    let { data: sequence, error: sequenceError } = await supabase
      .from("message_sequences")
      .select("id, name, active, group_campaign_id, user_id, company_id, trigger_type, trigger_config")
      .eq("id", effectiveSequenceId)
      .maybeSingle();

    if (!sequence) {
      const { data: wfDef } = await supabase
        .from("workflow_definitions")
        .select("source_id")
        .eq("id", sequenceId)
        .maybeSingle();
      if (wfDef?.source_id) {
        effectiveSequenceId = wfDef.source_id;
        const res = await supabase
          .from("message_sequences")
          .select("id, name, active, group_campaign_id, user_id, company_id, trigger_type, trigger_config")
          .eq("id", effectiveSequenceId)
          .maybeSingle();
        sequence = res.data;
      }
    }

    if (!sequence) {
      console.error("[TriggerSequence] Sequence not found:", sequenceError);
      return new Response(
        JSON.stringify({ error: "Sequence not found", sequenceId }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const typedSequence = sequence as MessageSequence;
    // Teste manual só quando o editor diz que é teste. Antes, qualquer chamada com triggerId (inclusive
    // os disparos automáticos por palavra-chave, negócio e webhook) contava como teste: fluxo
    // desativado rodava mesmo assim e, sem telefone, mandava para um número qualquer.
    const isManualTest = (payload.triggerContext as any)?.isTest === true || (payload as any).isTest === true;

    // Validate sequence is active (unless this is a manual test from the editor)
    if (!typedSequence.active && !isManualTest) {
      return new Response(
        JSON.stringify({ error: "Sequence is not active", sequenceId }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Sistema externo (N8N etc.): a recusa só acontece com o fluxo inexistente ou desligado (acima). Daqui em
    // diante o recebimento é confirmado e o que der errado aparece na aba Execuções do fluxo.
    const fromN8n = /n8n|axios/i.test(req.headers.get("user-agent") || "");
    const isInternalCall = (!fromN8n && req.headers.get("authorization") === `Bearer ${supabaseServiceKey}`)
      || !!payload.triggerContext || !!payload.resumedExecution || !!payload.startFromNodeId || isManualTest;

    const recordFailure = async (message: string, context: Record<string, unknown> = {}) => {
      if (payload.resumedExecution || payload.executionId || payload.startFromNodeId) return;
      const now = new Date().toISOString();
      const { error } = await supabase.from("workflow_executions").insert({
        user_id: typedSequence.user_id,
        campaign_id: typedSequence.group_campaign_id || typedSequence.id,
        sequence_id: typedSequence.id,
        sequence_type: "message",
        status: "error",
        trigger_type: "webhook",
        trigger_payload: { ...context, webhookPayload: { received_at: now, method: req.method, body: bodyProblem ? { texto_recebido: bodyText.slice(0, 5000) } : payload } },
        started_at: now,
        finished_at: now,
        duration_ms: 0,
        error_message: message,
      });
      if (error) console.error("[TriggerSequence] Não foi possível registrar a falha:", error);
    };

    const runSequence = async (): Promise<Response> => {
    if (bodyProblem) {
      await recordFailure(bodyProblem);
      return json({ error: bodyProblem }, 400);
    }

    // Fetch the legacy campaign for backwards compatibility (fallback instance_id)
    const { data: campaign } = await supabase
      .from("group_campaigns")
      .select("id, name, instance_id, config, company_id, user_id")
      .eq("id", typedSequence.group_campaign_id)
      .maybeSingle();

    let typedCampaign = (campaign || {}) as GroupCampaign;
    if (!typedCampaign.id) {
      // Auto-upsert into group_campaigns to satisfy foreign key constraint!
      await supabase
        .from("group_campaigns")
        .upsert({
          id: typedSequence.id,
          name: typedSequence.name || "Default Workflow Campaign",
          user_id: typedSequence.user_id,
          status: "active",
        }, {
          onConflict: "id"
        });
      typedCampaign = {
        id: typedSequence.id,
        name: typedSequence.name || "Default Workflow Campaign",
        instance_id: null,
      };
    }
    let triggerConfig = (typedSequence.trigger_config as Record<string, unknown>) || {};
    const effectiveTriggerId = (triggerIdFromUrl || payload.triggerId || payload.trigger_id) as string | undefined;
    let resolvedTriggerId: string | undefined = effectiveTriggerId;

    try {
      const { data: trigNode } = await supabase
        .from("sequence_nodes")
        .select("config")
        .eq("sequence_id", typedSequence.id)
        .in("node_type", ["trigger", "webhook"])
        .maybeSingle();

      if (trigNode?.config) {
        const nodeCfg = trigNode.config as Record<string, any>;
        const nodeTriggerConfig = nodeCfg.triggerConfig || {};
        const triggers = nodeCfg.triggers || [];
        const isChainedFromWorkflow = !!(payload.triggerContext as any)?.parentWorkflowId;
        const matchedTrig = effectiveTriggerId 
          ? triggers.find((t: any) => t.id === effectiveTriggerId)
          : (isChainedFromWorkflow 
              ? (triggers.find((t: any) => t.type === "action") || (triggers.length > 0 ? triggers[0] : null))
              : (triggers.find((t: any) => t.type === "webhook" || t.type === "api") || (triggers.length > 0 ? triggers[0] : null)));

        if (matchedTrig?.id) {
          resolvedTriggerId = matchedTrig.id;
        }

        triggerConfig = {
          ...nodeTriggerConfig,
          ...(matchedTrig?.config || {}),
          ...triggerConfig,
          destinationMode: triggerConfig.destinationMode || nodeTriggerConfig.destinationMode || nodeCfg.destinationMode,
          instanceIds: triggerConfig.instanceIds || nodeTriggerConfig.instanceIds || nodeCfg.instanceIds,
          instanceId: triggerConfig.instanceId || nodeTriggerConfig.instanceId || nodeCfg.instanceId,
          selectedGroupJids: triggerConfig.selectedGroupJids || nodeTriggerConfig.selectedGroupJids || nodeCfg.selectedGroupJids,
          groupScope: triggerConfig.groupScope || nodeTriggerConfig.groupScope || nodeCfg.groupScope,
        };
      }
    } catch (e) {
      console.warn("[TriggerSequence] Could not fetch sequence_nodes config:", e);
    }

    // Check existing linked groups in campaign_groups table for this workflow
    const { data: existingLinkedGroups } = await supabase
      .from("campaign_groups")
      .select("group_jid, group_name, instance_id")
      .in("campaign_id", [typedSequence.id, typedSequence.group_campaign_id, typedCampaign.id].filter(Boolean));

    const hasLinkedGroups = existingLinkedGroups && existingLinkedGroups.length > 0;

    // ── Deduplication guard (best-effort) ───────────────────────────────────
    // Prevent the same sequence from firing multiple times within 15 seconds.
    // Chained workflow executions and explicit skipDedupe bypass this guard.
    const isChainedTrigger = !!payload.skipDedupe || !!(payload.triggerContext as any)?.parentWorkflowId;
    if (!isInternalCall && !payload.skipDedupe) {
      // Sistema externo: só o mesmo conteúdo repetido é duplicado. Antes, sem telefone nem grupo nos dados,
      // QUALQUER disparo em 30 s era descartado: o segundo pedido sumia.
      try {
        const requestHash = await sha256(`${url.search}|${bodyText}`);
        const { data: repeated } = await supabase
          .from("sequence_executions")
          .select("id")
          .eq("sequence_id", typedSequence.id)
          .eq("trigger_context->>requestHash", requestHash)
          .gte("created_at", new Date(Date.now() - REPEATED_REQUEST_MS).toISOString())
          .limit(1);
        if (repeated && repeated.length > 0) {
          console.log(`[TriggerSequence] Mesmo conteúdo recebido agora há pouco para ${typedSequence.id}; ignorado.`);
          return json({ success: true, deduplicated: true, message: "Sequence already triggered recently" });
        }
        // Também é o que o botão "Capturar Último Disparo" lê: guarda os dados recebidos.
        await supabase.from("sequence_executions").insert({
          sequence_id: typedSequence.id,
          campaign_id: typedCampaign.id || typedSequence.id,
          user_id: typedSequence.user_id,
          status: "processing",
          trigger_context: { requestHash, webhookPayload: { body: payload } },
          destinations: [],
          nodes_data: [],
          nodes_processed: 0,
          nodes_failed: 0,
          current_node_index: 0,
        });
      } catch (dedupeErr) {
        console.warn("[TriggerSequence] Deduplication check failed (non-fatal):", dedupeErr);
      }
    } else if (!isChainedTrigger) {
      try {
        const dedupeWindow = new Date(Date.now() - 30000).toISOString();
        const rawTargetPhone = (payload.phone as string) || (payload.senderPhone as string) || (payload.from_phone as string) || (payload.triggerContext as any)?.respondentPhone;
        const cleanTargetPhone = rawTargetPhone ? String(rawTargetPhone).replace(/\D/g, "") : null;

        // Grupo de destino informado na requisição: a deduplicação passa a valer por grupo,
        // para que disparos simultâneos para grupos diferentes não se bloqueiem.
        const GROUP_KEYS = ["group_jid", "groupJid", "group_id", "groupId", "chat_id", "link_do_grupo"];
        const looksLikeGroup = (v: unknown): string | null => {
          if (typeof v !== "string" && typeof v !== "number") return null;
          const s = String(v).trim();
          const digits = s.replace(/\D/g, "");
          if (!digits) return null;
          if (s.includes("@g.us") || s.includes("-group") || (/^\d+$/.test(s) && digits.length >= 15)) return digits;
          return null;
        };
        const findGroupDigits = (obj: unknown, depth = 0): string | null => {
          if (!obj || typeof obj !== "object" || depth > 6) return null;
          for (const k of GROUP_KEYS) {
            const found = looksLikeGroup((obj as Record<string, unknown>)[k]);
            if (found) return found;
          }
          for (const v of Object.values(obj as Record<string, unknown>)) {
            const found = findGroupDigits(v, depth + 1);
            if (found) return found;
          }
          return null;
        };
        const cleanTargetGroup = findGroupDigits(payload);

        // 1. Verificar deduplicação em workflow_executions
        let wfDedupeQuery = supabase
          .from("workflow_executions")
          .select("id, created_at")
          .eq("sequence_id", typedSequence.id)
          .gte("created_at", dedupeWindow);

        if (cleanTargetPhone) {
          wfDedupeQuery = wfDedupeQuery.or(`trigger_payload->>respondentPhone.ilike.%${cleanTargetPhone}%,trigger_payload->>phone.ilike.%${cleanTargetPhone}%,trigger_payload->>senderPhone.ilike.%${cleanTargetPhone}%`);
        }
        if (cleanTargetGroup) {
          wfDedupeQuery = wfDedupeQuery.ilike("trigger_payload->>groupJid", `%${cleanTargetGroup}%`);
        }

        const { data: recentWfExec } = await wfDedupeQuery.limit(1).maybeSingle();
        if (recentWfExec) {
          console.log(`[TriggerSequence] Deduplicated (workflow_executions) — sequence ${sequenceId} already triggered at ${recentWfExec.created_at} for phone ${cleanTargetPhone || 'all'}`);
          return new Response(
            JSON.stringify({ success: true, deduplicated: true, message: "Sequence already triggered recently" }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        // 2. Verificar deduplicação em sequence_executions
        let dedupeQuery = supabase
          .from("sequence_executions")
          .select("id, created_at")
          .eq("sequence_id", typedSequence.id)
          .gte("created_at", dedupeWindow);

        if (cleanTargetPhone) {
          dedupeQuery = dedupeQuery.or(`trigger_context->>respondentPhone.ilike.%${cleanTargetPhone}%,trigger_context->>senderPhone.ilike.%${cleanTargetPhone}%`);
        }
        if (cleanTargetGroup) {
          dedupeQuery = dedupeQuery.ilike("trigger_context->>groupJid", `%${cleanTargetGroup}%`);
        }

        const { data: recentExec } = await dedupeQuery.limit(1).maybeSingle();

        if (recentExec) {
          console.log(`[TriggerSequence] Deduplicated — sequence ${sequenceId} already triggered at ${recentExec.created_at} for phone ${cleanTargetPhone || 'all'}`);
          return new Response(
            JSON.stringify({ success: true, deduplicated: true, message: "Sequence already triggered recently" }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        // Insert lock record with phone so concurrent calls for different leads are not blocked
        await supabase.from("sequence_executions").insert({
          sequence_id: typedSequence.id,
          campaign_id: typedCampaign.id || typedSequence.id,
          user_id: typedSequence.user_id,
          status: "processing",
          trigger_context: {
            ...(cleanTargetPhone ? { respondentPhone: cleanTargetPhone } : {}),
            ...(cleanTargetGroup ? { groupJid: `${cleanTargetGroup}@g.us` } : {}),
          },
          destinations: [],
          nodes_data: [],
          nodes_processed: 0,
          nodes_failed: 0,
          current_node_index: 0,
        });
      } catch (dedupeErr) {
        console.warn("[TriggerSequence] Deduplication check failed (non-fatal):", dedupeErr);
      }
    }
    // ── End deduplication guard ──────────────────────────────────────────────

    const webhookPayload = {
      received_at: new Date().toISOString(),
      method: req.method,
      headers: Object.fromEntries(req.headers.entries()),
      query_params: Object.fromEntries(url.searchParams.entries()),
      body: payload,
    };

    // Apply field mappings from trigger_config
    const fieldMappings = (triggerConfig as any).fieldMappings || [];
    const customFields = applyFieldMappings(payload, fieldMappings);

    // Fallback: auto-map simple top-level payload keys that aren't already mapped
    for (const [key, value] of Object.entries(payload)) {
      if (!(key in customFields) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
        customFields[key] = String(value);
      }
    }

    console.log(`[TriggerSequence] Applied ${fieldMappings.length} field mappings + fallback keys:`, customFields);

    // Check if payload contains destination phone for private sending
    let destinationPhone = (payload.phone as string) || (payload.senderPhone as string) || (payload.from_phone as string) ||
                           customFields.phone || customFields["destination.phone"] || customFields["lead.phone"] || customFields.to ||
                           extractField(payload, "destination.phone") ||
                           extractField(payload, "lead.phone") ||
                           extractField(payload, "phone") ||
                           extractField(payload, "to");

    if (destinationPhone) {
      destinationPhone = String(destinationPhone).replace(/\D/g, "");
    }

    // Declarado antes do uso: em fluxos sem destinationMode, ler antes do const derrubava a função inteira.
    const selectedGroupJids = (triggerConfig as Record<string, unknown>).selectedGroupJids as string[] | undefined;

    const isGroupMode = triggerConfig.destinationMode === "groups" || 
                        (triggerConfig.destinationMode !== "individual" && triggerConfig.destinationMode !== "private" && (
                          triggerConfig.isGroup === true ||
                          hasLinkedGroups || 
                          (selectedGroupJids && selectedGroupJids.length > 0)
                        ));

    const instanceId = (payload.instanceId as string) || (payload.triggerContext as any)?.instanceId || (triggerConfig as Record<string, unknown>).instanceId as string | undefined;
    const instanceIds = (payload.instanceIds as string[]) || (payload.triggerContext as any)?.instanceIds || (triggerConfig as Record<string, unknown>).instanceIds as string[] | undefined;
    let primaryInstanceId = instanceId || (instanceIds && instanceIds.length > 0 ? instanceIds[0] : undefined);

    // If no instance specified in trigger config or payload, check sequence_nodes first
    if (!primaryInstanceId && (typedSequence.id || sequenceId)) {
      const targetSeqId = typedSequence.id || sequenceId;
      const { data: seqNodes } = await supabase
        .from("sequence_nodes")
        .select("config, node_type, node_order")
        .eq("sequence_id", targetSeqId)
        .order("node_order", { ascending: true });

      if (seqNodes && seqNodes.length > 0) {
        for (const n of seqNodes) {
          const cfg = (n.config || {}) as Record<string, any>;
          if (cfg.instanceId) {
            primaryInstanceId = cfg.instanceId;
            console.log(`[TriggerSequence] Inferred primaryInstanceId ${primaryInstanceId} from sequence node ${n.node_order} (${n.node_type})`);
            break;
          }
          if (Array.isArray(cfg.instanceIds) && cfg.instanceIds.length > 0) {
            primaryInstanceId = cfg.instanceIds[0];
            console.log(`[TriggerSequence] Inferred primaryInstanceId ${primaryInstanceId} from sequence node instanceIds pool`);
            break;
          }
        }
      }
    }

    // Sem conexão definida: usa o número em que o contato já conversa (conversa mais recente com uma
    // conexão ativa). Antes pegava a primeira conexão da empresa, e o lead recebia de outro número,
    // abrindo uma segunda conversa.
    if (!primaryInstanceId && !isGroupMode) {
      const rawPhone = String(destinationPhone || "").replace(/\D/g, "");
      const companyIdForConv = typedSequence.company_id || typedCampaign.company_id;
      if (rawPhone.length >= 8 && companyIdForConv) {
        try {
          const { data: convs } = await supabase
            .from("chat_conversations")
            .select("instance_id, last_message_at, instances!inner(status)")
            .eq("company_id", companyIdForConv)
            .like("contact_phone", `%${rawPhone.slice(-8)}`)
            .not("instance_id", "is", null)
            .order("last_message_at", { ascending: false, nullsFirst: false })
            .limit(5);
          const live = (convs || []).find((c: any) => c.instances?.status === "connected");
          if (live?.instance_id) {
            primaryInstanceId = live.instance_id;
            console.log(`[TriggerSequence] Conexão da conversa do contato: ${primaryInstanceId}`);
          }
        } catch (convErr) {
          console.warn("[TriggerSequence] Falha ao achar a conexão da conversa (segue com a padrão):", convErr);
        }
      }
    }

    // If still no instance specified in config, resolve active connected instance for company/user
    if (!primaryInstanceId) {
      const companyId = typedSequence.company_id || typedCampaign.company_id;
      let instQuery = supabase
        .from("instances")
        .select("id, name, status");
        
      if (companyId) {
        instQuery = instQuery.eq("company_id", companyId);
      } else if (typedSequence.user_id) {
        instQuery = instQuery.eq("user_id", typedSequence.user_id);
      }
      
      const { data: availableInsts } = await instQuery.limit(10);
      if (availableInsts && availableInsts.length > 0) {
        const connectedInst = availableInsts.find(i => i.status === "connected");
        primaryInstanceId = (connectedInst || availableInsts[0]).id;
        console.log(`[TriggerSequence] Auto-selected connected instance ${primaryInstanceId} (${(connectedInst || availableInsts[0]).name})`);
      }
    }

    if (!isGroupMode && !destinationPhone) {
      if (isManualTest) {
        // Sem número fixo de reserva: o teste vai para o próprio número da conexão, ou não vai.
        let testPhone = "";
        if (primaryInstanceId) {
          const { data: inst } = await supabase
            .from("instances")
            .select("phone")
            .eq("id", primaryInstanceId)
            .maybeSingle();
          if (inst?.phone) {
            testPhone = inst.phone.replace(/\D/g, "");
          }
        }
        destinationPhone = testPhone;
        console.log(`[TriggerSequence] Manual test: falling back to destinationPhone = ${destinationPhone}`);
      } else {
        console.warn(`[TriggerSequence] Individual conversation mode, but no destination phone found in payload. Proceeding anyway because phone might be mapped in a subsequent FIELD_OP node.`);
        destinationPhone = "";
      }
    }

    const groupScope = (triggerConfig as Record<string, unknown>).groupScope as "all" | "selected" | undefined;

    const shouldSendToGroup = isGroupMode && !triggerConfig.sendPrivate;
    let targetGroups: { group_jid: string; group_name: string | null; instance_id: string | null }[] = [];
    // Todos os blocos de mensagem têm destino próprio: uma execução só, e cada bloco resolve o seu.
    let everyMessageHasDestination = false;

    if (shouldSendToGroup) {
      // Helper para buscar chaves recursivamente em payloads aninhados
      const findDeepValue = (obj: any, targetKey: string): any => {
        if (!obj || typeof obj !== "object") return undefined;
        if (obj[targetKey] !== undefined) return obj[targetKey];
        for (const k of Object.keys(obj)) {
          if (typeof obj[k] === "object" && obj[k] !== null) {
            const found = findDeepValue(obj[k], targetKey);
            if (found !== undefined) return found;
          }
        }
        return undefined;
      };

      const getNestedProp = (obj: any, path: string): any =>
        path.split(".").reduce((current: any, part) => (current === undefined || current === null ? undefined : current[part]), obj);

      // Helper para resolver variáveis de template tipo {{body.data.reseller.custom_fields.link_do_grupo}}
      const resolveTplFromPayload = (tpl: string): string | null => {
        if (!tpl || typeof tpl !== "string") return null;
        const match = tpl.match(/\{\{([^{}]+)\}\}/) || tpl.match(/\{([^{}]+)\}/);
        if (!match) {
          const trimmed = tpl.trim();
          return trimmed ? trimmed : null;
        }
        const rawPath = match[1].trim();
        const lastKey = rawPath.split(".").pop() || rawPath;
        const val = getNestedProp(webhookPayload, rawPath)
          ?? getNestedProp(payload, rawPath)
          ?? getNestedProp(payload, rawPath.replace(/^body\./, ""))
          ?? getNestedProp(payload, rawPath.replace(/^body\.data\./, ""))
          ?? getNestedProp(payload, rawPath.replace(/^body\.data\.reseller\./, ""))
          ?? findDeepValue(payload, lastKey);
        return val ? String(val).trim() : null;
      };

      // 1. Verifica se os nós do fluxo possuem destino customizado (ex: {{custom_fields.link_do_grupo}})
      let nodeSpecifiedGroup: string | null = null;
      try {
        const { data: allSeqNodes } = await supabase
          .from("sequence_nodes")
          .select("config, node_type")
          .eq("sequence_id", typedSequence.id);

        const messageNodes = (allSeqNodes || []).filter((sn: any) => sn.node_type === "content");
        everyMessageHasDestination = messageNodes.length > 0 && messageNodes.every((sn: any) => {
          const own = nodeCustomDestination(sn.config);
          return own !== "" && !isDefaultGroupVariable(own);
        });
        for (const sn of allSeqNodes || []) {
          const destTpl = nodeCustomDestination(sn.config);
          const parsed = destTpl ? parseMessageDestination(resolveTplFromPayload(destTpl)) : null;
          if (parsed?.ok && parsed.isGroup) {
            nodeSpecifiedGroup = parsed.jid;
            break;
          }
        }
      } catch (errNodes) {
        console.warn("[TriggerSequence] Could not pre-fetch sequence nodes for custom destination:", errNodes);
      }

      // 2. Verifica se o payload do webhook informou um ID/JID de grupo diretamente
      const payloadSpecifiedGroup = payload.group_jid 
        || payload.groupJid 
        || payload.group_id 
        || payload.groupId 
        || payload.chat_id 
        || payload.link_do_grupo
        || (payload.body && (payload.body.group_jid || payload.body.group_id || payload.body.chat_id || payload.body.groupJid || payload.body.link_do_grupo))
        || (payload.data && (payload.data.group_jid || payload.data.group_id || payload.data.chat_id || payload.data.groupJid || payload.data.link_do_grupo))
        || findDeepValue(payload, "link_do_grupo")
        || findDeepValue(payload, "group_jid")
        || findDeepValue(payload, "group_id")
        || findDeepValue(payload, "chat_id");

      const rawGroupTarget = nodeSpecifiedGroup || (everyMessageHasDestination ? null : payloadSpecifiedGroup);

      if (rawGroupTarget) {
        const parsedTarget = parseMessageDestination(rawGroupTarget);
        let cleanGroupJid = parsedTarget.ok && parsedTarget.isGroup ? parsedTarget.jid : String(rawGroupTarget).trim();
        if (!cleanGroupJid.includes("@")) {
          const digits = cleanGroupJid.replace(/\D/g, "");
          cleanGroupJid = `${digits}@g.us`;
        }
        const cleanDigits = cleanGroupJid.replace("-group", "").replace("@g.us", "").replace(/\D/g, "");

        // O grupo informado na requisição (ou no destino customizado do nó) é sempre aceito:
        // o fluxo não filtra por grupos/pastas configurados. Se o envio falhar, o erro é devolvido.
        // Aqui só buscamos nome e instância do grupo para enriquecer o disparo.
        const linkedMatch = (existingLinkedGroups || []).find((g) => {
          const gClean = (g.group_jid || "").replace("-group", "").replace("@g.us", "").replace(/\D/g, "");
          return gClean && gClean === cleanDigits;
        });

        let groupName: string | null = linkedMatch?.group_name || null;
        let groupInstanceId: string | null = linkedMatch?.instance_id || null;

        if (!linkedMatch) {
          try {
            const groupCompanyId = typedSequence.company_id || typedCampaign.company_id;
            let gcQuery = supabase
              .from("group_campaigns")
              .select("id, name, group_name, group_jid, instance_id")
              .or(`group_jid.eq.${cleanGroupJid},group_jid.ilike.%${cleanDigits}%`);
            if (groupCompanyId) gcQuery = gcQuery.eq("company_id", groupCompanyId);
            const { data: gc } = await gcQuery.limit(1).maybeSingle();
            if (gc) {
              groupName = gc.group_name || gc.name || null;
              groupInstanceId = gc.instance_id || null;
            }
          } catch (e) {
            console.warn("[TriggerSequence] Could not fetch group_campaigns metadata:", e);
          }
        }

        targetGroups = [{
          group_jid: cleanGroupJid,
          group_name: groupName || ("Grupo " + cleanDigits),
          instance_id: groupInstanceId || primaryInstanceId || null,
        }];
        console.log(`[TriggerSequence] 🎯 Grupo informado na requisição (${cleanGroupJid}). Enviando SOMENTE para ele.`);
      } else if (everyMessageHasDestination) {
        console.log("[TriggerSequence] Os blocos têm destino próprio: uma execução, sem os grupos padrão.");
      } else if (selectedGroupJids && selectedGroupJids.length > 0) {
        // Target ALL groups configured in selectedGroupJids
        // Deduplicate by numeric identifier so both 123-group and 123@g.us aren't duplicated
        const seenNumeric = new Set<string>();
        const uniqueJids: string[] = [];

        for (const rawJid of selectedGroupJids) {
          if (!rawJid) continue;
          const cleanNumeric = rawJid.replace(/\D/g, "");
          if (cleanNumeric) {
            if (seenNumeric.has(cleanNumeric)) continue;
            seenNumeric.add(cleanNumeric);
          }
          uniqueJids.push(rawJid);
        }

        targetGroups = uniqueJids.map((jid) => {
          const cleanNumeric = jid.replace(/\D/g, "");
          const linked = (existingLinkedGroups || []).find((g) =>
            g.group_jid === jid || (cleanNumeric && g.group_jid?.replace(/\D/g, "") === cleanNumeric)
          );
          return {
            group_jid: jid,
            group_name: linked?.group_name || null,
            instance_id: linked?.instance_id || primaryInstanceId || null,
          };
        });
        console.log(`[TriggerSequence] Resolved ${targetGroups.length} target group(s) directly from selectedGroupJids (deduped from ${selectedGroupJids.length})`);
      } else if (existingLinkedGroups && existingLinkedGroups.length > 0) {
        targetGroups = existingLinkedGroups.map((g) => ({
          group_jid: g.group_jid,
          group_name: g.group_name,
          instance_id: g.instance_id || primaryInstanceId || null,
        }));
        console.log(`[TriggerSequence] Group scope "${groupScope || 'all'}" resolved ${targetGroups.length} target group(s) from campaign_groups`);
      }
    }

    const respondentName = extractField(payload, "name") || extractField(payload, "user.name") || (payload.name as string) || (payload.senderName as string) || "";
    
    // Auto-create lead if in private mode
    let resolvedLeadId = null;
    let resolvedCompanyId = typedSequence.company_id || typedCampaign.company_id;
    
    // Fallback: If companyId is missing, fetch it from the user's profile
    if (!resolvedCompanyId && typedSequence.user_id) {
      const { data: userProfile } = await supabase
        .from("users")
        .select("company_id")
        .eq("id", typedSequence.user_id)
        .maybeSingle();
      if (userProfile?.company_id) {
        resolvedCompanyId = userProfile.company_id;
        console.log(`[TriggerSequence] Fetched company_id ${resolvedCompanyId} from users table as fallback.`);
      }
    }

    if (!shouldSendToGroup && destinationPhone) {
      if (resolvedCompanyId) {
        const { data: existingLead } = await supabase
          .from("leads")
          .select("id")
          .eq("company_id", resolvedCompanyId)
          .eq("phone", destinationPhone)
          .maybeSingle();

        if (existingLead) {
          resolvedLeadId = existingLead.id;
        } else {
          resolvedLeadId = null;
          console.log(`[TriggerSequence] ℹ️ Lead com telefone ${destinationPhone} não existe no banco (empresa ${resolvedCompanyId}). Criação automática desativada; o fluxo utilizará a ação Criar Lead.`);
        }
      }
    }

    // Build the list of (respondentJid, respondentName, groupJid) destinations
    const destinations = shouldSendToGroup
      ? targetGroups.map((g) => ({ respondentJid: g.group_jid, respondentName: g.group_name || "", groupJid: g.group_jid, instanceId: g.instance_id || primaryInstanceId || null }))
      : [{ 
          respondentJid: destinationPhone.includes('@') ? destinationPhone : `${destinationPhone}@s.whatsapp.net`, 
          respondentName: respondentName || destinationPhone, 
          groupJid: (payload.group_jid as string) || "", 
          instanceId: primaryInstanceId || null 
        }];

    console.log(`[TriggerSequence] Resolved ${destinations.length} destination(s) for this trigger`);

    // Sem grupo padrão o fluxo roda do mesmo jeito: quem não tiver para onde enviar falha dentro dele, com o motivo.
    const noDefaultDestination = destinations.length === 0;
    if (noDefaultDestination) {
      destinations.push({ respondentJid: "", respondentName: respondentName || "", groupJid: "", instanceId: primaryInstanceId || null });
    }

    const executeUrl = `${supabaseUrl}/functions/v1/execute-message`;
    const results: Array<{ groupJid: string; success: boolean; executeResult?: unknown; error?: unknown }> = [];

    // Sequential (not Promise.all) to avoid bursting the WhatsApp provider's
    // rate limits when fanning out to several groups at once.
    for (const dest of destinations) {
      const triggerContext: Record<string, unknown> = {
        respondentPhone: destinationPhone,
        respondentName: dest.respondentName,
        respondentJid: dest.respondentJid,
        groupJid: dest.groupJid,
        instanceId: dest.instanceId || primaryInstanceId || null,
        instanceIds: instanceIds && instanceIds.length > 0 ? instanceIds : (primaryInstanceId ? [primaryInstanceId] : []),
        sendPrivate: !shouldSendToGroup,
        ...(noDefaultDestination ? { noDefaultDestination: true } : {}),
        ...(isInternalCall ? {} : { externalRequest: true }),
        customFields,
        webhookPayload,
        leadId: resolvedLeadId,
        companyId: resolvedCompanyId,
        triggerId: resolvedTriggerId || triggerIdFromUrl || payload.triggerId || payload.trigger_id,
      };

      const executePayload = {
        campaignId: typedCampaign.id || typedSequence.id,
        sequenceId: typedSequence.id,
        startFromNodeId: payload.startFromNodeId || (payload.triggerContext as any)?.resumeNodeId || undefined,
        resumedExecution: payload.resumedExecution || !!payload.startFromNodeId || !!(payload.triggerContext as any)?.resumedFromUserInput || undefined,
        executionId: payload.executionId || undefined,
        triggerContext: {
          ...triggerContext,
          ...(payload.triggerContext || {}),
        },
      };

      console.log(`[TriggerSequence] Calling execute-message with:`, JSON.stringify(executePayload).substring(0, 500));

      const executeResponse = await fetch(executeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${supabaseServiceKey}`
        },
        body: JSON.stringify(executePayload)
      });

      const responseText = await executeResponse.text();
      let executeResult;
      try {
        executeResult = JSON.parse(responseText);
      } catch {
        executeResult = { raw: responseText };
      }

      if (!executeResponse.ok) {
        console.error("[TriggerSequence] Failed to execute sequence for", dest.groupJid || "private", "Status:", executeResponse.status, "Body:", responseText);
        const failure = String(executeResult?.error || executeResult?.message || responseText || `HTTP ${executeResponse.status}`);
        if (!executeResult?.executionId) await recordFailure(failure, { groupJid: dest.groupJid, customFields });
        results.push({ groupJid: dest.groupJid, success: false, error: failure });
        continue;
      }

      results.push({ groupJid: dest.groupJid, success: true, executeResult });
    }

    console.log(`[TriggerSequence] Sequence executed for ${results.length} destination(s):`, JSON.stringify(results).substring(0, 500));

    const anyFailed = results.some((r) => !r.success);
    const allFailed = results.length > 0 && results.every((r) => !r.success);

    if (allFailed) {
      return new Response(
        JSON.stringify({
          error: "Failed to execute sequence",
          details: results[0]?.error,
          results,
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Se algum nó do tipo "webhook_response" foi executado, retorna a resposta configurada nele
    const customResp = results.find(r => r.executeResult?.customResponse)?.executeResult?.customResponse;
    if (customResp) {
      const respStatus = Number(customResp.status || 200);
      const respBody = customResp.body !== undefined ? customResp.body : customResp;
      console.log(`[TriggerSequence] 📤 Devolvendo resposta configurada pelo nó webhook_response (status ${respStatus})`);
      return new Response(
        typeof respBody === "string" ? respBody : JSON.stringify(respBody),
        {
          status: respStatus,
          headers: {
            ...corsHeaders,
            "Content-Type": customResp.contentType || "application/json",
          },
        }
      );
    }

    const firstCreatedGroup = results.find(r => r.executeResult?.createdGroup)?.executeResult?.createdGroup
      || results[0]?.executeResult?.createdGroup;

    return new Response(
      JSON.stringify({
        success: true,
        message: anyFailed ? "Sequence triggered with some failures" : "Sequence triggered successfully",
        sequenceId: typedSequence.id,
        sequenceName: typedSequence.name,
        campaignId: typedCampaign.id,
        campaignName: typedCampaign.name,
        customFieldsApplied: Object.keys(customFields),
        ...(firstCreatedGroup ? {
          group: firstCreatedGroup,
          groupId: firstCreatedGroup.id,
          groupJid: firstCreatedGroup.jid,
          groupName: firstCreatedGroup.name,
          groupPhoto: firstCreatedGroup.photoUrl,
          groupInviteLink: firstCreatedGroup.inviteLink,
        } : {}),
        results,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
    };

    if (isInternalCall) return await runSequence();

    const running = runSequence().catch(async (runError) => {
      const message = runError instanceof Error ? runError.message : "Erro desconhecido";
      console.error("[TriggerSequence] Falha ao executar o fluxo:", runError);
      await recordFailure(`O fluxo não pôde ser executado: ${message}`).catch(() => undefined);
      return json({ error: message }, 500);
    });

    const received = { received: true, sequenceId: typedSequence.id, sequenceName: typedSequence.name };
    const { data: respondingNodes } = await supabase
      .from("sequence_nodes")
      .select("id")
      .eq("sequence_id", typedSequence.id)
      .in("node_type", RESPONDING_NODES)
      .limit(1);

    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime;
    if (!respondingNodes?.length && runtime?.waitUntil) {
      runtime.waitUntil(running);
      return json({ success: true, ...received, message: "Recebido. O fluxo está rodando; acompanhe na aba Execuções." });
    }

    const response = await running;
    if (response.ok) return response;
    const failure = await response.json().catch(() => ({}));
    return json({
      success: false,
      ...received,
      message: "Recebido, mas o fluxo falhou. Veja o motivo na aba Execuções.",
      error: failure.details || failure.message || failure.error || null,
    });

  } catch (error) {
    console.error("[TriggerSequence] Unexpected error:", error);
    return new Response(
      JSON.stringify({ 
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Unknown error"
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
