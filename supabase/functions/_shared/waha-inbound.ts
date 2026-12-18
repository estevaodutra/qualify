// Tradução dos eventos do WAHA (webhook direto, sem n8n) para o formato que o webhook-inbound já
// processa. Faz o papel que os fluxos de recebimento do n8n faziam.
//
// Cada evento do WAHA vira zero ou mais "entregas" para o webhook-inbound:
//   - mensagens            -> /webhook-inbound/messages/<tipo>   (raw_event no contrato de message-schemas.ts)
//   - status de entrega    -> /webhook-inbound/messages/<sent|delivered|read|failed>
//   - reação/edição/apagar -> /webhook-inbound/messages/<reaction|edited|revoked>
//   - voto em enquete      -> /webhook-inbound/polls/vote
//   - grupos               -> /webhook-inbound com action group_join / group_leave / group_participants / group_update
//   - conexão              -> /webhook-inbound com action connection.update
//
// Formato do evento do WAHA: { event, session, payload, me, timestamp, ... }. Engine NOWEB: os dados
// crus da mensagem ficam em payload._data (key.remoteJid, key.remoteJidAlt, key.participant,
// key.participantAlt, pushName, message.<tipo>Message).

export interface InboundDelivery {
  /** Caminho depois de /functions/v1/webhook-inbound (ex.: "/messages/text"). Vazio = raiz. */
  path: string;
  body: {
    instance_id: string;
    provider: "waha";
    action?: string;
    received_at: string;
    raw_event: Record<string, unknown>;
  };
}

export interface WahaEvent {
  event?: string;
  session?: string;
  payload?: any;
  me?: { id?: string; lid?: string; pushName?: string } | null;
  timestamp?: number;
}

// -----------------------------------------------------------------------------
// Auxiliares de JID / telefone
// -----------------------------------------------------------------------------

const isGroupJid = (jid?: string | null) => !!jid && jid.endsWith("@g.us");
const isLidJid = (jid?: string | null) => !!jid && jid.endsWith("@lid");

function digits(value: unknown): string | null {
  const d = String(value ?? "").split("@")[0].replace(/\D/g, "");
  return d || null;
}

/** Telefone e LID de um participante: usa o JID alternativo do NOWEB quando o principal é @lid. */
function resolvePerson(jid?: string | null, altJid?: string | null): { phone: string | null; lid: string | null } {
  if (!jid) return { phone: null, lid: null };
  if (isLidJid(jid)) {
    return { phone: altJid && !isLidJid(altJid) ? digits(altJid) : null, lid: jid };
  }
  return { phone: digits(jid), lid: altJid && isLidJid(altJid) ? altJid : null };
}

/** Id curto da mensagem (o "key.id" do WhatsApp), usado para casar status/reações com a mensagem salva. */
export function shortMessageId(id: unknown, data?: any): string | null {
  const fromKey = data?.key?.id;
  if (fromKey) return String(fromKey);
  const full = String(id ?? "");
  if (!full) return null;
  // Formatos: true_<chat>_<KEY> ou false_<chat>_<KEY>_<participante>
  const parts = full.split("_");
  if (parts.length >= 3 && (parts[0] === "true" || parts[0] === "false")) return parts[2];
  return full;
}

function timestampOf(p: any, evt: WahaEvent): number {
  const t = Number(p?.timestamp ?? evt.timestamp ?? 0);
  if (!t) return Math.floor(Date.now() / 1000);
  return t > 1e11 ? Math.floor(t / 1000) : t;
}

