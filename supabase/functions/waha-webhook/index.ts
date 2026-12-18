// Recebe os eventos direto do WAHA (sem o n8n no meio), traduz e entrega ao webhook-inbound, que
// continua sendo o único lugar que grava mensagens, status, grupos e conexão.
//
// URL configurada nas sessões do WAHA: <SUPABASE público>/functions/v1/waha-webhook
// Autenticação: cabeçalho x-qualify-webhook-secret = WAHA_WEBHOOK_SECRET (o WAHA manda como
// customHeaders, ver _shared/waha-direct.ts). Sem o segredo configurado, aceita com aviso no log.
//
// Sempre responde 200 a um evento autenticado, mesmo se o processamento falhar: o WAHA repetiria o
// envio 15 vezes e o erro já fica registrado em Logs > WhatsApp.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { rejectUnauthorizedWebhook, INBOUND_SECRET_HEADER } from "../_shared/inbound-auth.ts";
import { shortMessageId, translateWahaEvent, type InboundDelivery, type WahaEvent } from "../_shared/waha-inbound.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-qualify-webhook-secret",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** Texto da opção -> posição dela na enquete salva (handle-poll-response usa a posição). */
async function resolvePollOptionIndex(supabase: any, delivery: InboundDelivery): Promise<void> {
  const raw = delivery.body.raw_event as Record<string, any>;
  const messageId = String(raw.message_id || "");
  const optionText = String(raw.selected_option_text || "").trim().toLowerCase();
  if (!messageId || !optionText) return;
  const shortId = shortMessageId(messageId) || messageId;

  const { data: poll } = await supabase
    .from("poll_messages")
    .select("options")
    .or(`message_id.eq.${messageId},zaap_id.eq.${messageId},zaap_id.eq.${shortId},message_id.ilike.%${shortId}%`)
    .limit(1)
    .maybeSingle();

  const options: any[] = Array.isArray(poll?.options) ? poll.options : [];
  const index = options.findIndex((o) => {
    const label = typeof o === "string" ? o : (o?.name || o?.label || o?.text || o?.title || o?.optionName || "");
    return String(label).trim().toLowerCase() === optionText;
  });
  if (index >= 0) raw.selected_option_index = index;
}

/** Nome do grupo cadastrado na Qualify, para a conversa nova não ficar com o JID como nome. */
async function fillGroupName(supabase: any, delivery: InboundDelivery, cache: Map<string, string | null>): Promise<void> {
  const raw = delivery.body.raw_event as Record<string, any>;
  const groupId = raw.group_id ? String(raw.group_id) : "";
  if (!groupId || raw.group_name) return;
  if (!cache.has(groupId)) {
    const { data } = await supabase.from("group_campaigns").select("name").eq("group_jid", groupId).limit(1).maybeSingle();
    cache.set(groupId, data?.name || null);
  }
  const name = cache.get(groupId);
  if (name) raw.group_name = name;
}

const STATUS_PATHS = new Set(["/messages/sent", "/messages/delivered", "/messages/read", "/messages/failed", "/messages/status"]);

/**
 * Cópia de uma mensagem que nós mesmos enviamos (message.any com fromMe).
 *
 * O chat grava a mensagem como "pending" e sem id do WhatsApp; o id só chega quando a fila
 * (queue-worker) termina o envio. O WAHA devolve a cópia antes disso, e o gatilho do banco, sem achar
 * o id, criava uma segunda mensagem. Aqui:
 *  - se já existe mensagem com esse id no chat: nada a criar;
 *  - se existe a mensagem pendente sem id (mesmo texto, últimos minutos, mesma instância): grava o id
 *    do WhatsApp nela e marca como enviada, para os tiques (message.ack) acharem a mensagem;
 *  - senão (enviada pelo celular): segue o fluxo normal e entra no chat.
 * Devolve true quando a cópia foi absorvida e não deve ser repassada.
 */
