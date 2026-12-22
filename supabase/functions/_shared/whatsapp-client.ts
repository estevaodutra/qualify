import { callWhatsAppProvider } from "./n8n-router.ts";
import { isGroupTarget, toContactNumber, toGroupJid } from "./whatsapp-target.ts";
import { statusFromProviderState, type InstanceStatus } from "./instance-session.ts";

export interface StandardizedPayload {
  action: string;
  node: {
    id: string;
    type: string;
    order: number;
    config: Record<string, any>;
  };
  campaign: {
    id: string;
    name: string;
  };
  instance: {
    id: string;
    name: string;
    phone: string;
    provider: string;
    externalId: string;
    externalToken: string;
  };
  destination: {
    phone: string;
    jid: string;
    name: string;
  };
}

export interface ProviderResponse {
  zaapId?: string;
  messageId?: string;
  ok: boolean;
  status: number;
  details?: any;
  requestUrl?: string;
  requestBody?: any;
  curl?: string;
}

function getProviderHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  try {
    const clientToken = Deno.env.get("CLIENT_TOKEN");
    const authorization = Deno.env.get("AUTHORIZATION");
    if (clientToken) headers["Client-Token"] = clientToken;
    if (authorization) headers["Authorization"] = authorization;
  } catch (e) {
    // Catch environment access errors if run in non-node/deno context
  }
  return headers;
}