/** Remetente/conversa de uma mensagem, no formato do contrato (from_phone, from_lid, group_id...). */
function messageParties(p: any) {
  const key = p?._data?.key || {};
  const fromMe = p?.fromMe === true || key.fromMe === true;
  const chatJid: string = String((fromMe ? p?.to : p?.from) || key.remoteJid || p?.from || "");
  const group = isGroupJid(chatJid);

  let person: { phone: string | null; lid: string | null };
  if (group) {
    person = resolvePerson(p?.participant || key.participant, key.participantAlt);
  } else {
    // Conversa privada: o contato é a própria conversa (vale também para mensagens enviadas por nós).
    const alt = chatJid === key.remoteJid ? key.remoteJidAlt : null;
    person = resolvePerson(chatJid, alt);
  }

  return {
    fromMe,
    group_id: group ? chatJid : undefined,
    from_phone: person.phone || undefined,
    from_lid: person.lid || undefined,
    from_name: !fromMe ? (p?._data?.pushName || p?._data?.notifyName || undefined) : undefined,
  };
}

// -----------------------------------------------------------------------------
// Tipo da mensagem
// -----------------------------------------------------------------------------

type MessageKind =
  | "text" | "image" | "audio" | "voice" | "video" | "video-note" | "document"
  | "sticker" | "location" | "contact" | "contacts" | "poll" | null;

/** Mensagens que não viram mensagem comum (tratadas por eventos próprios ou ignoradas). */
const SKIPPED_MESSAGE_KEYS = new Set([
  "protocolMessage", "reactionMessage", "pollUpdateMessage", "senderKeyDistributionMessage",
  "messageContextInfo", "keepInChatMessage", "encReactionMessage",
]);

function messageKind(p: any): MessageKind {
  const msg = p?._data?.message || {};
  const keys = Object.keys(msg).filter((k) => !SKIPPED_MESSAGE_KEYS.has(k));
  const has = (k: string) => keys.includes(k);
  // Mensagens embrulhadas (visualização única, efêmeras, documento com legenda)
  const inner = msg.viewOnceMessage?.message || msg.viewOnceMessageV2?.message || msg.ephemeralMessage?.message || msg.documentWithCaptionMessage?.message;
  if (inner) return messageKind({ ...p, _data: { ...p._data, message: inner } });

  if (has("imageMessage")) return "image";
  if (has("videoMessage") || has("ptvMessage")) return msg.videoMessage?.ptv || has("ptvMessage") ? "video-note" : "video";
  if (has("audioMessage")) return msg.audioMessage?.ptt ? "voice" : "audio";
  if (has("documentMessage")) return "document";
  if (has("stickerMessage")) return "sticker";
  if (has("locationMessage") || has("liveLocationMessage")) return "location";
  if (has("contactsArrayMessage")) return "contacts";
  if (has("contactMessage")) return "contact";
  if (has("pollCreationMessage") || has("pollCreationMessageV2") || has("pollCreationMessageV3")) return "poll";
  if (has("conversation") || has("extendedTextMessage")) return "text";

  // Sem _data (outros engines): decide pelo que o WAHA já normalizou.
  if (p?.location) return "location";
  if (Array.isArray(p?.vCards) && p.vCards.length > 0) return p.vCards.length > 1 ? "contacts" : "contact";
  const mime = String(p?.media?.mimetype || "");
  if (p?.hasMedia || mime) {
    if (mime.startsWith("image/webp")) return "sticker";
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return mime.includes("ogg") ? "voice" : "audio";
    return "document";
  }
  if (typeof p?.body === "string" && p.body.length > 0) return "text";
  return null;
}

const MEDIA_KINDS = new Set(["image", "audio", "voice", "video", "video-note", "document", "sticker"]);
const MEDIA_LABEL: Record<string, string> = {
  image: "Imagem", audio: "Áudio", voice: "Áudio", video: "Vídeo", "video-note": "Vídeo",
  document: "Documento", sticker: "Figurinha",
};

function parseVCard(vcard: string): { name?: string; phone?: string } {
  const name = vcard.match(/^FN:(.*)$/m)?.[1]?.trim();
  const phone = vcard.match(/waid=(\d+)/)?.[1] || digits(vcard.match(/^TEL[^:]*:(.*)$/m)?.[1]) || undefined;
  return { name, phone: phone || undefined };
}

// -----------------------------------------------------------------------------
// Tradutores por evento
// -----------------------------------------------------------------------------

