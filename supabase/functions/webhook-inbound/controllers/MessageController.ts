import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendWhatsAppMessage } from "../../_shared/whatsapp-client.ts";
import { logProspectingEvent } from "../../_shared/prospecting-events.ts";
import { type EventContext, type ClassificationResult } from "../../_shared/event-classifier.ts";
import { dispatchWebPushNotification } from "../../_shared/push-dispatcher.ts";

export async function processMessageEvent(
  supabase: SupabaseClient,
  instance: any,
  classification: ClassificationResult,
  context: EventContext,
  rawEvent: any
) {
  const CONTEXT_TRIGGER_TYPES = [
    "message.received", "message.sent", "text_message", "image_message",
    "audio_message", "video_message", "document_message", "sticker_message",
    "location_message", "contact_message", "button_response", "list_response", "poll_response"
  ];
  const isMessage = CONTEXT_TRIGGER_TYPES.includes(classification.eventType) || classification.direction === "inbound";
  const isInbound = classification.direction === "inbound" || classification.eventType === "message.received";

  if (!isMessage) return;

  // 1. ==========================================
  // PROCESS CUSTOM EVENT ACTION RULES
  // ==========================================
  if (instance?.user_id) {
    try {
      const { data: rules } = await supabase
        .from("event_action_rules")
        .select("*")
        .eq("user_id", instance.user_id)
        .eq("event_type", classification.eventType)
        .eq("is_active", true);

      if (rules && rules.length > 0) {
        console.log(`[MessageController] Found ${rules.length} custom rules for event ${classification.eventType}`);
        for (const rule of rules) {
          console.log(`[MessageController] Triggering action ${rule.action_type} for rule ${rule.name}`);
          
          if (rule.action_type === "webhook") {
            const config = rule.action_config as any;
            if (config.url) {
              fetch(config.url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  rule_name: rule.name,
                  event_type: classification.eventType,
                  context: context,
                  payload: rawEvent
                })
              }).catch(err => console.error(`[MessageController] Rule webhook error:`, err));
            }
          }
        }
      }
    } catch (ruleError) {
      console.error("[MessageController] Error processing custom rules:", ruleError);
    }
  }

  // 1.5. ==========================================
  // RESUME WORKFLOWS WAITING FOR USER INPUT (ENTRADA DO USUÁRIO)
  // ==========================================
  let hasResumedUserInput = false;
  if (isInbound && !context.isFromMe) {
    try {
      const cleanPhone = (context.senderPhone || (context.chatType !== "group" ? context.chatJid : "") || "").replace(/\D/g, "");
      const chatJid = context.chatJid || "";
      const isGroup = context.chatType === "group" || chatJid.includes("@g.us") || chatJid.endsWith("-group");

      let pendingInput: any = null;

      // Só sessões de espera desta instância (ou, sem instância gravada, desta empresa): antes uma
      // resposta podia retomar o fluxo de outra empresa com telefone parecido.
      const scopeFilter = instance?.id
        ? `instance_id.eq.${instance.id}${instance?.company_id ? `,and(instance_id.is.null,company_id.eq.${instance.company_id})` : ""}`
        : null;

      // 1. If it's a group, check if there's a waiting user_input session for this group JID
      if (isGroup && chatJid) {
        let groupQuery = supabase
          .from("workflow_user_inputs")
          .select("*")
          .eq("status", "waiting")
          .eq("group_jid", chatJid)
          .order("created_at", { ascending: false })
          .limit(1);
        if (scopeFilter) groupQuery = groupQuery.or(scopeFilter);
        const { data: groupInputs } = await groupQuery;

        if (groupInputs && groupInputs.length > 0) {
          pendingInput = groupInputs[0];
        }
      }

      // 2. Conversa privada: procura pelo telefone (número inteiro ou variante do 9º dígito).
      //    Em grupo não: o que alguém escreve no grupo não responde a pergunta feita no privado.
      if (!pendingInput && cleanPhone && !isGroup) {
        const variants = new Set<string>([cleanPhone]);
        if (cleanPhone.startsWith("55") && cleanPhone.length === 13) variants.add(cleanPhone.slice(0, 4) + cleanPhone.slice(5));
        if (cleanPhone.startsWith("55") && cleanPhone.length === 12) variants.add(cleanPhone.slice(0, 4) + "9" + cleanPhone.slice(4));
        let phoneQuery = supabase
          .from("workflow_user_inputs")
          .select("*")
          .eq("status", "waiting")
          // Número inteiro (ou variante); os últimos 8 dígitos cobrem telefone gravado sem o 55, já restrito à instância.
          .or(`phone.in.(${[...variants].join(",")})${cleanPhone.length >= 8 ? `,phone.like.%${cleanPhone.slice(-8)}` : ""}`)
          .order("created_at", { ascending: false })
          .limit(1);
        if (scopeFilter) phoneQuery = phoneQuery.or(scopeFilter);

        const { data: phoneInputs } = await phoneQuery;
        if (phoneInputs && phoneInputs.length > 0) {
          pendingInput = phoneInputs[0];
        }
      }

      if (pendingInput) {
        hasResumedUserInput = true;
        console.log(`[MessageController] 🎯 Found waiting user_input session ${pendingInput.id} for phone/chat ${cleanPhone || chatJid}`);
        const rawMsgObj = rawEvent.body || rawEvent.payload || rawEvent;

        // Extract text / caption
        const textContent = (
          typeof rawMsgObj === "string"
            ? rawMsgObj
            : rawMsgObj?.text?.message ||
              rawMsgObj?.text ||
              rawMsgObj?.message?.conversation ||
              rawMsgObj?.message?.extendedTextMessage?.text ||
              rawMsgObj?.caption ||
              rawMsgObj?.message?.imageMessage?.caption ||
              rawMsgObj?.message?.videoMessage?.caption ||
              rawMsgObj?.message?.documentMessage?.caption ||
              rawMsgObj?.body ||
              rawEvent?.body ||
              ""
        ) as string;

        // Extract media URL across all providers
        const mediaUrl = (
          rawMsgObj?.audioUrl ||
          rawMsgObj?.audio?.audioUrl ||
          rawMsgObj?.imageUrl ||
          rawMsgObj?.image?.imageUrl ||
          rawMsgObj?.videoUrl ||
          rawMsgObj?.video?.videoUrl ||
          rawMsgObj?.documentUrl ||
          rawMsgObj?.document?.documentUrl ||
          rawMsgObj?.file_url ||
          rawMsgObj?.stickerUrl ||
          rawMsgObj?.sticker?.stickerUrl ||
          rawMsgObj?.mediaUrl ||
          rawMsgObj?.url ||
          rawMsgObj?.message?.audioMessage?.url ||
          rawMsgObj?.message?.imageMessage?.url ||
          rawMsgObj?.message?.videoMessage?.url ||
          rawMsgObj?.message?.documentMessage?.url ||
          rawMsgObj?.message?.stickerMessage?.url ||
          rawEvent?.audioUrl ||
          rawEvent?.imageUrl ||
          rawEvent?.videoUrl ||
          rawEvent?.documentUrl ||
          rawEvent?.stickerUrl ||
          ""
        ) as string;

        // Identify message type
        const evtType = classification.eventType || "";
        const evtSubtype = classification.eventSubtype || "";

        const isAudio = evtType === "audio_message" || evtSubtype === "audio" || Boolean(rawMsgObj?.audio || rawMsgObj?.audioUrl || rawEvent?.audioUrl || rawMsgObj?.message?.audioMessage);
        const isImage = evtType === "image_message" || evtSubtype === "image" || Boolean(rawMsgObj?.image || rawMsgObj?.imageUrl || rawEvent?.imageUrl || rawMsgObj?.message?.imageMessage);
        const isVideo = evtType === "video_message" || evtSubtype === "video" || Boolean(rawMsgObj?.video || rawMsgObj?.videoUrl || rawEvent?.videoUrl || rawMsgObj?.message?.videoMessage);
        const isDocument = evtType === "document_message" || evtSubtype === "document" || Boolean(rawMsgObj?.document || rawMsgObj?.documentUrl || rawEvent?.documentUrl || rawMsgObj?.message?.documentMessage);
        const isSticker = evtType === "sticker_message" || evtSubtype === "sticker" || Boolean(rawMsgObj?.sticker || rawMsgObj?.stickerUrl || rawEvent?.stickerUrl || rawMsgObj?.message?.stickerMessage);
        const isLocation = evtType === "location_message" || evtSubtype === "location" || Boolean(rawMsgObj?.location || rawMsgObj?.message?.locationMessage);
        const isContact = evtType === "contact_message" || evtSubtype === "contact" || Boolean(rawMsgObj?.contact || rawMsgObj?.vcard || rawMsgObj?.message?.contactMessage);

        let fallbackLabel = "";
        let detectedMediaType = "text";

        if (isAudio) { fallbackLabel = "[Áudio]"; detectedMediaType = "audio"; }
        else if (isImage) { fallbackLabel = "[Imagem]"; detectedMediaType = "image"; }
        else if (isVideo) { fallbackLabel = "[Vídeo]"; detectedMediaType = "video"; }
        else if (isDocument) { fallbackLabel = "[Documento]"; detectedMediaType = "document"; }
        else if (isSticker) { fallbackLabel = "[Figurinha]"; detectedMediaType = "sticker"; }
        else if (isLocation) { fallbackLabel = "[Localização]"; detectedMediaType = "location"; }
        else if (isContact) { fallbackLabel = "[Contato]"; detectedMediaType = "contact"; }

        const trimmedText = textContent ? textContent.trim() : "";
        const effectiveResponseText = trimmedText || mediaUrl || fallbackLabel || "Mensagem recebida";
        const isMediaOnly = !trimmedText && Boolean(mediaUrl || fallbackLabel);

        console.log(`[MessageController] Inbound response parsed: type=${detectedMediaType}, text="${trimmedText}", mediaUrl="${mediaUrl}", effectiveResponse="${effectiveResponseText}"`);

        // Marca como respondida com reserva atômica: a mesma mensagem entregue duas vezes (ou junto
        // com o tempo esgotado) não retoma o fluxo duas vezes.
        const { data: claimedInput } = await supabase
          .from("workflow_user_inputs")
          .update({
            status: "answered",
            response_text: effectiveResponseText,
            answered_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", pendingInput.id)
          .eq("status", "waiting")
          .select("id");
        if (!claimedInput || claimedInput.length === 0) {
          throw new Error(`user_input ${pendingInput.id} já foi respondida ou expirou; nada a retomar`);
        }

        // Update lead core or custom field if target_field is configured
        let isNameField = false;
        let leadIdToUpdate = pendingInput.lead_id;
        // Chave do campo personalizado: fluxos antigos gravaram o NOME do campo, e a variável lê pela chave.
        let customFieldKey: string | null = null;

        if (pendingInput.target_field) {
          if (!leadIdToUpdate && cleanPhone) {
            const suffix = cleanPhone.slice(-8);
            let leadQuery = supabase
              .from("leads")
              .select("id")
              .or(`phone.eq.${cleanPhone},phone.ilike.%${suffix}`);
            // O mesmo telefone pode ser lead de outra empresa.
            if (pendingInput.company_id) leadQuery = leadQuery.eq("company_id", pendingInput.company_id);
            const { data: leadFound } = await leadQuery.limit(1).maybeSingle();
            if (leadFound) leadIdToUpdate = leadFound.id;
          }

          const rawField = String(pendingInput.target_field || "").trim();
          const lowerField = rawField.toLowerCase();
          isNameField = ["name", "nome", "nome completo", "nome_completo", "fullname", "full_name"].includes(lowerField);
          const isEmailField = ["email", "e-mail"].includes(lowerField);
          const isDocumentField = ["document", "cpf", "cnpj", "documento"].includes(lowerField);
          const isCompanyField = ["company_name", "empresa", "company"].includes(lowerField);
          const isWebsiteField = ["website", "site"].includes(lowerField);

          const isCoreField = isNameField || isEmailField || isDocumentField || isCompanyField || isWebsiteField;
          if (!isCoreField && pendingInput.company_id) {
            const { data: fieldMeta } = await supabase
              .from("custom_fields_metadata")
              .select("key")
              .eq("company_id", pendingInput.company_id)
              .eq("name", rawField)
              .limit(1)
              .maybeSingle();
            customFieldKey = fieldMeta?.key || null;
          }

          let coreFieldToUpdate: string | null = null;
          if (isNameField) {
            // Only update core name if user sent actual text (avoid renaming contact to "[Áudio]" or a storage URL)
            if (!isMediaOnly && trimmedText) {
              coreFieldToUpdate = "name";
            }
          } else if (isEmailField) coreFieldToUpdate = "email";
          else if (isDocumentField) coreFieldToUpdate = "document";
          else if (isCompanyField) coreFieldToUpdate = "company_name";
          else if (isWebsiteField) coreFieldToUpdate = "website";

          if (leadIdToUpdate && (coreFieldToUpdate || !isCoreField)) {
            if (coreFieldToUpdate) {
              await supabase.from("leads").update({
                [coreFieldToUpdate]: effectiveResponseText,
                updated_at: new Date().toISOString()
              }).eq("id", leadIdToUpdate);
              console.log(`[MessageController] Updated core field ${coreFieldToUpdate} = "${effectiveResponseText}" on lead ${leadIdToUpdate}`);
            } else {
              const { data: l } = await supabase.from("leads").select("custom_fields").eq("id", leadIdToUpdate).maybeSingle();
              const existingCustom = (l?.custom_fields as Record<string, any>) || {};
              await supabase.from("leads").update({
                custom_fields: { ...existingCustom, [customFieldKey || rawField]: effectiveResponseText },
                updated_at: new Date().toISOString()
              }).eq("id", leadIdToUpdate);
              console.log(`[MessageController] Updated custom_fields.${rawField} = "${effectiveResponseText}" on lead ${leadIdToUpdate}`);
            }
          }

          // If name was updated, synchronize chat_conversations so the chat UI updates immediately
          if (isNameField && !isMediaOnly && trimmedText && cleanPhone) {
            try {
              const suffix = cleanPhone.slice(-8);
              await supabase
                .from("chat_conversations")
                .update({ contact_name: trimmedText, updated_at: new Date().toISOString() })
                .or(`contact_phone.eq.${cleanPhone},contact_phone.ilike.%${suffix}`);
              console.log(`[MessageController] Synchronized contact_name = "${trimmedText}" in chat_conversations`);
            } catch (convSyncErr) {
              console.warn("[MessageController] Could not sync contact_name to chat_conversations:", convSyncErr);
            }
          }
        }

        // Find the connection from the waiting node to the next step (success / default branch, NOT timeout and NOT error)
        const { data: connections } = await supabase
          .from("sequence_connections")
          .select("target_node_id, condition_path")
          .eq("sequence_id", pendingInput.sequence_id)
          .eq("source_node_id", pendingInput.node_id);

        const successConn = (connections || []).find((c: any) => 
          c.condition_path !== "timeout" && c.condition_path !== "error"
        );

        let nextNodeId = successConn?.target_node_id || null;

        // Pergunta no meio de um bloco "Mensagem": a resposta volta ao mesmo bloco para enviar os
        // itens que vinham depois dela (o motor guarda resumeContentNodeId/resumeSubIndex).
        if (pendingInput.execution_id) {
          const { data: waitingRun } = await supabase
            .from("workflow_executions")
            .select("trigger_payload")
            .eq("id", pendingInput.execution_id)
            .maybeSingle();
          const tp = (waitingRun?.trigger_payload || {}) as Record<string, any>;
          if (tp.resumeContentNodeId && tp.resumeContentNodeId === pendingInput.node_id && typeof tp.resumeSubIndex === "number") {
            nextNodeId = pendingInput.node_id;
          }
        }
        const effectivePhone = (pendingInput.phone || cleanPhone || "").replace(/\D/g, "");
        const respondentName = (context.senderName || context.chatName || "") as string;

        if (nextNodeId) {
          console.log(`[MessageController] Resuming sequence ${pendingInput.sequence_id} from node ${nextNodeId} (condition_path: ${successConn?.condition_path || "default"}) for phone/chat ${effectivePhone || chatJid}`);
          const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
          const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

          // Clean up any duplicate active executions for this same sequence + lead
          if (pendingInput.sequence_id && (pendingInput.lead_id || leadIdToUpdate || effectivePhone)) {
            try {
              let dupQuery = supabase
                .from("sequence_executions")
                .select("id")
                .eq("sequence_id", pendingInput.sequence_id)
                .in("status", ["running", "paused", "waiting"]);

              if (pendingInput.execution_id) {
                dupQuery = dupQuery.neq("id", pendingInput.execution_id);
              }
              const resolvedId = pendingInput.lead_id || leadIdToUpdate;
              if (resolvedId) {
                dupQuery = dupQuery.or(`trigger_context->>leadId.eq.${resolvedId},trigger_context->>contactId.eq.${resolvedId}`);
              } else if (effectivePhone) {
                dupQuery = dupQuery.or(`trigger_context->>respondentPhone.ilike.%${effectivePhone.slice(-8)}%,trigger_context->>contactPhone.ilike.%${effectivePhone.slice(-8)}%`);
              }
              const { data: dups } = await dupQuery;
              if (dups && dups.length > 0) {
                const dupIds = dups.map(d => d.id);
                console.log(`[MessageController] Closing ${dupIds.length} duplicate execution(s) for sequence ${pendingInput.sequence_id}`);
                await supabase.from("sequence_executions").update({ status: "superseded", error_message: "Substituído por retomada" }).in("id", dupIds);
              }
            } catch (dupErr) {
              console.warn("[MessageController] Error cleaning duplicates:", dupErr);
            }
          }

          // Resolve effective campaign ID and base trigger payload from workflow_executions if execution_id exists
          let resolvedCampaignId = pendingInput.sequence_id;
          let basePayload: Record<string, any> = {};
          if (pendingInput.execution_id) {
            const { data: wfRow } = await supabase
              .from("workflow_executions")
              .select("campaign_id, trigger_payload")
              .eq("id", pendingInput.execution_id)
              .maybeSingle();
            if (wfRow?.campaign_id) resolvedCampaignId = wfRow.campaign_id;
            if (wfRow?.trigger_payload) basePayload = (wfRow.trigger_payload || {}) as Record<string, any>;

            // Immediately mark execution as running so it leaves "waiting" status
            await supabase
              .from("workflow_executions")
              .update({ status: "running", updated_at: new Date().toISOString() })
              .eq("id", pendingInput.execution_id)
              .neq("status", "cancelled"); // execução parada continua parada
          }

          try {
            const resumeRes = await fetch(`${supabaseUrl}/functions/v1/execute-message`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${supabaseServiceKey}`,
              },
              body: JSON.stringify({
                campaignId: resolvedCampaignId,
                sequenceId: pendingInput.sequence_id,
                executionId: pendingInput.execution_id,
                startFromNodeId: nextNodeId,
                resumedExecution: true,
                targetPhones: (effectivePhone && !isGroup) ? [effectivePhone] : [],
                triggerContext: {
                  ...basePayload,
                  resumedFromUserInput: true,
                  resumeNodeId: nextNodeId,
                  userResponse: effectiveResponseText,
                  mediaUrl: mediaUrl || null,
                  mediaType: detectedMediaType,
                  userInputField: pendingInput.target_field,
                  respondentPhone: effectivePhone || basePayload.respondentPhone,
                  respondentName: respondentName || basePayload.respondentName,
                  sendPrivate: !isGroup,
                  destinationMode: isGroup ? "groups" : "individual",
                  leadId: pendingInput.lead_id || leadIdToUpdate || basePayload.leadId,
                  companyId: pendingInput.company_id || basePayload.companyId,
                  instanceId: pendingInput.instance_id || instance?.id || basePayload.instanceId,
                  groupJid: pendingInput.group_jid || (isGroup ? chatJid : null),
                  customFields: {
                    ...(basePayload.customFields || {}),
                    ...(pendingInput.target_field ? { [pendingInput.target_field]: effectiveResponseText } : {}),
                    ...(customFieldKey ? { [customFieldKey]: effectiveResponseText } : {}),
                    ...(isNameField && !isMediaOnly && trimmedText ? { name: trimmedText, nome: trimmedText } : {}),
                  },
                }
              })
            });
            const resumeResText = await resumeRes.text();
            console.log(`[MessageController] Resume sequence response (${resumeRes.status}):`, resumeResText);
          } catch (resumeErr) {
            console.error("[MessageController] Error triggering resume sequence:", resumeErr);
          }
        } else if (pendingInput.execution_id) {
          // Respondeu e não há bloco depois da pergunta: o fluxo terminou. Se ficasse "aguardando", o
          // agendador seguiria pelo caminho de "sem resposta" mesmo com a resposta recebida.
          const finishedAt = new Date().toISOString();
          await Promise.allSettled([
            supabase.from("workflow_executions")
              .update({ status: "success", finished_at: finishedAt, updated_at: finishedAt })
              .eq("id", pendingInput.execution_id).neq("status", "cancelled"),
            supabase.from("sequence_executions")
              .update({ status: "completed", updated_at: finishedAt })
              .eq("id", pendingInput.execution_id).eq("status", "paused"),
          ]);
        }
      }
    } catch (userInputErr) {
      console.error("[MessageController] Error checking waiting user_input:", userInputErr);
    }
  }

  // 1.8. ==========================================
  // AUTO-TRIGGER WORKFLOWS (MESSAGE_SEQUENCES) FOR INBOUND MESSAGES (FIRST MESSAGE & KEYWORDS)
  // ==========================================
  if (isInbound && !context.isFromMe && !hasResumedUserInput) {
    try {
      const cleanPhone = (context.senderPhone || (context.chatType !== "group" ? context.chatJid : "") || "").replace(/\D/g, "");
      const chatJid = context.chatJid || "";
      const isGroup = context.chatType === "group" || chatJid.includes("@g.us") || chatJid.endsWith("-group");

      const rawMsgObj = rawEvent.body || rawEvent.payload || rawEvent;
      const bodyText = (
        typeof rawMsgObj === "string"
          ? rawMsgObj
          : rawMsgObj?.text?.message ||
            rawMsgObj?.text ||
            rawMsgObj?.message?.conversation ||
            rawMsgObj?.message?.extendedTextMessage?.text ||
            rawMsgObj?.caption ||
            rawMsgObj?.message?.imageMessage?.caption ||
            rawMsgObj?.message?.videoMessage?.caption ||
            rawMsgObj?.message?.documentMessage?.caption ||
            rawMsgObj?.body ||
            rawEvent?.body ||
            ""
      ) as string;

      const normalize = (str: string) =>
        str
          .trim()
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/\s+/g, " ");

      const normalizedBody = normalize(bodyText);

      // Determine if this is the lead's first message ever
      let isFirstMessage = false;
      if (!isGroup && cleanPhone && instance?.company_id) {
        try {
          // A mensagem atual já foi gravada no chat pelo gatilho de webhook_events: pega a conversa dela
          // e conta as mensagens do contato. Primeira mensagem = só esta. (A versão anterior consultava
          // colunas que não existem e nunca disparava.)
          const { data: currentMsg } = await supabase
            .from("chat_messages")
            .select("conversation_id")
            .eq("company_id", instance.company_id)
            .eq("message_id", context.messageId)
            .limit(1)
            .maybeSingle();

          if (currentMsg?.conversation_id) {
            const { count, error: countErr } = await supabase
              .from("chat_messages")
              .select("id", { count: "exact", head: true })
              .eq("conversation_id", currentMsg.conversation_id)
              .eq("sender_type", "lead");
            if (!countErr && typeof count === "number" && count <= 1) {
              isFirstMessage = true;
            }
          }
        } catch (firstMsgErr) {
          console.warn("[MessageController] Error checking isFirstMessage:", firstMsgErr);
        }
      }

      console.log(`[MessageController] Checking sequences for inbound message: phone=${cleanPhone}, isGroup=${isGroup}, isFirstMessage=${isFirstMessage}, text="${bodyText.substring(0, 40)}"`);

      // Query active sequences for this instance's company / user
      const companyId = instance?.company_id;
      const userId = instance?.user_id;

      let seqQuery = supabase
        .from("message_sequences")
        .select("id, name, active, company_id, user_id, trigger_type, trigger_config, sequence_nodes(id, node_type, config)")
        .eq("active", true);

      if (companyId) {
        seqQuery = seqQuery.eq("company_id", companyId);
      } else if (userId) {
        seqQuery = seqQuery.eq("user_id", userId);
      }

      const { data: activeSequences, error: seqError } = await seqQuery;

      if (!seqError && activeSequences && activeSequences.length > 0) {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

        for (const seq of activeSequences) {
          const rootCfg = (seq.trigger_config as any) || {};
          const triggerNodes = seq.sequence_nodes?.filter((n: any) => n.node_type === "trigger") || [];

          let allTriggers: any[] = rootCfg.triggers || [];
          for (const node of triggerNodes) {
            if (node.config?.triggers && Array.isArray(node.config.triggers)) {
              allTriggers = [...allTriggers, ...node.config.triggers];
            }
          }

          // Fallback if triggers array is empty
          if (allTriggers.length === 0 && (seq.trigger_type || rootCfg.triggerType || rootCfg.keyword)) {
            allTriggers.push({
              id: "root",
              type: seq.trigger_type || rootCfg.triggerType || (rootCfg.keyword ? "keyword" : "manual"),
              config: rootCfg,
            });
          }

          let matchedTrigger: any = null;
          let matchedKeywordValue: string | null = null;

          for (const trigger of allTriggers) {
            const trigType = trigger.type;
            const trigCfg = trigger.config || {};

            // Filtro de Instância: Se o gatilho especificou uma instância, só dispara se veio dessa instância
            const trigInstId = trigCfg.instanceId || trigCfg.instance_id;
            const trigInstIds = Array.isArray(trigCfg.instanceIds) ? trigCfg.instanceIds : [];
            if (trigInstId && instance?.id && trigInstId !== instance.id) {
              continue;
            }
            if (trigInstIds.length > 0 && instance?.id && !trigInstIds.includes(instance.id)) {
              continue;
            }

            // 1) KEYWORD TRIGGER
            if (trigType === "keyword") {
              const kw = (trigCfg.keyword || trigCfg.palavraChave || rootCfg.keyword || "") as string;
              if (kw && normalizedBody) {
                const normKw = normalize(kw);
                const matchType = trigCfg.matchType || "contains";
                let isMatch = false;

                if (matchType === "exact") {
                  isMatch = normalizedBody === normKw;
                } else if (matchType === "starts_with") {
                  isMatch = normalizedBody.startsWith(normKw);
                } else {
                  // contains (also handles exact match and startsWith naturally)
                  isMatch = normalizedBody.includes(normKw);
                }

                if (isMatch) {
                  matchedTrigger = trigger;
                  matchedKeywordValue = kw;
                  break;
                }
              }
            }

            // 2) FIRST MESSAGE TRIGGER
            if (trigType === "first_message") {
              if (isFirstMessage && !isGroup) {
                matchedTrigger = trigger;
                break;
              }
            }

            // 3) MESSAGE RECEIVED TRIGGER
            if (trigType === "message_received") {
              if (!isGroup) {
                matchedTrigger = trigger;
                break;
              }
            }
          }

          if (matchedTrigger) {
            // Check if sequence is already executing for this phone
            if (cleanPhone) {
              const { data: runningExec } = await supabase
                .from("workflow_executions")
                .select("id, status")
                .eq("sequence_id", seq.id)
                .or(`trigger_payload->>respondentPhone.ilike.%${cleanPhone}%,trigger_payload->>phone.ilike.%${cleanPhone}%,trigger_payload->>senderPhone.ilike.%${cleanPhone}%`)
                .in("status", ["running", "waiting"])
                .limit(1)
                .maybeSingle();

              if (runningExec) {
                console.log(`[MessageController] Workflow "${seq.name}" (${seq.id}) already active for phone ${cleanPhone} (status: ${runningExec.status}). Skipping.`);
                continue;
              }
            }

            console.log(`[MessageController] 🚀 Auto-triggering sequence "${seq.name}" (${seq.id}) via ${matchedTrigger.type} for phone/chat ${cleanPhone || chatJid}`);

            const triggerPayload = {
              sequenceId: seq.id,
              triggerId: matchedTrigger.id !== "root" ? matchedTrigger.id : undefined,
              phone: cleanPhone,
              name: context.senderName || context.chatName || cleanPhone,
              senderPhone: cleanPhone,
              senderName: context.senderName || context.chatName,
              instanceId: instance?.id,
              companyId: seq.company_id || companyId,
              source: matchedTrigger.type,
              skipDedupe: true,
              triggerContext: {
                source: matchedTrigger.type,
                triggerType: matchedTrigger.type,
                matchedKeyword: matchedKeywordValue,
                messageText: bodyText,
                chatJid: context.chatJid,
                senderPhone: cleanPhone,
                instanceId: instance?.id,
                companyId: seq.company_id || companyId,
                sendPrivate: !isGroup,
                destinationMode: isGroup ? "groups" : "individual",
              }
            };

            fetch(`${supabaseUrl}/functions/v1/trigger-sequence`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${supabaseServiceKey}`,
              },
              body: JSON.stringify(triggerPayload),
            }).then(async (res) => {
              const txt = await res.text();
              console.log(`[MessageController] trigger-sequence response (${res.status}) for seq ${seq.id}: ${txt}`);
            }).catch((err) => {
              console.error(`[MessageController] Failed to invoke trigger-sequence for seq ${seq.id}:`, err);
            });
          }
        }
      }
    } catch (workflowErr) {
      console.error("[MessageController] Error checking workflow triggers:", workflowErr);
    }
  }

  // 2. ==========================================
  // AUTO-TRIGGER CONTEXT CAMPAIGNS (KEYWORDS & FIRST MESSAGE)
  // ==========================================
  if (context.chatJid && context.chatType === "group" && isInbound) {
    try {
      const eventBody = rawEvent.body || rawEvent.payload || rawEvent;
      const bodyText = (eventBody?.text?.message || eventBody?.text || eventBody?.message?.conversation || eventBody?.message?.extendedTextMessage?.text || eventBody?.body || "") as string;
      const mediaCaption = (eventBody?.image?.caption || eventBody?.video?.caption || eventBody?.document?.fileName || "") as string;
      const triggerLabel = bodyText || mediaCaption || `[${classification.eventType}]`;

      const groupBase = context.chatJid.replace(/@g\.us$/, "").replace(/-group$/, "");

      const { data: activeCampaigns } = await supabase
        .from("context_campaigns")
        .select("*")
        .or(`group_jid.eq.${context.chatJid},group_jid.eq.${groupBase}-group,group_jid.eq.${groupBase}@g.us,group_jid.eq.${groupBase}`)
        .eq("is_active", true);

      if (activeCampaigns && activeCampaigns.length > 0) {
        const campaignIds = activeCampaigns.map((c: { id: string }) => c.id);
        const { data: activeExecs } = await supabase
          .from("context_executions")
          .select("id")
          .eq("status", "collecting")
          .in("campaign_id", campaignIds)
          .limit(1);

        const hasActiveWindow = activeExecs && activeExecs.length > 0;

        for (const campaign of activeCampaigns) {
          const config = campaign.trigger_config as any;
          let shouldTrigger = false;

          const keyword = config?.keyword;
          if (campaign.trigger_type === "keyword" && keyword && bodyText.toLowerCase().startsWith(keyword.toLowerCase())) {
            shouldTrigger = true;
          }

          if (campaign.trigger_type === "first_message" && !hasActiveWindow) {
            shouldTrigger = true;
          }

          if (shouldTrigger) {
            console.log(`[MessageController] 🎯 Context Trigger! Campaign: ${campaign.name}, Type: ${campaign.trigger_type}`);

            const durationMinutes = config?.duration_minutes || 30;
            const startAt = new Date(Date.now() - 30000).toISOString();
            const endAt = new Date(Date.now() + durationMinutes * 60000).toISOString();

            const { data: execution, error: execError } = await supabase
              .from("context_executions")
              .insert({
                campaign_id: campaign.id,
                user_id: campaign.user_id,
                company_id: campaign.company_id,
                start_at: startAt,
                end_at: endAt,
                status: "collecting",
                trigger_message: triggerLabel
              })
              .select()
              .single();

            if (!execError && execution) {
              console.log(`[MessageController] Context window started: ${execution.id}`);

              const instanceId = campaign.instance_id || instance?.id;
              if (campaign.opening_message && instanceId) {
                console.log(`[MessageController] Sending opening message for campaign ${campaign.id}`);

                const { data: fullInstance } = await supabase
                  .from("instances")
                  .select("*")
                  .eq("id", instanceId)
                  .single();

                if (fullInstance) {
                  const payload = {
                    action: "message.send_text",
                    campaign: { id: campaign.id, name: campaign.name },
                    instance: {
                      id: fullInstance.id,
                      name: fullInstance.name,
                      phone: fullInstance.phone || "",
                      provider: fullInstance.provider,
                      externalId: fullInstance.external_instance_id,
                      externalToken: fullInstance.external_instance_token
                    },
                    destination: {
                      phone: context.chatJid.split("@")[0],
                      jid: context.chatJid,
                      name: context.chatName || ""
                    },
                    node: {
                      id: "context_opening",
                      type: "text",
                      order: 0,
                      config: { text: campaign.opening_message }
                    }
                  };

                  sendWhatsAppMessage(payload as any).catch(e => console.error("[MessageController] Error sending opening message:", e));
                }
              }
            }
          }
        }
      }
    } catch (contextErr) {
      console.error("[MessageController] Error processing context trigger:", contextErr);
    }
  }

  // 3. ==========================================
  // PROSPECTING PAUSE-ON-REPLY
  // ==========================================
  if (isInbound && context.chatType !== "group" && context.senderPhone && instance?.id) {
    try {
      const normalizedPhone = context.senderPhone.replace(/\D/g, "");

      const { data: candidateQueueItems } = await supabase
        .from("prospecting_queue")
        .select("id, prospecting_campaign_id, lead_id, company_id, status")
        .eq("instance_id", instance.id)
        .in("status", ["pending", "scheduled", "processing", "completed"])
        .order("created_at", { ascending: false })
        .limit(50);

      if (candidateQueueItems && candidateQueueItems.length > 0) {
        const candidateLeadIds = Array.from(new Set(candidateQueueItems.map((q) => q.lead_id)));
        const { data: matchingLead } = await supabase
          .from("leads")
          .select("id, phone")
          .in("id", candidateLeadIds)
          .eq("phone", normalizedPhone)
          .maybeSingle();

        if (matchingLead) {
          const queueRow = candidateQueueItems.find((q) => q.lead_id === matchingLead.id);
          if (queueRow && queueRow.status !== "replied") {
            await supabase
              .from("prospecting_queue")
              .update({ status: "replied", replied_at: new Date().toISOString() })
              .eq("id", queueRow.id);

            const { data: parentCampaign } = await supabase
              .from("prospecting_campaigns")
              .select("queue_policy")
              .eq("id", queueRow.prospecting_campaign_id)
              .maybeSingle();

            const pauseOnReply = (parentCampaign?.queue_policy as any)?.pause_on_reply !== false;

            if (pauseOnReply) {
              await supabase
                .from("prospecting_queue")
                .update({ status: "cancelled" })
                .eq("lead_id", matchingLead.id)
                .eq("prospecting_campaign_id", queueRow.prospecting_campaign_id)
                .in("status", ["pending", "scheduled"]);
            }

            await logProspectingEvent(supabase, {
              companyId: queueRow.company_id,
              campaignId: queueRow.prospecting_campaign_id,
              leadId: matchingLead.id,
              eventType: "prospecting.lead_replied",
              payload: { senderPhone: normalizedPhone, pausedRemaining: pauseOnReply },
            });
          }
        }
      }
    } catch (pauseErr) {
      console.error("[MessageController] Error processing prospecting pause-on-reply:", pauseErr);
    }
  }

  // 4. ==========================================
  // WEB PUSH NOTIFICATION DISPATCHER (INBOUND REAL MESSAGES)
  // ==========================================
  if (isInbound && !context.isFromMe && instance?.user_id && instance?.company_id && context.messageId) {
    try {
      const { data: message, error: messageError } = await supabase.from("chat_messages")
        .select("id, conversation_id, body, message_type, is_internal")
        .eq("company_id", instance.company_id)
        .eq("message_id", context.messageId)
        .eq("sender_type", "lead")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (messageError) throw messageError;
      if (!message || message.is_internal) return;
      const { data: conversation, error: conversationError } = await supabase.from("chat_conversations")
        .select("id, operator_id, contact_name, contact_phone, lead_id, is_archived, status")
        .eq("id", message.conversation_id)
        .eq("company_id", instance.company_id)
        .eq("instance_id", instance.id)
        .maybeSingle();
      if (conversationError) throw conversationError;
      if (!conversation) return;
      if (conversation.is_archived || conversation.status === "archived" || conversation.status === "blocked") return;

      let leadIsGroup = false;
      if (conversation.lead_id) {
        const { data: lead, error: leadError } = await supabase.from("leads")
          .select("status, custom_fields")
          .eq("id", conversation.lead_id)
          .eq("company_id", instance.company_id)
          .maybeSingle();
        if (leadError) throw leadError;
        if (lead?.status === "blocked") return;
        leadIsGroup = lead?.custom_fields?.is_group === true;
      }

      const looksLikeGroup = (value: string) => {
        const normalized = value.trim().toLowerCase();
        const digits = normalized.replace(/\D/g, "");
        return normalized.includes("@g.us") || normalized.endsWith("-group") || digits.startsWith("1203") || digits.length > 15;
      };
      const groupDigits = (value: string) => value.replace(/\D/g, "");
      const chatJid = context.chatJid || "";
      const conversationPhone = conversation.contact_phone || "";
      const groupJid = chatJid.toLowerCase().includes("@g.us") || chatJid.toLowerCase().endsWith("-group") || groupDigits(chatJid).startsWith("1203");
      const isGroup = context.chatType === "group" || groupJid || looksLikeGroup(conversationPhone) || leadIsGroup;
      if (isGroup) {
        const jidDigits = groupDigits(chatJid);
        const conversationDigits = groupDigits(conversationPhone);
        if (jidDigits && conversationDigits && jidDigits !== conversationDigits) return;
        const targetDigits = conversationDigits || jidDigits;
        if (!targetDigits) return;
        const { data: groups, error: groupsError } = await supabase.from("group_campaigns")
          .select("id, group_jid, config")
          .eq("company_id", instance.company_id)
          .not("group_jid", "is", null);
        if (groupsError) throw groupsError;
        const matchingGroups = (groups || []).filter((group) => groupDigits(group.group_jid || "") === targetDigits);
        if (!matchingGroups.length) return;
        const { data: assignments, error: assignmentsError } = await supabase.from("group_folder_assignments")
          .select("group_id")
          .eq("company_id", instance.company_id)
          .in("group_id", matchingGroups.map((group) => group.id));
        if (assignmentsError) throw assignmentsError;
        const folderGroupIds = new Set((assignments || []).map((assignment) => assignment.group_id));
        const visible = matchingGroups.some((group) => {
          const config = group.config || {};
          return (config.is_crm_group === true || config.registered_in_crm === true || folderGroupIds.has(group.id))
            && config.show_in_chat !== false;
        });
        if (!visible) return;
      }

      const senderTitle = conversation.contact_name || context.senderName || context.senderPhone || "Nova mensagem";
      const rawMsgObj = rawEvent.body || rawEvent.payload || rawEvent;
      const rawText = typeof rawMsgObj === "string" ? rawMsgObj : rawMsgObj?.text?.message || rawMsgObj?.text || rawMsgObj?.message?.conversation || rawMsgObj?.message?.extendedTextMessage?.text || rawMsgObj?.caption || "";
      const bodyText = typeof rawText === "string" ? rawText : "";

      let detectedMediaType: string | undefined = undefined;
      if (rawEvent.type === "image" || rawMsgObj?.image) detectedMediaType = "image";
      else if (rawEvent.type === "audio" || rawMsgObj?.audio) detectedMediaType = "audio";
      else if (rawEvent.type === "video" || rawMsgObj?.video) detectedMediaType = "video";
      else if (rawEvent.type === "document" || rawMsgObj?.document) detectedMediaType = "document";
      else if (rawEvent.type === "location" || rawMsgObj?.location) detectedMediaType = "location";

      await dispatchWebPushNotification(supabase, {
        companyId: instance.company_id || "",
        userIds: [conversation.operator_id || instance.user_id],
        title: senderTitle,
        body: (message.body || bodyText).slice(0, 180),
        conversationId: conversation.id,
        messageId: message.id,
        mediaType: detectedMediaType || message.message_type,
      });
    } catch (pushErr) {
      console.error("[MessageController] Error dispatching push notification:", pushErr);
    }
  }
}