export async function sendWhatsAppMessage(payload: StandardizedPayload | any): Promise<ProviderResponse> {
  const action = payload.action;
  const instance = payload.instance || {};
  const destination = payload.destination || {
    phone: payload.target || payload.phone || "",
    jid: payload.target || payload.jid || "",
    name: payload.name || "",
  };
  const node = payload.node || {
    id: payload.nodeId || "",
    type: payload.nodeType || "",
    order: 0,
    config: payload.config || {},
  };
  const { provider, externalId, externalToken } = instance;
  
  // Grupo vai como <dígitos>@g.us; contato, só com os dígitos (ver _shared/whatsapp-target.ts).
  const jid = destination?.jid || "";
  const phone = destination?.phone || "";
  const isGroup = isGroupTarget(jid) || isGroupTarget(phone);
  const target = isGroup
    ? toGroupJid(isGroupTarget(jid) ? jid : phone)
    : toContactNumber(phone || jid || "");

  console.log(`[whatsapp-client] Sending action ${action} to ${target} via provider ${provider} (isGroup: ${isGroup})`);

  let endpoint = "";
  let body: Record<string, any> = { 
    phone: target,
    chatId: target,
  };

  const config = node?.config || payload.config || {};

  // Mention handling:
  const mentionAll = Boolean(config.mention_all ?? config.mentionAll ?? false);
  const mentionMember = Boolean(config.mentionMember ?? config.mention_member ?? false);

  let mentions: string[] = [];
  if (Array.isArray(config.mentions) && config.mentions.length > 0) {
    mentions = config.mentions.map((m: any) => {
      const str = String(m || "").trim();
      if (str.toLowerCase() === "all") return "all";
      const cleanDigits = str.replace("@c.us", "").replace("@s.whatsapp.net", "").replace(/\D/g, "");
      return cleanDigits ? `${cleanDigits}@c.us` : str;
    }).filter(Boolean);
  } else if (mentionAll) {
    mentions = ["all"];
  } else if (mentionMember && isGroup) {
    const memberPhone = config.memberPhone || config.phone || (phone && !isGroupTarget(phone) ? phone : "") || (jid && !isGroupTarget(jid) ? jid : "");
    const cleanMember = String(memberPhone || "").replace("@c.us", "").replace("@s.whatsapp.net", "").replace(/\D/g, "");
    if (cleanMember) {
      mentions = [`${cleanMember}@c.us`];
    }
  }

  body.mention_all = mentionAll;
  if (isGroup && mentions.length > 0) {
    body.mentions = mentions;
  }

  switch (action) {
    case "message.send_text":
    case "message.send_user_input":
    case "message.send_question":
    case "message.send_interactive":
    case "message.send_pergunta":
      endpoint = "/send-text";
      body.message = config.text || config.content || config.message || config.question || config.questionText || "";
      break;

    case "message.send_image":
      endpoint = "/send-image";
      body.image = config.url;
      body.caption = config.caption || "";
      if (config.viewOnce !== undefined) body.viewOnce = config.viewOnce;
      break;

    case "message.send_video":
      endpoint = "/send-video";
      body.video = config.url;
      body.caption = config.caption || "";
      if (config.isVideoNote !== undefined) {
        body.PTV = config.isVideoNote;
      }
      if (config.viewOnce !== undefined) body.viewOnce = config.viewOnce;
      break;

    case "message.send_ptv":
      endpoint = "/send-video";
      body.video = config.url;
      body.PTV = true;
      break;

    case "message.send_audio":
      endpoint = "/send-audio";
      body.audio = config.url;
      body.waveform = config.waveform ?? config.isVoiceMessage ?? true;
      body.viewOnce = config.viewOnce ?? false;
      break;

    case "message.send_document":
      endpoint = "/send-document";
      body.document = config.url;
      body.extension = config.extension || "pdf";
      body.fileName = config.filename || config.fileName || "document";
      break;

    case "message.send_sticker":
      endpoint = "/send-sticker";
      body.sticker = config.url;
      break;

    case "message.send_location":
      endpoint = "/send-location";
      body.latitude = config.latitude;
      body.longitude = config.longitude;
      body.title = config.title || config.name || "";
      body.address = config.address || "";
      break;

    case "message.send_contact":
      endpoint = "/send-contact";
      body.contactName = config.contactName || config.fullName || config.name || "";
      body.contactPhone = config.contactPhone || config.phone || "";
      break;

    case "message.send_buttons":
      endpoint = "/send-button-list";
      body.message = config.text || config.content || "";
      body.title = config.title || "";
      body.footer = config.footer || "";
      body.buttons = (config.buttons || []).map((btn: any) => {
        const mappedBtn: any = {
          id: btn.id || btn.value || Math.random().toString(),
          label: btn.label || btn.text || "",
          type: btn.type || "REPLY",
        };
        
        if (btn.url) mappedBtn.url = btn.url;
        if (btn.phone) mappedBtn.phone = btn.phone;
        
        return mappedBtn;
      });
      break;

    case "message.send_list":
      endpoint = "/send-list";
      body.message = config.text || config.content || "";
      body.title = config.title || "";
      body.buttonText = config.buttonText || "Opções";
      body.footer = config.footer || "";
      body.sections = (config.sections || []).map((sec: any) => ({
        title: sec.title || "",
        rows: (sec.rows || []).map((row: any) => ({
          rowId: row.rowId || row.id || Math.random().toString(),
          title: row.title || "",
          description: row.description || "",
        })),
      }));
      break;

    case "message.send_poll":
      endpoint = "/send-poll";
      body.pollName = config.question || config.title || "";
      body.options = (Array.isArray(config.options) ? config.options : []).map((opt: any) =>
        typeof opt === "string" ? opt : (opt?.label || String(opt || ""))
      );
      body.multipleAnswers = Boolean(config.multiSelect);
      break;

    case "message.send_reaction":
      endpoint = "/send-reaction";
      body.messageId = config.messageId;
      body.reaction = config.reaction;
      break;

    case "message.send_media": {
      // Dynamic fallback for media node
      const mediaUrl = config.url || "";
      const mediaType = config.mediaType || "image";
      body.caption = config.caption || "";

      if (mediaType === "image") {
        endpoint = "/send-image";
        body.image = mediaUrl;
      } else if (mediaType === "video") {
        endpoint = "/send-video";
        body.video = mediaUrl;
      } else if (mediaType === "ptv") {
        endpoint = "/send-video";
        body.video = mediaUrl;
        body.PTV = true;
      } else if (mediaType === "audio") {
        endpoint = "/send-audio";
        body.audio = mediaUrl;
        body.waveform = config.waveform ?? config.isVoiceMessage ?? true;
        body.viewOnce = config.viewOnce ?? false;
        delete body.caption;
      } else {
        endpoint = "/send-document";
        body.document = mediaUrl;
        body.extension = config.extension || mediaUrl.split(".").pop() || "pdf";
        body.fileName = config.filename || "file";
      }
      break;
    }

    // Group management:
    case "group.create":
      endpoint = "/create-group";
      body = {
        groupName: config.name || config.groupName || "",
        phones: config.phones || [],
        ...(config.photoUrl || config.image || config.picture ? {
          photoUrl: config.photoUrl || config.image || config.picture,
          image: config.photoUrl || config.image || config.picture,
          picture: config.photoUrl || config.image || config.picture,
        } : {}),
        ...(config.description ? {
          description: config.description,
        } : {}),
      };
      break;

    case "group.get_invite_link":
      endpoint = `/group-invitation-link/${encodeURIComponent(target || config.groupJid || config.groupId || "")}`;
      body = {
        phone: target || config.groupJid || config.groupId || "",
        groupId: target || config.groupJid || config.groupId || "",
      };
      break;

    case "group.update_name":
      endpoint = "/update-group-name";
      body.phone = target || config.groupJid || "";
      body.groupName = config.newName || config.name || config.groupName || "";
      break;

    case "group.update_photo":
      endpoint = "/update-group-photo";
      body.phone = target || config.groupJid || "";
      body.image = config.url || config.photoUrl || config.image || "";
      break;

    case "group.update_description":
      endpoint = "/update-group-description";
      body.phone = target || config.groupJid || "";
      body.description = config.description || "";
      break;

    case "group.update_settings":
      // Sem este caso, o bloco caía no envio de texto e mandava uma mensagem vazia para o grupo.
      endpoint = "/update-group-settings";
      body = {
        phone: target || config.groupJid || "",
        adminOnlyMessage: Boolean(config.adminOnlyMessage),
        adminOnlyEditInfo: Boolean(config.adminOnlyEditInfo),
        adminOnlySettings: Boolean(config.adminOnlyEditInfo),
        approvalMode: Boolean(config.approvalMode),
        locked: Boolean(config.locked),
      };
      break;

    case "group.add_participant":
      endpoint = "/update-group-members";
      body = {
        phone: target,
        phones: (config.phones || [config.phone]).filter(Boolean),
        action: "ADD",
      };
      break;

    case "group.remove_participant":
      endpoint = "/update-group-members";
      body = {
        phone: target,
        phones: (config.phones || [config.phone]).filter(Boolean),
        action: "REMOVE",
      };
      break;

    case "group.promote_admin":
      endpoint = "/update-group-members";
      body = {
        phone: target,
        phones: (config.phones || [config.phone]).filter(Boolean),
        action: "PROMOTE",
      };
      break;

    case "group.demote_admin":
      endpoint = "/update-group-members";
      body = {
        phone: target,
        phones: (config.phones || [config.phone]).filter(Boolean),
        action: "DEMOTE",
      };
      break;

    case "status.post": {
      const statusType = (config.statusType as string) || "text";
      if (statusType === "text") {
        endpoint = "/send-text-status";
        body = {
          message: config.content || config.text || ""
        };
      } else if (statusType === "image") {
        endpoint = "/send-image-status";
        body = {
          image: config.url,
          caption: config.caption || ""
        };
      } else if (statusType === "video") {
        endpoint = "/send-video-status";
        body = {
          video: config.url,
          caption: config.caption || ""
        };
      } else if (statusType === "voice" || statusType === "audio") {
        endpoint = "/send-voice-status";
        body = {
          audio: config.url
        };
      }
      break;
    }

    case "status.send_image":
      endpoint = "/send-image-status";
      body = {
        image: config.url,
        caption: config.caption || ""
      };
      break;

    case "status.send_video":
      endpoint = "/send-video-status";
      body = {
        video: config.url,
        caption: config.caption || ""
      };
      break;

    default:
      console.warn(`[whatsapp-client] Unknown action mapping: ${action}. Trying to fallback to send-text.`);
      endpoint = "/send-text";
      body.message = config.text || config.content || config.message || config.question || config.questionText || config.title || config.caption || "";
      if (!body.message && typeof config === "string") {
        body.message = config;
      }
  }

  // URL e curl só servem para log. Começam com o endpoint lógico e são trocados pela requisição
  // real enviada ao destino (n8n) assim que ela é montada. Token da instância e chave de API são mascarados.
  let url = `provider://instances/${externalId}${endpoint}`;
  const headers = getProviderHeaders();
  let requestBody: any = body;
  let curl = `POST ${url} -d '${JSON.stringify(body)}'`;
  const captureRequest = (req: { url: string; method: string; body: unknown }) => {
    const masked: any = req.body && typeof req.body === "object" ? { ...(req.body as Record<string, unknown>) } : req.body;
    if (masked && typeof masked === "object") {
      if (masked.instance_token) masked.instance_token = "***";
      if (masked.api_key) masked.api_key = "***";
    }
    url = req.url;
    requestBody = masked;
    const json = JSON.stringify(masked, null, 2).replace(/'/g, "'\\''");
    curl = `curl -X ${req.method} '${req.url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${json}'`;
  };

  try {
    const response = await callWhatsAppProvider(
      externalId || instance.id || "",
      externalToken || "",
      endpoint,
      "POST",
      body,
      headers,
      instance.id,
      true,
      captureRequest
    );

    const text = await response.text();
    let responseData: any;
    try {
      responseData = JSON.parse(text);
    } catch {
      responseData = { raw: text };
    }

    if (!response.ok) {
      // If HTTP 500 / 502 / 503 / 504 transient error, retry once after 2 seconds.
      // Mensagens NÃO: um 502/504 do n8n pode vir depois de o WAHA já ter enviado, e o reenvio
      // mandava a mensagem em dobro. Quem reenvia mensagem é a fila (queue-worker), que confere antes.
      if (response.status >= 500 && !action.startsWith("message.")) {
        console.warn(`[whatsapp-client] Provider returned HTTP ${response.status}, retrying once in 2s...`);
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const retryResp = await callWhatsAppProvider(
            externalId || instance.id || "",
            externalToken || "",
            endpoint,
            "POST",
            body,
            headers,
            instance.id
          );
          if (retryResp.ok) {
            const retryText = await retryResp.text();
            let retryData: any;
            try { retryData = JSON.parse(retryText); } catch { retryData = { raw: retryText }; }
            let norm = retryData;
            if (Array.isArray(retryData)) norm = retryData[0] || {};
            if (!norm || typeof norm !== "object") norm = {};
            const rZaapId = norm.zaapId || norm.id || null;
            const rMsgId = norm.messageId || norm.id || null;
            const rWahaId = norm?.key?.id || null;
            console.log(`[whatsapp-client] ✅ Retry succeeded with status ${retryResp.status}`);
            return {
              ok: true,
              status: retryResp.status,
              zaapId: rZaapId,
              messageId: rMsgId || rWahaId,
              details: norm,
              requestUrl: url,
              requestBody,
              curl,
            };
          }
        } catch (retryErr) {
          console.error(`[whatsapp-client] Retry attempt failed:`, retryErr);
        }
      }

      console.error(`[whatsapp-client] WAHA Error (HTTP ${response.status}):`, responseData);
      return {
        ok: false,
        status: response.status,
        details: responseData,
        requestUrl: url,
        requestBody,
        curl,
      };
    }

    // Normalize N8N custom webhook response format
    let normalizedData = responseData;
    if (Array.isArray(responseData)) {
      normalizedData = responseData[0] || {};
    }
    if (!normalizedData || typeof normalizedData !== "object") {
      normalizedData = {};
    }

    const zaapId = normalizedData.zaapId || normalizedData.id || null;
    const messageId = normalizedData.messageId || normalizedData.id || null;
    const wahaMessageId = normalizedData?.key?.id || null;
    const isMessageAction = action.startsWith("message.");
    const hasId = !!(zaapId || messageId || wahaMessageId);
    // HTTP 200 sem id e com corpo dizendo que deu erro (o n8n responde 200 mesmo quando o WAHA
    // recusou): é falha. Antes contava como enviada e a mensagem sumia sem aviso. Sem id e sem sinal
    // de erro continua "enviada" (alguns fluxos do n8n não devolvem o id; reenviar duplicaria).
    const bodyText = JSON.stringify(normalizedData || {}).toLowerCase();
    const bodySaysError = !hasId && (
      normalizedData?.success === false ||
      normalizedData?.ok === false ||
      !!normalizedData?.error ||
      !!normalizedData?.errors ||
      String(normalizedData?.status || "").toLowerCase() === "error" ||
      /"statuscode":\s*(4|5)\d\d/.test(bodyText)
    );
    const isSuccess = response.ok && !(isMessageAction && bodySaysError);
    if (isMessageAction && bodySaysError) {
      console.error(`[whatsapp-client] ${action}: HTTP ${response.status} mas a resposta indica erro:`, normalizedData);
    }

    return {
      ok: isSuccess,
      status: response.status,
      zaapId,
      messageId: messageId || wahaMessageId,
      details: normalizedData,
      requestUrl: url,
      requestBody,
      curl,
    };
  } catch (error: any) {
    console.error("[whatsapp-client] Network error calling WAHA:", error);
    return {
      ok: false,
      status: 500,
      details: error.message || error,
      requestUrl: url,
      requestBody,
      curl,
    };
  }
}