function base(evt: WahaEvent, receivedAt: string) {
  return { instance_id: String(evt.session || ""), provider: "waha" as const, received_at: receivedAt };
}

function translateMessage(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  // Stories (status@broadcast) e canais (@newsletter) não são conversas.
  const chat = String(p.from || p._data?.key?.remoteJid || "");
  if (chat === "status@broadcast" || chat.endsWith("@newsletter") || chat.endsWith("@broadcast")) return [];
  const kind = messageKind(p);
  if (!kind) return [];

  const parties = messageParties(p);
  const common: Record<string, unknown> = {
    id: String(p.id || ""),
    timestamp: timestampOf(p, evt),
    from_me: parties.fromMe,
    from_phone: parties.from_phone,
    from_lid: parties.from_lid,
    from_name: parties.from_name,
    group_id: parties.group_id,
    reply_to_id: p.replyTo?.id || undefined,
  };
  if (!common.id) return [];

  const msg = p._data?.message || {};
  const caption = p.body || msg.imageMessage?.caption || msg.videoMessage?.caption || msg.documentMessage?.caption || undefined;

  let type: string = kind;
  let raw: Record<string, unknown> = { ...common };

  if (MEDIA_KINDS.has(kind)) {
    const mediaUrl = p.media?.url;
    if (mediaUrl) {
      raw = {
        ...common,
        media_url: mediaUrl,
        mimetype: p.media?.mimetype || undefined,
        filename: p.media?.filename || msg.documentMessage?.fileName || undefined,
        caption,
        seconds: msg.audioMessage?.seconds || msg.videoMessage?.seconds || undefined,
      };
    } else {
      // Sem arquivo (o WAHA não baixou a mídia): registra como texto para a conversa não perder a mensagem.
      const reason = p.media?.error ? ` (${String(p.media.error).slice(0, 80)})` : "";
      type = "text";
      raw = {
        ...common,
        body: caption ? `[${MEDIA_LABEL[kind]}] ${caption}` : `[${MEDIA_LABEL[kind]} recebida${reason}]`,
        // Para o waha-webhook reconhecer a cópia de uma mídia enviada pela Qualify.
        media_placeholder: true,
        caption: caption || undefined,
      };
    }
  } else if (kind === "text") {
    raw = { ...common, body: String(p.body ?? msg.conversation ?? msg.extendedTextMessage?.text ?? "") };
  } else if (kind === "location") {
    const loc = p.location || msg.locationMessage || msg.liveLocationMessage || {};
    raw = {
      ...common,
      latitude: Number(loc.latitude ?? loc.degreesLatitude),
      longitude: Number(loc.longitude ?? loc.degreesLongitude),
      name: loc.name || loc.description || undefined,
      address: loc.address || undefined,
    };
  } else if (kind === "contact" || kind === "contacts") {
    const vcards: string[] = Array.isArray(p.vCards) && p.vCards.length > 0
      ? p.vCards
      : [msg.contactMessage?.vcard, ...(msg.contactsArrayMessage?.contacts || []).map((c: any) => c?.vcard)].filter(Boolean);
    const contacts = vcards.map((v) => ({ ...parseVCard(String(v)), vcard: String(v) }));
    raw = kind === "contacts"
      ? { ...common, contacts }
      : { ...common, contact_name: contacts[0]?.name, contact_phone: contacts[0]?.phone, vcard: contacts[0]?.vcard };
  } else if (kind === "poll") {
    const poll = p.poll || msg.pollCreationMessageV3 || msg.pollCreationMessageV2 || msg.pollCreationMessage || {};
    raw = {
      ...common,
      name: poll.name || undefined,
      options: (poll.options || []).map((o: any) => ({ name: typeof o === "string" ? o : (o?.optionName || o?.name || "") })),
      selectable_options_count: poll.selectableOptionsCount ?? poll.multipleAnswers ?? undefined,
    };
  }

  return [{ path: `/messages/${type}`, body: { ...base(evt, receivedAt), raw_event: raw } }];
}

