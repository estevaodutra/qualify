import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendWhatsAppMessage } from "../_shared/whatsapp-client.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};



// ============= Types =============

interface PollResponseRequest {
  message_id: string;
  instance_id: string;
  group_jid: string;
  respondent: {
    phone: string;
    name?: string;
    jid?: string;
  };
  response: {
    option_index: number;
    option_text: string;
  };
  timestamp: string;
  _raw_event?: Record<string, unknown>; // Payload original do provedor for forwardRawBody
}

interface PollMessage {
  id: string;
  user_id: string;
  node_id: string;
  sequence_id: string;
  campaign_id: string;
  group_jid: string;
  instance_id: string;
  question_text: string;
  options: string[];
  option_actions: Record<string, PollActionConfig>;
}

interface PollActionConfig {
  actionType: string;
  config: Record<string, unknown>;
}

interface InstanceData {
  id: string;
  name: string;
  phone: string;
  provider: string;
  external_instance_id: string;
  external_instance_token: string;
}

// ============= Helper Functions =============

const replaceVariables = (text: string, variables: Record<string, string>): string => {
  let result = text;
  for (const [key, value] of Object.entries(variables)) {
    result = result.replace(new RegExp(`{{${key}}}`, "g"), value || "");
  }
  return result;
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ============= Main Handler =============

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Parse request
    const body: PollResponseRequest = await req.json();
    const { message_id, instance_id, group_jid, respondent, response, timestamp } = body;

    console.log(`[HandlePollResponse] Received vote for message ${message_id}, option ${response.option_index}`);

    // Validate required fields
    if (!message_id || (!respondent?.phone && !(respondent as any)?.lid) || response?.option_index === undefined) {
      return new Response(
        JSON.stringify({ 
          success: false, 
          error: "Missing required fields: message_id, respondent.phone or respondent.lid, response.option_index" 
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ----------------------------------------------------
    // Robust LID -> Phone Resolution for WAHA & WhatsApp
    // ----------------------------------------------------
    let respondentPhone = String(respondent?.phone || "").trim();
    let respondentLid: string | null = (respondent as any)?.lid || null;

    if (respondentPhone.includes("@lid")) {
      respondentLid = respondentPhone;
      respondentPhone = "";
    }

    if (respondentLid) {
      console.log(`[HandlePollResponse] Respondent passed with @lid "${respondentLid}". Querying database for phone number...`);
      const lidDigits = respondentLid.replace(/\D/g, "");
      const orClause = `lid.eq.${respondentLid},lid.eq.${lidDigits},lid.eq.${lidDigits}@lid,lid.ilike.%${lidDigits}%`;

      // 1. Query leads table by lid
      const { data: leadMatch } = await supabase
        .from("leads")
        .select("phone, name")
        .or(orClause)
        .not("phone", "is", null)
        .limit(1)
        .maybeSingle();

      if (leadMatch?.phone) {
        respondentPhone = leadMatch.phone.replace(/\D/g, "");
        if (!respondent.name && leadMatch.name) respondent.name = leadMatch.name;
        console.log(`[HandlePollResponse] ✅ Resolved phone "${respondentPhone}" from leads table for lid "${respondentLid}"`);
      } else {
        // 2. Query group_members table by lid
        const { data: memberMatch } = await supabase
          .from("group_members")
          .select("phone, name")
          .or(orClause)
          .not("phone", "is", null)
          .limit(1)
          .maybeSingle();

        if (memberMatch?.phone) {
          respondentPhone = memberMatch.phone.replace(/\D/g, "");
          if (!respondent.name && memberMatch.name) respondent.name = memberMatch.name;
          console.log(`[HandlePollResponse] ✅ Resolved phone "${respondentPhone}" from group_members table for lid "${respondentLid}"`);
        } else {
          console.warn(`[HandlePollResponse] ⚠️ Could not find phone number for lid "${respondentLid}" in database.`);
        }
      }
    }

    const cleanDigits = respondentPhone.split("@")[0].replace(/\D/g, "");
    if (cleanDigits.length >= 8) {
      respondentPhone = cleanDigits;
    }

    // Assign resolved phone number back to respondent
    respondent.phone = respondentPhone;

    if (!respondent.phone) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "PHONE_NOT_FOUND_FOR_LID",
          message: `Telefone não encontrado no banco de dados para o LID '${respondentLid}'. Sincronize os participantes do grupo primeiro.`,
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Extract short ID suffix if serialized (e.g., true_120363412175102479@g.us_3EB0D3E0502029992AB91C -> 3EB0D3E0502029992AB91C)
    const shortId = message_id.includes("_") ? message_id.split("_").pop()! : message_id;

    // Find the poll message by full message_id, zaap_id, or shortId
    const { data: pollMessage, error: pollError } = await supabase
      .from("poll_messages")
      .select("*")
      .or(`message_id.eq.${message_id},zaap_id.eq.${message_id},zaap_id.eq.${shortId},message_id.ilike.%${shortId}%`)
      .limit(1)
      .maybeSingle();

    if (pollError || !pollMessage) {
      console.log(`[HandlePollResponse] Poll message not found for message_id: ${message_id}`);
      return new Response(
        JSON.stringify({ 
          success: false, 
          error: "POLL_NOT_FOUND",
          message: "Poll message not found" 
        }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const typedPoll = pollMessage as PollMessage;

    // Resolve stable option ID and label from poll_messages.options
    const rawOptions = typedPoll.options || [];
    let selectedOptionId = "";
    let selectedOptionLabel = response.option_text || "";

    if (Array.isArray(rawOptions)) {
      const optItem = rawOptions[response.option_index] || rawOptions.find((o: any) => {
        const lbl = typeof o === "string" ? o : o?.label;
        return lbl && response.option_text && lbl.toLowerCase() === response.option_text.toLowerCase();
      });

      if (typeof optItem === "string") {
        selectedOptionId = `poll_opt_${response.option_index + 1}`;
        selectedOptionLabel = optItem;
      } else if (optItem && typeof optItem === "object") {
        selectedOptionId = (optItem as any).id || `poll_opt_${response.option_index + 1}`;
        selectedOptionLabel = (optItem as any).label || response.option_text || "";
      }
    }
    if (!selectedOptionId) {
      selectedOptionId = `poll_opt_${response.option_index + 1}`;
    }

    console.log(`[HandlePollResponse] Resolved voted option ID: "${selectedOptionId}", label: "${selectedOptionLabel}" for message ${message_id}`);

    // Check deduplication - has this user already voted for this option and resumed the workflow?
    const { data: existingResponse } = await supabase
      .from("poll_responses")
      .select("id, action_executed")
      .eq("poll_message_id", typedPoll.id)
      .eq("respondent_phone", respondent.phone)
      .eq("option_index", response.option_index)
      .maybeSingle();

    if (existingResponse?.action_executed) {
      console.log(`[HandlePollResponse] Duplicate vote: workflow already resumed for respondent ${respondent.phone}`);
      return new Response(
        JSON.stringify({ 
          success: true, 
          message: "Workflow execution already resumed for this vote",
          data: { already_executed: true, selectedOptionId }
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const optionActions = typedPoll.option_actions || {};
    const actionConfig = optionActions[String(response.option_index)] as PollActionConfig | undefined;

    // Create or update poll response record
    const { data: responseRecord, error: responseError } = await supabase
      .from("poll_responses")
      .upsert({
        user_id: typedPoll.user_id,
        poll_message_id: typedPoll.id,
        respondent_phone: respondent.phone,
        respondent_name: respondent.name || null,
        respondent_jid: respondent.jid || null,
        option_index: response.option_index,
        option_text: selectedOptionLabel || response.option_text || "",
        action_type: actionConfig?.actionType || "workflow_branch",
        responded_at: timestamp || new Date().toISOString(),
      }, {
        onConflict: "poll_message_id,respondent_phone,option_index",
      })
      .select()
      .single();

    if (responseError) {
      console.error(`[HandlePollResponse] Error saving response:`, responseError);
      return new Response(
        JSON.stringify({ success: false, error: responseError.message }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Always attempt to resume workflow execution if sequence_id is present
    let workflowResumeResult: Record<string, unknown> | null = null;
    let workflowResumed = false;

    if (typedPoll.sequence_id) {
      console.log(`[HandlePollResponse] Triggering workflow continuation for sequence ${typedPoll.sequence_id}, node ${typedPoll.node_id}, output ${selectedOptionId}`);
      
      const triggerContext = {
        resumedFromPoll: true,
        resumeNodeId: typedPoll.node_id,
        pollMessageId: typedPoll.message_id,
        selectedOptionId,
        selectedOptionLabel,
        respondentPhone: respondent.phone,
        contactPhone: respondent.phone,
        respondentName: respondent.name || "",
        respondentJid: respondent.jid || `${respondent.phone}@s.whatsapp.net`,
        groupJid: group_jid,
        pollResponse: {
          poll_message_id: typedPoll.message_id,
          option_id: selectedOptionId,
          option_label: selectedOptionLabel,
          option_index: response.option_index,
          responded_at: timestamp || new Date().toISOString(),
        },
      };

      try {
        const executeResponse = await fetch(`${supabaseUrl}/functions/v1/execute-message`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${supabaseServiceKey}`,
          },
          body: JSON.stringify({
            campaignId: typedPoll.campaign_id,
            sequenceId: typedPoll.sequence_id,
            triggerContext,
          }),
        });

        workflowResumeResult = await executeResponse.json();
        workflowResumed = executeResponse.ok;
        console.log(`[HandlePollResponse] Workflow resume response:`, workflowResumeResult);
      } catch (resumeErr) {
        console.error(`[HandlePollResponse] Failed to resume workflow via execute-message:`, resumeErr);
      }
    }

    // Update response record with execution result
    await supabase
      .from("poll_responses")
      .update({
        action_executed: workflowResumed || (actionConfig && actionConfig.actionType !== "none"),
        action_result: { workflowResumeResult, actionConfig },
        executed_at: new Date().toISOString(),
      })
      .eq("id", responseRecord.id);

    // If workflow was resumed or legacy action is none, return success
    if (workflowResumed || !actionConfig || actionConfig.actionType === "none") {
      return new Response(
        JSON.stringify({
          success: true,
          message: workflowResumed ? "Workflow resumed for selected poll option" : "Response recorded",
          data: {
            selectedOptionId,
            selectedOptionLabel,
            workflowResumed,
            workflowResult: workflowResumeResult,
          }
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get instance data for webhook calls
    const { data: instance } = await supabase
      .from("instances")
      .select("id, name, phone, provider, external_instance_id, external_instance_token")
      .eq("id", typedPoll.instance_id)
      .single();

    // Get webhook configs
    const { data: webhookConfigs } = await supabase
      .from("webhook_configs")
      .select("category, url, is_active")
      .eq("user_id", typedPoll.user_id);



    // Variable replacement context
    const variables: Record<string, string> = {
      name: respondent.name || "",
      phone: respondent.phone,
      group: group_jid,
      option: response.option_text || typedPoll.options[response.option_index] || "",
    };

    // Execute action based on type
    let actionResult: Record<string, unknown> = {};
    let actionSuccess = false;

    try {
      const delaySeconds = (actionConfig.config.delaySeconds as number) || 0;
      if (delaySeconds > 0) {
        console.log(`[HandlePollResponse] Waiting ${delaySeconds}s before executing action`);
        await delay(Math.min(delaySeconds * 1000, 20000)); // Max 20s delay in edge function
      }

      switch (actionConfig.actionType) {
        case "start_sequence": {
          const sequenceId = actionConfig.config.sequenceId as string;
          const campaignId = actionConfig.config.campaignId as string || typedPoll.campaign_id;
          const sendPrivate = actionConfig.config.sendPrivate as boolean || false;
          
          if (sequenceId) {
            console.log(`[HandlePollResponse] Starting sequence ${sequenceId} for ${respondent.phone}`);
            const campaignType = actionConfig.config.campaignType as string || "group";
            
            if (campaignType === "dispatch") {
              const executeResponse = await fetch(`${supabaseUrl}/functions/v1/execute-dispatch-sequence`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${supabaseServiceKey}`,
                },
                body: JSON.stringify({
                  campaignId: campaignId,
                  sequenceId: sequenceId,
                  contactPhone: respondent.phone,
                  contactName: respondent.name || "",
                }),
              });
              actionResult = await executeResponse.json();
              actionSuccess = executeResponse.ok && actionResult.success !== false;
              console.log(`[HandlePollResponse] Dispatch sequence execution result:`, actionResult);
            } else {
              // Build trigger context with respondent data
              const triggerContext = {
                respondentPhone: respondent.phone,
                respondentName: respondent.name || "",
                respondentJid: respondent.jid || `${respondent.phone}@s.whatsapp.net`,
                groupJid: group_jid,
                pollOptionText: response.option_text || typedPoll.options[response.option_index] || "",
                sendPrivate: sendPrivate,
              };
              
              // Invoke execute-message function with triggerContext
              const executeResponse = await fetch(`${supabaseUrl}/functions/v1/execute-message`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${supabaseServiceKey}`,
                },
                body: JSON.stringify({
                  campaignId: campaignId,
                  sequenceId: sequenceId,
                  triggerContext: triggerContext,
                }),
              });

              actionResult = await executeResponse.json();
              actionSuccess = executeResponse.ok && actionResult.success !== false;
              console.log(`[HandlePollResponse] Group sequence execution result:`, actionResult);
            }
          } else {
            actionResult = { error: "No sequence ID configured" };
          }
        }
        break;
        case "send_private_message": {
          const content = replaceVariables(actionConfig.config.message as string || "", variables);
          const payload = {
            action: "message.send_text",
            node: {
              id: `poll_action_${responseRecord.id}`,
              type: "text",
              order: 0,
              config: {
                text: content,
                mediaUrl: actionConfig.config.mediaUrl || null,
                messageType: actionConfig.config.messageType || "text",
              },
            },
            campaign: {
              id: typedPoll.campaign_id,
              name: "",
            },
            instance: instance ? {
              id: instance.id,
              name: instance.name,
              phone: instance.phone || "",
              provider: instance.provider,
              externalId: instance.external_instance_id || "",
              externalToken: instance.external_instance_token || "",
            } : null,
            destination: {
              phone: respondent.phone,
              jid: respondent.jid || `${respondent.phone}@s.whatsapp.net`,
              name: respondent.name || "",
            },
          };

          const result = await sendWhatsAppMessage(payload as any);

          actionResult = { status: result.status, sent: result.ok };
          actionSuccess = result.ok;
          console.log(`[HandlePollResponse] Private message sent: ${actionSuccess}`);
          break;
        }

        case "add_tag": {
          const tagsToAdd = actionConfig.config.tags as string[] || [];
          
          // Find or create member in group_members
          const { data: member, error: memberError } = await supabase
            .from("group_members")
            .select("id, tags")
            .eq("group_campaign_id", typedPoll.campaign_id)
            .eq("phone", respondent.phone)
            .maybeSingle();

          if (member) {
            const existingTags = (member.tags as string[]) || [];
            const newTags = [...new Set([...existingTags, ...tagsToAdd])];
            
            await supabase
              .from("group_members")
              .update({ tags: newTags })
              .eq("id", member.id);
            
            actionResult = { tagsAdded: tagsToAdd, totalTags: newTags };
            actionSuccess = true;
          } else if (!memberError) {
            // Create new member entry
            const { data: { user } } = await supabase.auth.getUser();
            await supabase
              .from("group_members")
              .insert({
                user_id: typedPoll.user_id,
                group_campaign_id: typedPoll.campaign_id,
                phone: respondent.phone,
                name: respondent.name || null,
                tags: tagsToAdd,
              });
            
            actionResult = { tagsAdded: tagsToAdd, memberCreated: true };
            actionSuccess = true;
          }
          console.log(`[HandlePollResponse] Tags added: ${actionSuccess}`);
          break;
        }

        case "remove_from_group": {
          // Send message before if configured
          if (actionConfig.config.sendMessageBefore) {
            const message = replaceVariables(actionConfig.config.message as string || "", variables);
            
            await sendWhatsAppMessage({
              action: "message.send_text",
              node: { id: `pre_remove_${responseRecord.id}`, type: "text", order: 0, config: { text: message } },
              campaign: { id: typedPoll.campaign_id, name: "" },
              instance: instance ? {
                id: instance.id,
                name: instance.name,
                phone: instance.phone || "",
                provider: instance.provider,
                externalId: instance.external_instance_id || "",
                externalToken: instance.external_instance_token || "",
              } : null,
              destination: { phone: respondent.phone, jid: respondent.jid || `${respondent.phone}@s.whatsapp.net`, name: respondent.name || "" },
            } as any);
          }

          // Remove from group
          const removePayload = {
            action: "group.remove_participant",
            node: { id: `remove_${responseRecord.id}`, type: "group_remove_participant", order: 0, config: { phone: respondent.phone } },
            campaign: { id: typedPoll.campaign_id, name: "" },
            instance: instance ? {
              id: instance.id,
              name: instance.name,
              phone: instance.phone || "",
              provider: instance.provider,
              externalId: instance.external_instance_id || "",
              externalToken: instance.external_instance_token || "",
            } : null,
            destination: {
              phone: respondent.phone,
              jid: group_jid,
              name: respondent.name || "",
            },
          };

          const result = await sendWhatsAppMessage(removePayload as any);

          actionResult = { status: result.status, removed: result.ok };
          actionSuccess = result.ok;
          console.log(`[HandlePollResponse] Member removed: ${actionSuccess}`);
          break;
        }

        case "add_to_group": {
          const targetGroupJid = actionConfig.config.targetGroupJid as string;

          const addPayload = {
            action: "group.add_participant",
            node: { id: `add_${responseRecord.id}`, type: "group_add_participant", order: 0, config: { phone: respondent.phone } },
            campaign: { id: typedPoll.campaign_id, name: "" },
            instance: instance ? {
              id: instance.id,
              name: instance.name,
              phone: instance.phone || "",
              provider: instance.provider,
              externalId: instance.external_instance_id || "",
              externalToken: instance.external_instance_token || "",
            } : null,
            destination: {
              phone: respondent.phone,
              jid: targetGroupJid,
              name: respondent.name || "",
            },
          };

          const result = await sendWhatsAppMessage(addPayload as any);

          actionResult = { status: result.status, added: result.ok };
          actionSuccess = result.ok;

          // Send welcome message if configured
          if (actionSuccess && actionConfig.config.sendWelcome) {
            const welcomeMessage = replaceVariables(actionConfig.config.welcomeMessage as string || "", variables);
            
            await sendWhatsAppMessage({
              action: "message.send_text",
              node: { id: `welcome_${responseRecord.id}`, type: "text", order: 0, config: { text: welcomeMessage } },
              campaign: { id: typedPoll.campaign_id, name: "" },
              instance: instance ? {
                id: instance.id,
                name: instance.name,
                phone: instance.phone || "",
                provider: instance.provider,
                externalId: instance.external_instance_id || "",
                externalToken: instance.external_instance_token || "",
              } : null,
              destination: { phone: targetGroupJid, jid: targetGroupJid, name: actionConfig.config.targetGroupName as string || "" },
            } as any);
          }
          console.log(`[HandlePollResponse] Member added to group: ${actionSuccess}`);
          break;
        }

        case "notify_admin": {
          const notifyType = actionConfig.config.notifyType as string || "whatsapp";
          const message = replaceVariables(actionConfig.config.message as string || "", variables);

          if (notifyType === "whatsapp") {
            const targetPhone = actionConfig.config.targetPhone as string;

            const result = await sendWhatsAppMessage({
              action: "message.send_text",
              node: { id: `notify_${responseRecord.id}`, type: "text", order: 0, config: { text: message } },
              campaign: { id: typedPoll.campaign_id, name: "" },
              instance: instance ? {
                id: instance.id,
                name: instance.name,
                phone: instance.phone || "",
                provider: instance.provider,
                externalId: instance.external_instance_id || "",
                externalToken: instance.external_instance_token || "",
              } : null,
              destination: { phone: targetPhone, jid: `${targetPhone}@s.whatsapp.net`, name: "Admin" },
            } as any);

            actionResult = { status: result.status, notified: result.ok };
            actionSuccess = result.ok;
          } else if (notifyType === "webhook") {
            const webhookUrl = actionConfig.config.webhookUrl as string;
            
            const webhookResponse = await fetch(webhookUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                event: "poll_response",
                poll_id: typedPoll.id,
                respondent,
                response,
                message,
                timestamp: new Date().toISOString(),
              }),
            });

            actionResult = { status: webhookResponse.status, notified: webhookResponse.ok };
            actionSuccess = webhookResponse.ok;
          }
          console.log(`[HandlePollResponse] Admin notified: ${actionSuccess}`);
          break;
        }

        case "call_webhook": {
          const webhookUrl = actionConfig.config.webhookUrl as string;
          
          if (!webhookUrl) {
            actionResult = { error: "No webhook URL configured" };
            break;
          }

          console.log(`[HandlePollResponse] Calling webhook: ${webhookUrl}`);

          // Always build structured base payload with poll + vote + respondent
          const optionText = response.option_text || typedPoll.options[response.option_index] || "";
          const basePayload: Record<string, unknown> = {
            event: "poll_vote",
            // Top-level flattened fields for easier mapping in n8n/Make/Zapier
            phone: respondent.phone,
            name: respondent.name || null,
            option: optionText,
            option_index: response.option_index,
            group_jid: group_jid,
            // Nested structures preserved for backward compatibility
            poll: {
              id: typedPoll.id,
              question: typedPoll.question_text,
              options: typedPoll.options,
            },
            vote: {
              option_index: response.option_index,
              option_text: optionText,
            },
            respondent: {
              phone: respondent.phone,
              name: respondent.name || null,
              jid: respondent.jid || `${respondent.phone}@s.whatsapp.net`,
            },
            group: {
              jid: group_jid,
            },
            campaign_id: typedPoll.campaign_id,
            sequence_id: typedPoll.sequence_id,
            node_id: typedPoll.node_id,
            timestamp: timestamp || new Date().toISOString(),
          };

          // Optionally include instance data
          if (actionConfig.config.includeInstance !== false && instance) {
            basePayload.instance = {
              id: instance.id,
              name: instance.name,
              phone: instance.phone || "",
              provider: instance.provider,
            };
          }

          let webhookPayload: Record<string, unknown>;

          // If forwardRawBody is enabled, include raw_event alongside structured data
          if (actionConfig.config.forwardRawBody && body._raw_event) {
            webhookPayload = {
              ...basePayload,
              raw_event: body._raw_event,
            };
            console.log(`[HandlePollResponse] Including raw_event in enriched payload`);
          } else {
            webhookPayload = basePayload;
          }

          // Parse custom headers
          let headers: Record<string, string> = { "Content-Type": "application/json" };
          if (actionConfig.config.customHeaders) {
            try {
              const customHeaders = JSON.parse(actionConfig.config.customHeaders as string);
              headers = { ...headers, ...customHeaders };
            } catch (e) {
              console.warn("[HandlePollResponse] Invalid custom headers JSON");
            }
          }

          console.log(`[HandlePollResponse] Webhook payload:`, JSON.stringify(webhookPayload));

          const webhookResponse = await fetch(webhookUrl, {
            method: "POST",
            headers,
            body: JSON.stringify(webhookPayload),
          });

          let responseBodyText = "";
          try {
            responseBodyText = await webhookResponse.text();
          } catch (_e) {
            responseBodyText = "<unable to read response body>";
          }

          if (!webhookResponse.ok) {
            console.error(
              `[HandlePollResponse] Webhook returned ${webhookResponse.status}: ${responseBodyText.slice(0, 500)}`,
            );
          }

          actionResult = {
            status: webhookResponse.status,
            sent: webhookResponse.ok,
            url: webhookUrl,
            includesRawEvent: !!(actionConfig.config.forwardRawBody && body._raw_event),
            response_body: responseBodyText.slice(0, 1000),
          };
          actionSuccess = webhookResponse.ok;
          console.log(`[HandlePollResponse] Webhook called: ${actionSuccess} (status ${webhookResponse.status})`);
          break;
        }

        case "add_to_list": {
          const targetCampaignId = actionConfig.config.campaignId as string || typedPoll.campaign_id;
          const targetListId = actionConfig.config.listId as string | undefined;
          
          console.log(`[HandlePollResponse] Adding ${respondent.phone} to execution list${targetListId ? ` (listId=${targetListId})` : ` for campaign ${targetCampaignId}`}`);

          // Find active execution list with open window
          let listQuery = supabase
            .from("group_execution_lists")
            .select("id, current_cycle_id")
            .eq("is_active", true)
            .gt("current_window_end", new Date().toISOString());

          if (targetListId) {
            listQuery = listQuery.eq("id", targetListId);
          } else {
            listQuery = listQuery.eq("campaign_id", targetCampaignId);
          }

          const { data: activeList, error: listError } = await listQuery
            .limit(1)
            .maybeSingle();

          if (listError) {
            console.error(`[HandlePollResponse] Error finding execution list:`, listError);
            actionResult = { error: listError.message };
            break;
          }

          if (!activeList || !activeList.current_cycle_id) {
            actionResult = { error: "No active execution list found with open window" };
            console.log(`[HandlePollResponse] No active list found for campaign ${targetCampaignId}`);
            break;
          }

          const { error: upsertError } = await supabase
            .from("group_execution_leads")
            .upsert({
              user_id: typedPoll.user_id,
              list_id: activeList.id,
              cycle_id: activeList.current_cycle_id,
              phone: respondent.phone,
              name: respondent.name || null,
              origin_event: "poll_response",
              origin_detail: response.option_text || typedPoll.options[response.option_index] || "",
              status: "pending",
            }, {
              onConflict: "list_id,phone,cycle_id",
              ignoreDuplicates: true,
            });

          if (upsertError) {
            console.error(`[HandlePollResponse] Error upserting lead:`, upsertError);
            actionResult = { error: upsertError.message };
          } else {
            actionResult = { addedToList: true, listId: activeList.id, cycleId: activeList.current_cycle_id };
            actionSuccess = true;
          }
          console.log(`[HandlePollResponse] Add to list result: ${actionSuccess}`);
          break;
        }

        default:
          actionResult = { error: `Unknown action type: ${actionConfig.actionType}` };
      }
    } catch (actionError) {
      console.error(`[HandlePollResponse] Action execution error:`, actionError);
      actionResult = { error: actionError instanceof Error ? actionError.message : "Unknown error" };
      actionSuccess = false;
    }

    // Update response record with action result
    await supabase
      .from("poll_responses")
      .update({
        action_executed: actionSuccess,
        action_result: actionResult,
        executed_at: new Date().toISOString(),
      })
      .eq("id", responseRecord.id);

    return new Response(
      JSON.stringify({
        success: true,
        message: actionSuccess ? "Action executed successfully" : "Action execution failed",
        data: {
          action_type: actionConfig.actionType,
          executed: actionSuccess,
          result: actionResult,
        },
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error) {
    console.error("[HandlePollResponse] Fatal error:", error);
    return new Response(
      JSON.stringify({ 
        success: false, 
        error: error instanceof Error ? error.message : "Unknown error" 
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
