import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { sendWhatsAppMessage, StandardizedPayload } from "../_shared/whatsapp-client.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminClient = createClient(supabaseUrl, supabaseServiceKey);

    // Call an RPC function that does the SELECT FOR UPDATE SKIP LOCKED
    // and returns the instances ready to process along with their next message
    const { data: queueItems, error: rpcError } = await adminClient.rpc('process_message_queue_batch');

    if (rpcError) {
      console.error("Error fetching queue batch:", rpcError);
      return new Response(JSON.stringify({ error: rpcError.message }), { status: 500, headers: corsHeaders });
    }

    if (!queueItems || queueItems.length === 0) {
      return new Response(JSON.stringify({ success: true, message: "Fila vazia" }), { headers: corsHeaders });
    }

    const results = [];

    for (const item of queueItems) {
      // Mensagem do chat ligada a este item (chat-send-message grava chat_message_id).
      let chatMessageId: string | null = null;
      if (item.source_type === 'chat') {
        const { data: queueRow } = await adminClient
          .from("message_queue")
          .select("chat_message_id")
          .eq("id", item.queue_id)
          .maybeSingle();
        chatMessageId = queueRow?.chat_message_id || null;
      }

      try {
        // Nova tentativa de algo que já chegou ao WhatsApp (a cópia devolvida pelo WAHA já gravou o
        // id na mensagem): não reenvia, só fecha o item.
        // Confere sempre (não só a partir da 2ª tentativa): um item devolvido pelo cron depois de o
        // worker cair no meio do envio pode já ter chegado ao WhatsApp.
        if (chatMessageId) {
          const { data: chatMsg } = await adminClient
            .from("chat_messages")
            .select("message_id")
            .eq("id", chatMessageId)
            .maybeSingle();
          if (chatMsg?.message_id) {
            await adminClient
              .from("message_queue")
              .update({ status: 'sent', processed_at: new Date().toISOString() })
              .eq("id", item.queue_id);
            results.push({ id: item.queue_id, status: 'sent', note: 'already_delivered' });
            continue;
          }
        }

        // Fetch instance details
        const { data: inst, error: instErr } = await adminClient
          .from("instances")
          .select("id, name, phone, provider, status, external_instance_id, external_instance_token, company_id")
          .eq("id", item.instance_id)
          .single();

        // Conexão fora do ar: adia 2 min sem gastar tentativa. Antes as 3 tentativas se esgotavam em
        // ~3 min e a mensagem falhava de vez (ou saía por uma sessão caída).
        if (inst && inst.status !== "connected") {
          await adminClient
            .from("message_queue")
            .update({
              status: 'pending',
              scheduled_at: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
              error_message: `Conexão ${inst.name} está ${inst.status || "fora do ar"}; envio adiado.`,
            })
            .eq("id", item.queue_id);
          results.push({ id: item.queue_id, status: 'deferred', note: 'instance_not_connected' });
          continue;
        }

        if (instErr || !inst?.external_instance_id) {
          throw new Error("Instance configuration or credentials not found (Missing ID)");
        }

        if (inst.provider?.toLowerCase() !== 'waha' && !inst?.external_instance_token) {
          throw new Error("Instance configuration or credentials not found (Missing Token)");
        }

        // Prepare payload for WAHA
        let action = "message.send_text";
        const nodeConfig: Record<string, any> = {};

        if (item.media_url) {
          action = "message.send_media";
          nodeConfig.url = item.media_url;
          nodeConfig.mediaType = item.media_type || "image";
          nodeConfig.caption = item.body || "";
        } else {
          nodeConfig.text = item.body || "";
        }

        const payload: StandardizedPayload = {
          action,
          node: {
            id: "queue-worker-node",
            type: item.media_url ? "media" : "text",
            order: 1,
            config: nodeConfig,
          },
          campaign: {
            id: "queue-worker-direct",
            name: "Queue Worker Outbox",
          },
          instance: {
            id: inst.id,
            name: inst.name,
            phone: inst.phone,
            provider: inst.provider,
            externalId: inst.external_instance_id,
            externalToken: inst.external_instance_token,
          },
          destination: {
            phone: item.phone,
            jid: item.phone.includes("@") ? item.phone : `${item.phone}@s.whatsapp.net`,
            name: "",
          },
        };

        // Enviar a mensagem para a WAHA
        const waResult = await sendWhatsAppMessage(payload);

        if (!waResult.ok) {
          throw new Error(`Provider Error: ${JSON.stringify(waResult.details || waResult)}`);
        }

        // Atualiza a mensagem do chat ligada a este item.
        const sentId = waResult.messageId || waResult.zaapId || null;
        if (item.source_type === 'chat' && chatMessageId) {
          // Se a cópia do WhatsApp já gravou o id, mantém o dela; senão grava o id da resposta do envio.
          const { data: current } = await adminClient
            .from("chat_messages")
            .select("message_id, status")
            .eq("id", chatMessageId)
            .maybeSingle();
          const updates: Record<string, unknown> = {};
          if (!current?.message_id && sentId) updates.message_id = sentId;
          if (!current?.status || ['pending', 'sending', 'failed'].includes(current.status)) updates.status = 'sent';
          if (Object.keys(updates).length > 0) {
            await adminClient.from("chat_messages").update(updates).eq("id", chatMessageId);
          }
        } else if (item.source_type === 'chat' && item.conversation_id) {
          // Itens antigos, de antes da coluna chat_message_id: casa pelo texto, só mensagem sem id.
          const { data: pendingMsgs } = await adminClient
            .from("chat_messages")
            .select("id")
            .eq("conversation_id", item.conversation_id)
            .eq("status", "pending")
            .eq("body", item.body || "")
            .is("message_id", null)
            .order("created_at", { ascending: true })
            .limit(1);
          if (pendingMsgs && pendingMsgs.length > 0) {
            await adminClient
              .from("chat_messages")
              .update({ status: "sent", message_id: sentId })
              .eq("id", pendingMsgs[0].id);
          }
        }

        // Atualizar status na fila
        await adminClient
          .from("message_queue")
          .update({
            status: 'sent',
            processed_at: new Date().toISOString(),
            attempts: item.attempts + 1
          })
          .eq("id", item.queue_id);

        results.push({ id: item.queue_id, status: 'sent' });

      } catch (err: any) {
        console.error(`Failed to process queue item ${item.queue_id}:`, err);
        
        const newAttempts = item.attempts + 1;
        const newStatus = newAttempts >= item.max_attempts ? 'failed' : 'pending';

        // Atualizar a fila com erro
        await adminClient
          .from("message_queue")
          .update({
            status: newStatus,
            error_message: err.message || 'Unknown error',
            attempts: newAttempts,
            scheduled_at: newStatus === 'pending' ? new Date(Date.now() + 60000).toISOString() : item.scheduled_at // Retry em 1 minuto
          })
          .eq("id", item.queue_id);

        if (item.source_type === 'chat' && chatMessageId) {
          // Mostra no chat: falha definitiva em vermelho; nas tentativas intermediárias, o erro fica
          // registrado e a mensagem continua pendente (nova tentativa em 1 minuto).
          await adminClient
            .from("chat_messages")
            .update(newStatus === 'failed'
              ? { status: "failed", error_message: err.message || "Falha no envio da mensagem" }
              : { error_message: `Tentativa ${newAttempts} de ${item.max_attempts} falhou: ${err.message || "erro"}. Tentando de novo.` })
            .eq("id", chatMessageId)
            .is("message_id", null);
        }

        results.push({ id: item.queue_id, status: newStatus, error: err.message });
      }
    }

    return new Response(JSON.stringify({ success: true, processed: results.length, results }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error: any) {
    console.error("Queue Worker Error:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
