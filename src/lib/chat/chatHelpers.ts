// Regras do chat sem React, para as telas usarem a mesma lógica e os testes cobrirem direto.
import type { AdvancedChatFilters } from "@/types/chatFilterTypes";

interface ConversationLike {
  contact_phone?: string | null;
  lead?: { phone?: string | null; custom_fields?: Record<string, any> | null } | null;
}

export function isGroupConversation(conv: ConversationLike | null | undefined): boolean {
  const phone = conv?.lead?.phone || conv?.contact_phone || "";
  return (
    phone.length > 15 ||
    phone.includes("@g.us") ||
    phone.includes("-group") ||
    conv?.lead?.custom_fields?.is_group === true
  );
}

/** Telefone para leitura: 5521964025561 → +55 (21) 96402-5561. O que não for telefone volta igual. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  if (phone.includes("@")) return phone;
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    const rest = digits.slice(4);
    const cut = rest.length - 4;
    return `+55 (${digits.slice(2, 4)}) ${rest.slice(0, cut)}-${rest.slice(cut)}`;
  }
  return phone;
}

/** Nome salvo só com números (contato sem nome) também vira telefone legível. */
export function formatContactName(name: string): string {
  return /^\+?\d{12,13}$/.test(name.trim()) ? formatPhone(name) : name;
}

/** Número digitado pelo atendente → formato do WhatsApp. Sem DDI, assume Brasil. Inválido → null. */
export function normalizePhoneInput(input: string): string | null {
  const hasPlus = input.trim().startsWith("+");
  const digits = input.replace(/\D/g, "").replace(/^0+/, "");
  if (hasPlus) return digits.length >= 8 && digits.length <= 15 ? digits : null;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  if (digits.length >= 12 && digits.length <= 15) return digits;
  return null;
}

/** Formas em que o mesmo celular brasileiro pode estar salvo (com e sem DDI, com e sem o 9). */
export function phoneVariants(phone: string): string[] {
  const variants = new Set([phone]);
  if (/^55\d{10,11}$/.test(phone)) {
    const ddd = phone.slice(2, 4);
    const local = phone.slice(4);
    const locals = [local];
    if (local.length === 9 && local.startsWith("9")) locals.push(local.slice(1));
    if (local.length === 8 && /^[6-9]/.test(local)) locals.push(`9${local}`);
    locals.forEach((l) => {
      variants.add(`55${ddd}${l}`);
      variants.add(`${ddd}${l}`);
    });
  }
  return [...variants];
}