function translateAck(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const ackName = String(p.ackName || "").toUpperCase();
  const ack = Number(p.ack);
  let status: "sent" | "delivered" | "read" | "failed" | null = null;
  if (ackName === "ERROR" || ack === -1) status = "failed";
  else if (ackName === "READ" || ackName === "PLAYED" || ack === 3 || ack === 4) status = "read";
  else if (ackName === "DEVICE" || ack === 2) status = "delivered";
  else if (ackName === "SERVER" || ack === 1) status = "sent";
  if (!status) return [];

  const id = shortMessageId(p.id, p._data);
  if (!id) return [];
  const person = resolvePerson(p.participant || p.to || p.from, null);
  return [{
    path: `/messages/${status}`,
    body: {
      ...base(evt, receivedAt),
      action: `message.${status}`,
      raw_event: { id, message_id: String(p.id || id), status, timestamp: timestampOf(p, evt), from_phone: person.phone || undefined, from_lid: person.lid || undefined },
    },
  }];
}

function translateReaction(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const target = p.reaction?.messageId;
  if (!target) return [];
  const parties = messageParties(p);
  return [{
    path: "/messages/reaction",
    body: {
      ...base(evt, receivedAt),
      raw_event: {
        timestamp: timestampOf(p, evt),
        target_message_id: String(target),
        reaction: String(p.reaction?.text ?? ""),
        message_id: p.id ? String(p.id) : undefined,
        from_me: parties.fromMe,
        from_phone: parties.from_phone,
        from_lid: parties.from_lid,
        from_name: parties.from_name,
        group_id: parties.group_id,
      },
    },
  }];
}

function translateRevoked(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const revokedId = p.revokedMessageId || p.before?.id || p.after?.id;
  if (!revokedId) return [];
  const source = p.after || p.before || {};
  const parties = messageParties(source);
  return [{
    path: "/messages/revoked",
    body: {
      ...base(evt, receivedAt),
      raw_event: {
        timestamp: timestampOf(source, evt),
        revoked_message_id: String(revokedId),
        from_phone: parties.from_phone,
        from_lid: parties.from_lid,
        group_id: parties.group_id,
      },
    },
  }];
}

function translateEdited(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const original = p.editedMessageId || p._data?.message?.protocolMessage?.key?.id;
  if (!original) return [];
  const parties = messageParties(p);
  return [{
    path: "/messages/edited",
    body: {
      ...base(evt, receivedAt),
      raw_event: {
        timestamp: timestampOf(p, evt),
        original_message_id: String(original),
        body: String(p.body ?? ""),
        message_id: p.id ? String(p.id) : undefined,
        from_me: parties.fromMe,
        from_phone: parties.from_phone,
        from_lid: parties.from_lid,
        group_id: parties.group_id,
      },
    },
  }];
}

/** Voto em enquete. option_index é resolvido depois (ver resolvePollOptionIndex em waha-webhook). */
function translatePollVote(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const vote = p.vote || {};
  const pollId = p.poll?.id || vote.pollId;
  if (!pollId) return [];
  const chatJid = String(vote.to || p.poll?.to || "");
  const group = isGroupJid(chatJid) ? chatJid : (isGroupJid(vote.from) ? vote.from : "");
  const voter = resolvePerson(group ? (vote.participant || vote.from) : (vote.from || vote.participant), vote._data?.key?.participantAlt || vote._data?.key?.remoteJidAlt);
  const selected: string[] = Array.isArray(vote.selectedOptions) ? vote.selectedOptions.map((o: any) => typeof o === "string" ? o : (o?.name || "")) : [];

  // Voto sem opção = voto retirado: não há o que registrar.
  return selected.filter(Boolean).map((optionText) => ({
    path: "/polls/vote",
    body: {
      ...base(evt, receivedAt),
      raw_event: {
        message_id: String(pollId),
        group_id: group || undefined,
        from_phone: voter.phone || voter.lid || undefined,
        from_lid: voter.lid || undefined,
        from_name: vote._data?.pushName || undefined,
        selected_option_text: optionText,
        timestamp: timestampOf(vote, evt),
      },
    },
  }));
}