// Fetch group members from WAHA (via n8n)
export async function groupGetMembers(instance: any, groupJid: string): Promise<any[]> {
  const { external_instance_id: id, external_instance_token: token } = instance;
  
  // O WAHA espera o JID do grupo com @g.us (nunca -group).
  const groupId = groupJid.includes("@") ? groupJid : `${groupJid.replace("-group", "")}@g.us`;
  
  console.log(`[whatsapp-client] Fetching group members: groupId=${groupId}`);
  
  const response = await callWhatsAppProvider(
    id,
    token,
    `/group-members?groupId=${groupId}`,
    "GET",
    null,
    getProviderHeaders(),
    instance.id
  );
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`WAHA group-members error (${response.status}): ${errorText}`);
  }
  
  const data = await response.json();
  // Lista de membros. Formato: [{ phone: "...", name: "...", isAdmin: false }]
  return data;
}

function parseConnectedFlag(value: unknown): boolean | null {
  if (value === true || String(value).toLowerCase() === "true") return true;
  if (value === false || String(value).toLowerCase() === "false") return false;
  return null;
}

// Fetch instance status
export async function getInstanceStatus(instance: any, triggerN8n: boolean = true): Promise<any> {
  const { external_instance_id: id, external_instance_token: token } = instance;
  
  const response = await callWhatsAppProvider(
    id,
    token,
    "/status",
    "GET",
    null,
    getProviderHeaders(),
    instance.id,
    triggerN8n
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`WAHA status error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  let item = Array.isArray(data) ? data[0] : data;
  // Resposta embrulhada pelo n8n ({ body: {...} } ou { data: {...} }), só quando o nível de cima não traz status.
  const hasOwnStatus = item && (item.status !== undefined || item.state !== undefined || item.connected !== undefined || item.instance !== undefined);
  if (!hasOwnStatus && item?.body && typeof item.body === "object" && !Array.isArray(item.body)) item = item.body;
  else if (!hasOwnStatus && item?.data && typeof item.data === "object" && !Array.isArray(item.data)) item = item.data;

  if (!item || (typeof item === "object" && Object.keys(item).length === 0)) {
    throw new Error(`Empty or invalid response from provider for instance ${id}`);
  }

  // Formato com objeto "instance" (resposta legada do n8n)
  if (item?.instance) {
    const flag = parseConnectedFlag(item.instance.connected);
    return {
      connected: flag,
      status: flag === null ? null : (flag ? "connected" : "disconnected"),
      paymentStatus: "ACTIVE",
      due: null,
      returnedId: item.instance.id,
      returnedToken: item.instance.token,
      phone: item.instance.connectedPhone || null,
      state: null,
    };
  }

  // Formato WAHA / n8n genérico (session_id, status, connected, phone, @lid).
  // status null = a resposta não permite concluir nada (estado transitório, desconhecido ou ausente):
  // quem chama mantém o status atual. Antes, tudo que não dizia "conectado" derrubava a instância.
  const statusStr = String(item?.status || item?.state || item?.session?.status || "").toUpperCase();
  let status: InstanceStatus | null = statusFromProviderState(statusStr);
  if (status === null) {
    const flag = parseConnectedFlag(item?.connected);
    if (flag === true) status = "connected";
    // "connected: false" só vale quando a resposta não traz estado nenhum.
    else if (flag === false && !statusStr) status = "disconnected";
  }

  let phone = null;
  if (item?.phone) {
    phone = String(item.phone).replace(/\D/g, "");
  } else if (item?.connectedPhone) {
    phone = String(item.connectedPhone).replace(/\D/g, "");
  } else if (item?.me?.id) {
    phone = item.me.id.split("@")[0].replace(/\D/g, "");
  } else if (item?.me?.phone) {
    phone = String(item.me.phone).replace(/\D/g, "");
  }

  const returnedId = item?.session_id || item?.sessionId || item?.name || item?.session || id;
  const lid = item?.["@lid"] || item?.lid || item?.from_lid || null;

  return {
    connected: status === null ? null : status === "connected",
    status,
    paymentStatus: "ACTIVE",
    due: null,
    returnedId: returnedId,
    returnedToken: token,
    phone: phone,
    lid: lid,
    state: statusStr || null,
  };
}

// Register all webhooks in WAHA (via n8n)
export async function registerProviderWebhooks(instance: any, webhookUrl: string): Promise<void> {
  const { external_instance_id: id, external_instance_token: token } = instance;
  
  const endpoints = [
    "/update-webhook-received",
    "/update-webhook-delivery",
    "/update-webhook-message-status",
  ];
  
  for (const ep of endpoints) {
    try {
      console.log(`[whatsapp-client] Registering webhook ${ep} with URL ${webhookUrl}`);
      const response = await callWhatsAppProvider(
        id,
        token,
        ep,
        "PUT",
        { value: webhookUrl },
        getProviderHeaders(),
        instance.id,
        false // triggerN8n = false
      );
      if (!response.ok) {
        const txt = await response.text();
        console.error(`[whatsapp-client] Failed to register webhook ${ep}:`, txt);
      }
    } catch (err: any) {
      console.error(`[whatsapp-client] Network error registering webhook ${ep}:`, err.message);
    }
  }
}