async function absorbOwnEcho(
  supabase: any,
  instance: { id: string; company_id: string | null },
  delivery: InboundDelivery,
): Promise<boolean> {
  const raw = delivery.body.raw_event as Record<string, any>;
  if (raw.from_me !== true || STATUS_PATHS.has(delivery.path) || !delivery.path.startsWith("/messages/")) return false;
  const fullId = String(raw.id || "");
  if (!fullId || !instance.company_id) return false;
  const keyId = shortMessageId(fullId) || fullId;

  const { data: existing } = await supabase
    .from("chat_messages")
    .select("id, status")
    .eq("company_id", instance.company_id)
    .or(`message_id.eq.${fullId},message_id.ilike.%${keyId}%`)
    .limit(1)
    .maybeSingle();
  if (existing?.id) {
    if (existing.status === "pending" || existing.status === "sending") {
      await supabase.from("chat_messages").update({ status: "sent" }).eq("id", existing.id);
    }
    return true;
  }

  // Texto da cópia: legenda, quando o WAHA não baixou a mídia (o tradutor troca a mídia por texto).
  const isMediaPlaceholder = raw.media_placeholder === true;
  const text = String((isMediaPlaceholder ? raw.caption : (raw.body ?? raw.caption)) ?? "").trim();
  const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  let query = supabase
    .from("chat_messages")
    .select("id, conversation_id, chat_conversations!inner(instance_id, contact_phone, lead_id)")
    .eq("company_id", instance.company_id)
    .eq("sender_type", "operator")
    .eq("is_internal", false)
    .eq("chat_conversations.instance_id", instance.id)
    .is("message_id", null)
    .in("status", ["pending", "sending", "sent", "failed"])
    .gte("created_at", since);
  if (isMediaPlaceholder) {
    query = query.neq("message_type", "text");
    query = text ? query.eq("body", text) : query.or("body.is.null,body.eq.");
  } else {
    query = text ? query.eq("body", text) : query.neq("message_type", "text");
  }

  const { data: candidates, error } = await query.order("created_at", { ascending: true }).limit(20);
  if (error) {
    console.warn("[waha-webhook] Busca da mensagem pendente falhou:", error.message);
    return false;
  }
  if (!candidates?.length) return false;

  // Só a mensagem da MESMA conversa: o mesmo texto enviado a dois contatos não pode trocar os ids.
  const targetGroup = raw.group_id ? String(raw.group_id) : null;
  const targetPhone = raw.from_phone ? String(raw.from_phone).replace(/\D/g, "") : null;
  const targetLid = raw.from_lid ? String(raw.from_lid) : null;

  const leadIds = [...new Set(candidates.map((c: any) => c.chat_conversations?.lead_id).filter(Boolean))];
  const leadPhones = new Map<string, string>();
  if (leadIds.length > 0) {
    const { data: leads } = await supabase.from("leads").select("id, phone, lid").in("id", leadIds);
    for (const l of leads || []) leadPhones.set(l.id, `${l.phone || ""}|${l.lid || ""}`);
  }

  const samePhone = (a: string, b: string) => {
    if (!a || !b) return false;
    if (a === b) return true;
    // Brasil: com/sem o 9º dígito no mesmo DDD
    return a.startsWith("55") && b.startsWith("55") && a.slice(0, 4) === b.slice(0, 4) && a.slice(-8) === b.slice(-8);
  };

  const match = candidates.find((c: any) => {
    const contact = String(c.chat_conversations?.contact_phone || "");
    const [leadPhone = "", leadLid = ""] = (leadPhones.get(c.chat_conversations?.lead_id) || "").split("|");
    if (targetGroup) {
      const g = targetGroup.split("@")[0].replace(/\D/g, "");
      return contact.split("@")[0].replace(/\D/g, "") === g || leadPhone.split("@")[0].replace(/\D/g, "") === g;
    }
    if (targetLid && (contact === targetLid || leadLid === targetLid || leadLid === targetLid.split("@")[0])) return true;
    if (targetPhone) {
      return samePhone(contact.split("@")[0].replace(/\D/g, ""), targetPhone) || samePhone(leadPhone.replace(/\D/g, ""), targetPhone);
    }
    return false;
  });
  if (!match?.id) return false;

  await supabase
    .from("chat_messages")
    .update({ message_id: fullId, status: "sent", error_message: null, updated_at: new Date().toISOString() })
    .eq("id", match.id)
    .is("message_id", null);
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "method_not_allowed" }, 405);

  const unauthorized = rejectUnauthorizedWebhook(req, corsHeaders, "WAHA_WEBHOOK_SECRET", INBOUND_SECRET_HEADER);
  if (unauthorized) return unauthorized;

  const startedAt = Date.now();
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  let evt: WahaEvent | null = null;
  try {
    evt = await req.json();
  } catch {
    return json({ success: false, error: "invalid_json" }, 400);
  }

  const results: Array<{ path: string; status: number; body: unknown }> = [];
  let errorMessage: string | null = null;
  let instance: { id: string; user_id: string | null; company_id: string | null } | null = null;

  try {
    const session = String(evt?.session || "");
    if (session) {
      const { data } = await supabase
        .from("instances")
        .select("id, user_id, company_id")
        .eq("external_instance_id", session)
        .limit(1)
        .maybeSingle();
      instance = data || null;
    }

    const deliveries = translateWahaEvent(evt || {});
    const groupNames = new Map<string, string | null>();

    for (const delivery of deliveries) {
      if (instance && await absorbOwnEcho(supabase, instance, delivery)) {
        results.push({ path: delivery.path, status: 200, body: { absorbed: "own_echo" } });
        continue;
      }
      if (delivery.path === "/polls/vote") await resolvePollOptionIndex(supabase, delivery);
      await fillGroupName(supabase, delivery, groupNames);

      const response = await fetch(`${supabaseUrl}/functions/v1/webhook-inbound${delivery.path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify(delivery.body),
      });
      const text = await response.text();
      let body: unknown = text;
      try { body = JSON.parse(text); } catch { /* resposta em texto */ }
      results.push({ path: delivery.path || "/", status: response.status, body });
      if (!response.ok) errorMessage = `webhook-inbound${delivery.path} respondeu HTTP ${response.status}`;
    }
  } catch (err: any) {
    errorMessage = err?.message || String(err);
    console.error("[waha-webhook] Erro ao processar evento:", errorMessage);
  }

  // Registro em Logs > WhatsApp: o evento cru do WAHA e o que foi entregue ao webhook-inbound.
  try {
    await supabase.from("api_logs").insert({
      method: "POST",
      endpoint: "/functions/v1/waha-webhook",
      status_code: errorMessage ? 500 : 200,
      response_time_ms: Date.now() - startedAt,
      ip_address: req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || null,
      request_body: evt,
      response_body: { delivered: results },
      error_message: errorMessage,
      user_id: instance?.user_id || null,
      route: "waha-direct",
      action: evt?.event || null,
      instance_id: instance?.id || null,
    });
  } catch (logErr) {
    console.warn("[waha-webhook] Falha ao gravar api_logs:", logErr);
  }

  return json({ success: !errorMessage, event: evt?.event || null, delivered: results.length, error: errorMessage });
});
