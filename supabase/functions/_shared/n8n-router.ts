import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { normalizeGroupJids, normalizeTarget } from "./whatsapp-target.ts";
import { callWahaDirect, isDirectInstanceAction, isDirectWahaConfigured } from "./waha-direct.ts";
import { logProviderTraffic, parseForLog } from "./provider-traffic-log.ts";

export interface RoutedRequest {
  url: string;
  action: string;
}

export function routeProviderRequest(endpoint: string, method: string, requestBody: any): RoutedRequest {
  const cleanEndpoint = endpoint.split("?")[0].toLowerCase();

  // 1. Status Management (evaluated first to prevent /send- shadowing)
  if (
    cleanEndpoint.includes("-status") ||
    cleanEndpoint.includes("/status-") ||
    cleanEndpoint.includes("/send-status")
  ) {
    let action = "status.send";
    if (cleanEndpoint.includes("/send-text-status")) action = "status.text";
    else if (cleanEndpoint.includes("/send-image-status")) action = "status.image";
    else if (cleanEndpoint.includes("/send-video-status")) action = "status.video";
    else if (cleanEndpoint.includes("/send-voice-status") || cleanEndpoint.includes("/send-audio-status")) action = "status.voice";
    else if (cleanEndpoint.includes("/delete-status")) action = "status.delete";
    else if (cleanEndpoint.includes("/list-status")) action = "status.list";

    return {
      url: "https://n8n.d2x.site/webhook/manager_status",
      action
    };
  }

  // 2. Group Management
  if (
    cleanEndpoint.includes("/group") ||
    cleanEndpoint.includes("/update-group") ||
    cleanEndpoint.includes("/create-group")
  ) {
    let action = "group.list"; // default fallback for groups
    if (
      cleanEndpoint.includes("/groupinfo") ||
      cleanEndpoint.includes("/group-info") ||
      cleanEndpoint.includes("/group-metadata")
    ) {
      action = "groupInfo";
    }
    else if (cleanEndpoint.includes("/group-members")) action = "group.get_members";
    else if (cleanEndpoint.includes("/group-invitation-link")) action = "group.get_invite_link";
    else if (cleanEndpoint.includes("/revoke-group-invitation-link")) action = "group.revoke_invite_link";
    else if (cleanEndpoint.includes("/promote-group-admin")) action = "group.promote_admin";
    else if (cleanEndpoint.includes("/demote-group-admin")) action = "group.demote_admin";
    else if (cleanEndpoint.includes("/leave-group")) action = "group.leave";
    else if (cleanEndpoint.includes("/create-group")) action = "group.create";
    else if (cleanEndpoint.includes("/update-group-name")) action = "group.update_name";
    else if (cleanEndpoint.includes("/update-group-photo")) action = "group.update_photo";
    else if (cleanEndpoint.includes("/update-group-description")) action = "group.update_description";
    else if (cleanEndpoint.includes("/update-group-settings")) action = "group.update_settings";
    else if (cleanEndpoint.includes("/update-group-members")) {
      const memberAction = requestBody?.action?.toLowerCase();
      if (memberAction === "add") action = "group.add_member";
      else if (memberAction === "remove") action = "group.remove_member";
      else action = "group.update_members";
    }
    return {
      url: "https://n8n.d2x.site/webhook/manager_groups",
      action
    };
  }

  // 2. Message Management
  if (
    cleanEndpoint.includes("/send-") ||
    cleanEndpoint.includes("/delete-message") ||
    cleanEndpoint.includes("/read-message")
  ) {
    let action = "message.send_text"; // default fallback for messages
    if (cleanEndpoint.includes("/send-image")) action = "message.send_image";
    else if (cleanEndpoint.includes("/send-video")) {
      action = (requestBody?.PTV || requestBody?.isVideoNote) ? "message.send_ptv" : "message.send_video";
    }
    else if (cleanEndpoint.includes("/send-audio")) action = "message.send_audio";
    else if (cleanEndpoint.includes("/send-document")) action = "message.send_document";
    else if (cleanEndpoint.includes("/send-sticker")) action = "message.send_sticker";
    else if (cleanEndpoint.includes("/send-location")) action = "message.send_location";
    else if (cleanEndpoint.includes("/send-contact")) action = "message.send_contact";
    else if (cleanEndpoint.includes("/send-button")) action = "message.send_buttons";
    else if (cleanEndpoint.includes("/send-list")) action = "message.send_list";
    else if (cleanEndpoint.includes("/send-poll")) action = "message.send_poll";
    else if (cleanEndpoint.includes("/send-reaction")) action = "message.send_reaction";
    else if (cleanEndpoint.includes("/send-media")) action = "message.send_media";
    else if (cleanEndpoint.includes("/delete-message")) action = "message.delete";
    else if (cleanEndpoint.includes("/read-message")) action = "message.read";

    return {
      url: "https://n8n.d2x.site/webhook/manager_messages",
      action
    };
  }

  // 3. Contact Management
  if (
    cleanEndpoint.includes("/phone-exists") ||
    cleanEndpoint.includes("/block-contact") ||
    cleanEndpoint.includes("/unblock-contact") ||
    cleanEndpoint.includes("/contacts") ||
    cleanEndpoint.includes("/contact-profile") ||
    cleanEndpoint.includes("/contact-photo") ||
    cleanEndpoint.includes("/business-info")
  ) {
    let action = "contact.list"; // default fallback for contacts
    if (cleanEndpoint.includes("/phone-exists")) action = "contact.check_exists";
    else if (cleanEndpoint.includes("/block-contact")) action = "contact.block";
    else if (cleanEndpoint.includes("/unblock-contact")) action = "contact.unblock";
    else if (cleanEndpoint.includes("/contact-profile")) action = "contact.get_profile";
    else if (cleanEndpoint.includes("/contact-photo")) action = "contact.get_photo";
    else if (cleanEndpoint.includes("/business-info")) action = "contact.get_business_info";

    return {
      url: "https://n8n.d2x.site/webhook/manager_contacts",
      action
    };
  }

  // 4. Chat Management
  if (
    cleanEndpoint.includes("/chats") ||
    cleanEndpoint.includes("/mark-as-read") ||
    cleanEndpoint.includes("/archive-chat") ||
    cleanEndpoint.includes("/pin-chat") ||
    cleanEndpoint.includes("/mute-chat") ||
    cleanEndpoint.includes("/unmute-chat") ||
    cleanEndpoint.includes("/clear-chat") ||
    cleanEndpoint.includes("/delete-chat")
  ) {
    let action = "chat.list"; // default fallback for chats
    if (cleanEndpoint.includes("/mark-as-read")) action = "chat.mark_read";
    else if (cleanEndpoint.includes("/archive-chat")) action = "chat.archive";
    else if (cleanEndpoint.includes("/pin-chat")) action = "chat.pin";
    else if (cleanEndpoint.includes("/mute-chat")) action = "chat.mute";
    else if (cleanEndpoint.includes("/unmute-chat")) action = "chat.unmute";
    else if (cleanEndpoint.includes("/clear-chat")) action = "chat.clear";
    else if (cleanEndpoint.includes("/delete-chat")) action = "chat.delete";

    return {
      url: "https://n8n.d2x.site/webhook/manager_chats",
      action
    };
  }

  // 6. Business Management
  if (
    cleanEndpoint.includes("/product") ||
    cleanEndpoint.includes("/label") ||
    cleanEndpoint.includes("/collection") ||
    cleanEndpoint.includes("/business")
  ) {
    let action = "business.get_catalog";
    if (cleanEndpoint.includes("/product")) action = "business.send_product";
    else if (cleanEndpoint.includes("/business-profile")) action = "business.get_profile";

    return {
      url: "https://n8n.d2x.site/webhook/manager_whatsapp_business",
      action
    };
  }

  // 7. Instance Management (Fallback/Default)
  let instanceAction = "instance.status";
  if (cleanEndpoint.includes("/status")) instanceAction = "instance.status";
  else if (cleanEndpoint.includes("/restart")) instanceAction = "instance.restart";
  else if (cleanEndpoint.includes("/disconnect")) instanceAction = "instance.disconnect";
  else if (cleanEndpoint.includes("/qr-code")) instanceAction = "instance.qrcode";
  else if (cleanEndpoint.includes("/pairing-code")) instanceAction = "instance.connection.pairing-code";
  else if (cleanEndpoint.includes("/connect")) instanceAction = "instance.connect";
  else if (cleanEndpoint.includes("/update-every-webhooks")) instanceAction = "instance.update_every_webhooks";
  else if (cleanEndpoint.includes("/update-webhook")) instanceAction = "instance.update_webhook";

  return {
    url: "https://n8n.d2x.site/webhook/manager_instance",
    action: instanceAction
  };
}