function translateSessionStatus(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const status = evt.payload?.status;
  if (!status) return [];
  return [{
    path: "",
    body: {
      ...base(evt, receivedAt),
      action: "connection.update",
      raw_event: { status: String(status), phone: digits(evt.me?.id) || undefined },
    },
  }];
}

function groupDelivery(evt: WahaEvent, receivedAt: string, action: string, groupId: string, extra: Record<string, unknown> = {}): InboundDelivery {
  return {
    path: "",
    body: {
      ...base(evt, receivedAt),
      action,
      raw_event: { group_id: groupId, chatId: groupId, group_name: extra.group_name, timestamp: timestampOf(evt.payload, evt), ...extra },
    },
  };
}

function translateGroupParticipants(evt: WahaEvent, receivedAt: string): InboundDelivery[] {
  const p = evt.payload || {};
  const groupId = String(p.group?.id || "");
  if (!groupId) return [];
  const type = String(p.type || "").toLowerCase();
  const action = type === "join" || type === "add" ? "group_join"
    : type === "leave" || type === "remove" ? "group_leave"
    : "group_participants";
  const participants: any[] = Array.isArray(p.participants) ? p.participants : [];
  if (participants.length === 0) return [groupDelivery(evt, receivedAt, action, groupId, { type })];

  return participants.map((part) => {
    const jid = typeof part === "string" ? part : String(part?.id || "");
    const alt = typeof part === "object" ? (part?.pn || part?.phoneNumber || part?.jid) : null;
    const person = resolvePerson(jid, alt ? String(alt) : null);
    return groupDelivery(evt, receivedAt, action, groupId, {
      type,
      role: typeof part === "object" ? part?.role : undefined,
      from_phone: person.phone || undefined,
      phone: person.phone || undefined,
      from_lid: person.lid || undefined,
      participant_lid: person.lid || undefined,
    });
  });
}

/** Traduz um evento do WAHA. Eventos sem tradução devolvem lista vazia (só ficam no log). */
export function translateWahaEvent(evt: WahaEvent, receivedAt = new Date().toISOString()): InboundDelivery[] {
  if (!evt?.session) return [];
  switch (evt.event) {
    case "message":
    case "message.any":
      return translateMessage(evt, receivedAt);
    case "message.ack":
      return translateAck(evt, receivedAt);
    case "message.reaction":
      return translateReaction(evt, receivedAt);
    case "message.revoked":
      return translateRevoked(evt, receivedAt);
    case "message.edited":
      return translateEdited(evt, receivedAt);
    case "poll.vote":
      return translatePollVote(evt, receivedAt);
    case "session.status":
      return translateSessionStatus(evt, receivedAt);
    case "group.v2.participants":
      return translateGroupParticipants(evt, receivedAt);
    case "group.v2.join":
      return evt.payload?.group?.id ? [groupDelivery(evt, receivedAt, "group_update", String(evt.payload.group.id), { group_name: evt.payload.group.subject, type: "joined" })] : [];
    case "group.v2.leave":
      return evt.payload?.group?.id ? [groupDelivery(evt, receivedAt, "group_update", String(evt.payload.group.id), { type: "left" })] : [];
    case "group.v2.update":
      return evt.payload?.group?.id ? [groupDelivery(evt, receivedAt, "group_update", String(evt.payload.group.id), { group_name: evt.payload.group.subject, type: "update" })] : [];
    default:
      return [];
  }
}

/** Eventos que a Qualify pede ao WAHA nas sessões que recebem direto. */
export const QUALIFY_WAHA_EVENTS = [
  "message.any",
  "message.ack",
  "message.reaction",
  "message.revoked",
  "message.edited",
  "poll.vote",
  "session.status",
  "group.v2.join",
  "group.v2.leave",
  "group.v2.participants",
  "group.v2.update",
];