/** Texto da busca pronto para o filtro: telefone vira só dígitos e saem os caracteres que quebram a consulta. */
export function normalizeSearchTerm(input: string): string {
  const trimmed = input.trim();
  if (/^[\d\s()+\-.]+$/.test(trimmed) && /\d/.test(trimmed)) return trimmed.replace(/\D/g, "");
  return trimmed.replace(/[,()"\\%*]/g, " ").replace(/\s+/g, " ").trim();
}

const MEDIA_LABELS: Array<[RegExp, string]> = [
  [/^(audio|áudio|voice|ptt)/i, "🎤 Áudio"],
  [/^(image|imagem|foto)/i, "📷 Foto"],
  [/^(ptv|video.?note)/i, "🎥 Vídeo recado"],
  [/^(video|vídeo)/i, "🎥 Vídeo"],
  [/^(sticker|figurinha)/i, "🏷️ Figurinha"],
  [/^(document|documento|application|text\/)/i, "📄 Documento"],
  [/^(location|localiza)/i, "📍 Localização"],
  [/^(contact|contato|vcard)/i, "👤 Contato"],
  [/^(m[ií]dia|media)/i, "📎 Mídia"],
];

function fileLabel(ext: string): string {
  if (/^(jpe?g|png|webp|gif)$/i.test(ext)) return "📷 Foto";
  if (/^(mp4|mov|webm|mkv|avi)$/i.test(ext)) return "🎥 Vídeo";
  if (/^(ogg|oga|mp3|m4a|wav|opus)$/i.test(ext)) return "🎤 Áudio";
  return "📄 Documento";
}

/** Prévia da última mensagem em linguagem de gente: "[audio/ogg; codecs=opus]" → "🎤 Áudio". */
export function formatPreview(raw: string | null | undefined): string {
  const text = (raw || "").trim();
  if (!text) return "Nenhuma mensagem ainda";

  const failed = text.match(/^⚠️\s*\[Falha\]\s*([\s\S]*)$/);
  if (failed) return `⚠️ Não enviada: ${formatPreview(failed[1])}`;
  const note = text.match(/^\[Nota Interna\]\s*([\s\S]*)$/i);
  if (note) return `📝 Nota: ${note[1] ? formatPreview(note[1]) : "📎 Mídia"}`;

  const tag = text.match(/^\[([^\]]+)\]$/);
  if (tag) {
    const found = MEDIA_LABELS.find(([pattern]) => pattern.test(tag[1].trim()));
    if (found) return found[1];
  }

  // Nome de arquivo gerado pelo WhatsApp (42EB5F32426102AD..._x.jpg) não diz nada para quem lê.
  if (/^[0-9A-F]{16,}\S*$/i.test(text) && /[A-F]/i.test(text)) {
    const ext = text.match(/\.([a-z0-9]{2,5})$/i);
    return ext ? fileLabel(ext[1]) : "📎 Arquivo";
  }
  return text;
}

const SLASH_PATTERN = /(^|\s)\/([^\s/]*)$/;

/**
 * O que foi digitado depois da "/" que abre o menu, ou null.
 * Só vale no começo do texto ou depois de um espaço: "e/ou", "1/2" e links não abrem o menu.
 */
export function getSlashQuery(text: string): string | null {
  const match = text.match(SLASH_PATTERN);
  return match ? match[2].toLowerCase() : null;
}

/** Troca o comando "/..." do fim do texto pelo conteúdo (função no replace: "R$10" não pode virar referência). */
export function replaceSlashCommand(text: string, insert: string): string {
  return text.replace(SLASH_PATTERN, (_match, before: string) => before + insert);
}

/** Variáveis {{...}} que ficaram sem valor: o cliente receberia o código no lugar do dado. */
export function findUnresolvedVariables(text: string): string[] {
  return [...new Set(text.match(/\{\{\s*[\w.-]+\s*\}\}/g) || [])];
}

function dayDiff(date: Date, now: Date): number {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((day(now) - day(date)) / 86400000);
}

/** Separador de dia dentro da conversa. */
export function formatDayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Ontem";
  return date.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
}

/** Horário na lista de conversas. */
export function formatListTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  const diff = dayDiff(date, now);
  if (diff === 0) return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (diff === 1) return "Ontem";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/** Há quanto tempo o cliente espera resposta. */
export function formatWait(since: string | null | undefined, now = new Date()): string | null {
  if (!since) return null;
  const mins = Math.floor((now.getTime() - new Date(since).getTime()) / 60000);
  if (isNaN(mins)) return null;
  if (mins < 1) return "agora";
  if (mins < 60) return `${mins}min`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h`;
  return `${Math.floor(mins / 1440)}d`;
}

/** Resolvidas saem da caixa de entrada, menos quando a pessoa está procurando por elas. */
export function hidesResolved(filters: Partial<AdvancedChatFilters> & { status?: string } | undefined): boolean {
  if (!filters) return true;
  return (
    !filters.search?.trim() &&
    !filters.statuses?.length &&
    (!filters.status || filters.status === "all") &&
    (filters.archiveMode || "active_only") === "active_only" &&
    !filters.favoritesOnly
  );
}

export type InboxPill = "all" | "unread" | "waiting" | "favorites" | "groups" | "resolved";

export function getActivePill(filters: Partial<AdvancedChatFilters>): InboxPill {
  if (filters.favoritesOnly) return "favorites";
  if (filters.waitingOnly) return "waiting";
  if (filters.unreadMode === "unread_only") return "unread";
  if (filters.conversationType === "group") return "groups";
  if (filters.statuses?.length === 1 && filters.statuses[0] === "resolved") return "resolved";
  return "all";
}

/** Troca o botão rápido sem mexer nos filtros do painel (conexão, atendente, tags...). */
export function applyPill(filters: AdvancedChatFilters, pill: InboxPill): AdvancedChatFilters {
  const wasResolved = getActivePill(filters) === "resolved";
  return {
    ...filters,
    conversationType: pill === "groups" ? "group" : "all",
    unreadMode: pill === "unread" ? "unread_only" : "all",
    waitingOnly: pill === "waiting",
    favoritesOnly: pill === "favorites",
    groupFolderId: pill === "groups" ? filters.groupFolderId : null,
    archiveMode: pill === "resolved" ? "active_only" : filters.archiveMode,
    statuses: pill === "resolved" ? ["resolved"] : wasResolved ? [] : filters.statuses,
  };
}