function getCategoryKeyForEndpoint(endpoint: string): string {
  const cleanEndpoint = endpoint.split("?")[0].toLowerCase();
  if (
    cleanEndpoint.includes("/group") ||
    cleanEndpoint.includes("/update-group") ||
    cleanEndpoint.includes("/create-group")
  ) {
    return "groups";
  }
  // WhatsApp Stories / Status endpoints (e.g. /send-text-status, /delete-status, etc.)
  if (
    cleanEndpoint.includes("-status") ||
    cleanEndpoint.includes("/status-") ||
    cleanEndpoint.includes("/send-status") ||
    cleanEndpoint.includes("/list-status") ||
    cleanEndpoint.includes("/delete-status")
  ) {
    return "status";
  }
  // Instance Connection Status (e.g. /status, /instance-status, /restart, /disconnect)
  if (
    cleanEndpoint === "/status" ||
    cleanEndpoint.includes("/instance") ||
    cleanEndpoint.includes("/qr-code") ||
    cleanEndpoint.includes("/connect")
  ) {
    return "instance";
  }
  if (
    cleanEndpoint.includes("/send-") ||
    cleanEndpoint.includes("/delete-message") ||
    cleanEndpoint.includes("/read-message")
  ) {
    return "messages";
  }
  if (
    cleanEndpoint.includes("/phone-exists") ||
    cleanEndpoint.includes("/block-contact") ||
    cleanEndpoint.includes("/unblock-contact") ||
    cleanEndpoint.includes("/contacts")
  ) {
    return "contacts";
  }
  if (
    cleanEndpoint.includes("/chats") ||
    cleanEndpoint.includes("/mark-as-read") ||
    cleanEndpoint.includes("/archive-chat") ||
    cleanEndpoint.includes("/pin-chat")
  ) {
    return "chat";
  }
  if (
    cleanEndpoint.includes("/product") ||
    cleanEndpoint.includes("/label") ||
    cleanEndpoint.includes("/collection") ||
    cleanEndpoint.includes("/business")
  ) {
    return "business";
  }
  return "instance";
}

export async function callWhatsAppProvider(
  instanceId: string,
  instanceToken: string,
  endpoint: string,
  method: string,
  body: any,
  headers: Record<string, string> = {},
  internalDbId?: string,
  triggerN8n: boolean = true,
  // Recebe a URL e o corpo exatos enviados ao destino (n8n), para log/cURL na tela de execuções.
  onRequest?: (request: { url: string; method: string; body: unknown }) => void
): Promise<Response> {
  // Normalize body/payload
  let content = body ? { ...body } : {};

  // Extract query parameters and merge into content
  if (endpoint.includes("?")) {
    const queryStr = endpoint.split("?")[1];
    const params = new URLSearchParams(queryStr);
    for (const [key, val] of params.entries()) {
      content[key] = val;
    }
  }

  // Extract path parameters for GET requests
  const cleanEndpoint = endpoint.split("?")[0];
  if (cleanEndpoint.includes("/phone-exists/")) {
    const parts = cleanEndpoint.split("/phone-exists/");
    if (parts[1]) content.phone = parts[1];
  } else if (cleanEndpoint.includes("/group-invitation-link/")) {
    const parts = cleanEndpoint.split("/group-invitation-link/");
    if (parts[1]) content.groupId = parts[1];
  }

  // Route to the correct n8n endpoint
  const routed = routeProviderRequest(endpoint, method, content);

  // WAHA é o único provedor (Z-API e Evolution foram removidos). O n8n recebe sempre "waha".
  const actualProvider = "waha";
  let webhookUrl = "";
  let instanceName = "";
  let resolvedInstanceId = instanceId;
  let resolvedInstanceToken = instanceToken;
  let resolvedInternalDbId = internalDbId;
  // Instância marcada para falar direto com o WAHA (instances.transport = 'direct'); ver _shared/waha-direct.ts.
  let directInstance: { id: string; external_instance_id: string | null; user_id: string | null; inbound_transport: string | null } | null = null;
  let instanceUserId: string | null = null;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (supabaseUrl && supabaseServiceKey) {
      const supabase = createClient(supabaseUrl, supabaseServiceKey);
      // "*" em vez de listar colunas: se a coluna transport ainda não existir (migration atrasada), a busca não quebra.
      let query = supabase.from("instances").select("*");
      if (internalDbId) {
        query = query.eq("id", internalDbId);
      } else if (instanceId) {
        // Só monta o filtro or() com IDs de formato seguro; qualquer outro texto busca apenas por external_instance_id.
        const safeId = String(instanceId);
        query = /^[A-Za-z0-9_-]+$/.test(safeId)
          ? query.or(`id.eq.${safeId},external_instance_id.eq.${safeId}`)
          : query.eq("external_instance_id", safeId);
      }
      const { data: instances } = await query.limit(1);
      
      const instance = instances && instances.length > 0 ? instances[0] : null;

      if (instance) {
        instanceName = instance.name || "";
        resolvedInstanceId = instance.external_instance_id || instance.id || instanceId;
        resolvedInstanceToken = instance.external_instance_token || instanceToken;
        resolvedInternalDbId = instance.id;
        instanceUserId = instance.user_id || null;
        if (instance.transport === "direct") {
          directInstance = {
            id: instance.id,
            external_instance_id: instance.external_instance_id,
            user_id: instanceUserId,
            inbound_transport: instance.inbound_transport ?? null,
          };
        }

        if (instance.user_id && triggerN8n) {
          const categoryKey = getCategoryKeyForEndpoint(endpoint);
          const { data: webhookConfig } = await supabase
            .from("webhook_configs")
            .select("url, is_active")
            .eq("user_id", instance.user_id)
            .eq("category", categoryKey)
            .maybeSingle();

          if (webhookConfig?.is_active && webhookConfig?.url) {
            webhookUrl = webhookConfig.url;
          }
        }
      }
    }
  } catch (dbErr: any) {
    console.error("[n8n-router] Error fetching webhook config from DB:", dbErr.message);
  }

  // Conexão direta com o WAHA: por enquanto só as ações da sessão (status, QR, pareamento, reiniciar,
  // desconectar). O resto continua pelo n8n abaixo.
  if (directInstance && isDirectInstanceAction(routed.action)) {
    if (isDirectWahaConfigured()) {
      try {
        onRequest?.({ url: `WAHA direto: ${routed.action}`, method, body: content });
      } catch (cbErr) {
        console.warn("[n8n-router] onRequest callback failed (non-fatal):", cbErr);
      }
      return await callWahaDirect(routed.action, directInstance, content);
    }
    console.warn("[n8n-router] Instância em modo direto, mas WAHA_BASE_URL não está configurada: usando o n8n.");
  }

  // Normalizar JIDs de grupo de acordo com o provedor (WAHA sempre @g.us, nunca -group)
  content = normalizeGroupJids(content);

  // Grupo vai como <dígitos>@g.us; contato, só com os dígitos (ver _shared/whatsapp-target.ts).
  const rawTarget = String(content?.chatId || content?.phone || "");
  const { isGroup, target: normalizedTarget } = normalizeTarget(rawTarget);
  const targetChatId = rawTarget ? normalizedTarget : rawTarget;

  const targetUrl = webhookUrl || routed.url;
  
  // Extract API key if available
  // Chaves globais (CLIENT_TOKEN/AUTHORIZATION) só vão para o n8n central, nunca para a URL que o usuário cadastrou.
  const apiKey = webhookUrl
    ? ""
    : (headers["Client-Token"] || headers["Authorization"] || Deno.env.get("CLIENT_TOKEN") || "");

  const mentionAllBool = Boolean(content?.mention_all ?? false);
  let mentionsArr: string[] = [];
  if (Array.isArray(content?.mentions) && content.mentions.length > 0) {
    mentionsArr = content.mentions.map((m: any) => {
      const str = String(m || "").trim();
      if (str.toLowerCase() === "all") return "all";
      const cleanDigits = str.replace("@c.us", "").replace("@s.whatsapp.net", "").replace(/\D/g, "");
      return cleanDigits ? `${cleanDigits}@c.us` : str;
    }).filter(Boolean);
  } else if (mentionAllBool) {
    mentionsArr = ["all"];
  }

  const updatedContent = (content && typeof content === "object") ? {
    ...content,
    chatId: targetChatId,
    phone: targetChatId,
    mention_all: mentionAllBool,
    ...(isGroup && mentionsArr.length > 0 ? { mentions: mentionsArr } : {}),
  } : content;

  const n8nPayload = {
    provider: actualProvider,
    instance_id: resolvedInstanceId || "",
    instance_token: resolvedInstanceToken || "",
    internal_db_id: resolvedInternalDbId || "",
    instance_name: instanceName || "",
    api_key: apiKey,
    action: routed.action,
    chatId: targetChatId,
    mention_all: mentionAllBool,
    mentions: isGroup ? mentionsArr : [],
    content: updatedContent,
  };


  console.log(`[n8n-router] Routing: ${endpoint} (${method}) -> ${targetUrl} [Action: ${routed.action}]`);

  try {
    onRequest?.({ url: targetUrl, method: "POST", body: n8nPayload });
  } catch (cbErr) {
    console.warn("[n8n-router] onRequest callback failed (non-fatal):", cbErr);
  }

  const controller = new AbortController();
  const isMedia = endpoint.includes("/send-video") || endpoint.includes("/send-audio") || endpoint.includes("/send-document") || endpoint.includes("/send-media");
  const timeoutMs = isMedia ? 120000 : 60000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const startedAt = Date.now();
  const traffic = {
    route: "n8n" as const,
    action: routed.action,
    method: "POST",
    url: targetUrl,
    requestBody: n8nPayload,
    startedAt,
    instanceId: resolvedInternalDbId || null,
    userId: instanceUserId,
  };

  try {
    const response = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(n8nPayload),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    // Lê a resposta uma vez, para registrar em Logs > WhatsApp e devolver a quem chamou.
    const responseText = await response.text();
    await logProviderTraffic({
      ...traffic,
      statusCode: response.status,
      responseBody: parseForLog(responseText),
      errorMessage: response.ok ? null : `HTTP ${response.status}`,
    });

    if (!response.ok) {
      return new Response(responseText, { status: response.status, headers: { "Content-Type": response.headers.get("content-type") || "application/json" } });
    }

    if (actualProvider === "waha") {
      let data: any = null;
      try {
        data = responseText ? JSON.parse(responseText) : null;
      } catch (e) {
        return new Response(responseText, {
          status: response.status,
          headers: response.headers,
        });
      }

      const cleanEndpoint = endpoint.split("?")[0].toLowerCase();
      if (cleanEndpoint === "/groups" || cleanEndpoint === "/chats") {
        const normalizedGroups = normalizeWahaGroups(data);
        return new Response(JSON.stringify(normalizedGroups), {
          status: response.status,
          headers: {
            "Content-Type": "application/json",
          },
        });
      }

      if (cleanEndpoint === "/group-members") {
        const normalizedMembers = normalizeWahaGroupMembers(data);
        return new Response(JSON.stringify(normalizedMembers), {
          status: response.status,
          headers: {
            "Content-Type": "application/json",
          },
        });
      }

      return new Response(JSON.stringify(data), {
        status: response.status,
        headers: {
          "Content-Type": "application/json",
        },
      });
    }

    return new Response(responseText, { status: response.status, headers: { "Content-Type": response.headers.get("content-type") || "application/json" } });
  } catch (err: any) {
    clearTimeout(timeoutId);
    const message = err.name === 'AbortError'
      ? `N8N Webhook Timeout (Demorou mais de ${Math.round(timeoutMs / 1000)} segundos)`
      : (err?.message || String(err));
    await logProviderTraffic({ ...traffic, statusCode: 0, errorMessage: message });
    if (err.name === 'AbortError') {
      throw new Error(message);
    }
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// WAHA RESPONSE NORMALIZERS
// ═══════════════════════════════════════════════════════════════════════════════

function normalizeWahaGroups(wahaData: any): any[] {
  let raw = wahaData;
  if (Array.isArray(raw) && raw.length === 1 && raw[0] && typeof raw[0] === "object") {
    if (raw[0].body) raw = raw[0].body;
    else if (raw[0].data) raw = raw[0].data;
  }
  
  const normalized: any[] = [];
  const processGroupObj = (key: string, groupVal: any) => {
    const cleanDigits = key.replace("-group", "").replace("@g.us", "").replace(/\D/g, "");
    const groupJid = `${cleanDigits}@g.us`;
    
    normalized.push({
      phone: groupJid,
      jid: groupJid,
      name: groupVal.subject || groupVal.name || "",
      isGroup: true,
      pinned: String(groupVal.pinned || false),
      archived: String(groupVal.archived || false),
      messagesUnread: String(groupVal.unreadCount || 0),
      isMuted: String(groupVal.isMuted || false),
      communityId: groupVal.isCommunity ? (groupVal.id || "") : "",
      lastMessageTime: String(groupVal.creation || "")
    });
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") {
        if (item.id && (item.subject !== undefined || item.name !== undefined)) {
          processGroupObj(item.id, item);
        } else {
          for (const [key, val] of Object.entries(item)) {
            if (val && typeof val === "object" && key.includes("@g.us")) {
              processGroupObj(key, val);
            }
          }
        }
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [key, val] of Object.entries(raw)) {
      if (val && typeof val === "object") {
        processGroupObj(key, val);
      }
    }
  }
  
  return normalized;
}

function normalizeWahaGroupMembers(wahaData: any): any {
  let raw = wahaData;
  if (Array.isArray(raw) && raw.length === 1 && raw[0] && typeof raw[0] === "object") {
    if (raw[0].body) raw = raw[0].body;
    else if (raw[0].data) raw = raw[0].data;
  }

  let participantsList: any[] = [];
  const extractParticipants = (obj: any) => {
    const list = obj.participants || obj.members || [];
    if (Array.isArray(list)) {
      for (const p of list) {
        if (p) {
          let phoneRaw = p.phoneNumber || p.phone || p.id || "";
          if (phoneRaw.includes("@")) {
            phoneRaw = phoneRaw.split("@")[0];
          }
          if (phoneRaw) {
            participantsList.push({
              phone: phoneRaw,
              name: p.name || "",
              isAdmin: p.admin === "admin" || p.admin === "superadmin" || p.admin === true || p.isAdmin === true
            });
          }
        }
      }
    }
  };

  if (Array.isArray(raw)) {
    const first = raw[0];
    if (first && (first.participants || first.members)) {
      extractParticipants(first);
    } else {
      for (const item of raw) {
        if (item) {
          let phoneRaw = item.phoneNumber || item.phone || item.id || "";
          if (phoneRaw.includes("@")) {
            phoneRaw = phoneRaw.split("@")[0];
          }
          if (phoneRaw) {
            participantsList.push({
              phone: phoneRaw,
              name: item.name || "",
              isAdmin: item.admin === "admin" || item.admin === "superadmin" || item.admin === true || item.isAdmin === true
            });
          }
        }
      }
    }
  } else if (raw && typeof raw === "object") {
    extractParticipants(raw);
  }

  return [{ participants: participantsList }];
}
// Trigger
