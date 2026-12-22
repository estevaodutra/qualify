/**
 * Regras dos fluxos usadas pelos DOIS lados: o motor (execute-message) e o construtor (src/lib/workflows).
 *
 * O que o motor sabe executar fica descrito aqui, e a tela lê daqui o que pode oferecer. Assim uma opção
 * não aparece no construtor sem existir na execução. Sem imports e sem APIs do Deno: precisa rodar no
 * navegador e nos testes.
 */

// deno-lint-ignore-file no-explicit-any
type Dict = Record<string, any>;

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || String(value).trim() === "";

const digits = (value: unknown): string => String(value ?? "").replace(/\D/g, "");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): boolean => UUID_RE.test(String(value ?? "").trim());

// ============= Ações de CRM =============

/** Ações que o motor executa. */
export const ENGINE_ACTIONS: readonly string[] = [
  "create_lead", "delete_lead", "create_tag", "add_lead_tags", "remove_lead_tags",
  "add_lead_comment", "transfer_lead_assignee", "remove_lead_assignee",
  "create_deal", "move_deal_stage", "win_deal", "lose_deal", "restore_deal",
  "transfer_deal_assignee", "remove_deal_assignee", "duplicate_deal", "delete_deal",
];

const ACTION_ALIASES: Record<string, string> = {
  lead_create: "create_lead",
  tag_add: "add_lead_tags",
  tag_remove: "remove_lead_tags",
  deal_create: "create_deal",
  deal_move: "move_deal_stage",
  move_deal: "move_deal_stage",
};

export function canonicalAction(actionType: string): string {
  return ACTION_ALIASES[actionType] || actionType;
}

export function isEngineAction(actionType: string): boolean {
  return ENGINE_ACTIONS.includes(canonicalAction(actionType));
}

// ============= Destinos do Mapeamento de Campos =============

export type MappingDestination =
  | { kind: "lead"; column: string }
  | { kind: "lead_custom"; key: string }
  | { kind: "lead_tags" }
  | { kind: "deal"; column: string }
  | { kind: "conversation_phone" }
  | { kind: "variable"; key: string };

const LEAD_COLUMNS: Record<string, string> = {
  name: "name",
  first_name: "first_name",
  last_name: "last_name",
  phone: "phone",
  email: "email",
  document: "document",
  cpf: "document",
  company: "company_name",
  company_name: "company_name",
  website: "website",
  source: "source_name", // a coluna "source" não existe em leads
  source_name: "source_name",
  owner_id: "owner_id",
};

const DEAL_COLUMNS: Record<string, string> = {
  title: "title",
  description: "description",
  value: "value",
  pipeline_id: "pipeline_id",
  stage_id: "stage_id",
  status: "status",
  owner_id: "owner_id",
  expected_close_date: "expected_close_date",
  probability: "probability",
};

/** Onde um destino do Mapeamento de Campos é gravado. `null` = o motor não sabe gravar. */
export function resolveMappingDestination(
  targetField: string | null | undefined,
  targetType?: string | null,
): MappingDestination | null {
  let type = String(targetType || "").trim();
  let field = String(targetField || "").trim();
  if (!field) return null;

  if (!type) {
    const dot = field.indexOf(".");
    if (dot > 0) {
      type = field.slice(0, dot);
      field = field.slice(dot + 1);
    } else {
      type = "lead";
    }
  } else if (field.startsWith(`${type}.`)) {
    field = field.slice(type.length + 1);
  }
  if (!field) return null;

  switch (type) {
    case "lead": {
      if (field === "id") return null;
      if (field === "tags") return { kind: "lead_tags" };
      if (field.startsWith("custom_fields.")) return { kind: "lead_custom", key: field.slice("custom_fields.".length) };
      if (field.startsWith("custom.")) return { kind: "lead_custom", key: field.slice("custom.".length).replace(/^lead\./, "") };
      if (LEAD_COLUMNS[field]) return { kind: "lead", column: LEAD_COLUMNS[field] };
      return { kind: "lead_custom", key: field };
    }
    case "custom":
      // Negócio e empresa não têm campos adicionais próprios no banco: ficam no lead, pela chave do campo.
      return { kind: "lead_custom", key: field.replace(/^(lead|deal|company)\./, "") };
    case "deal":
      return DEAL_COLUMNS[field] ? { kind: "deal", column: DEAL_COLUMNS[field] } : null;
    case "company":
      if (field === "name") return { kind: "lead", column: "company_name" };
      if (field === "website") return { kind: "lead", column: "website" };
      return null;
    case "conversation":
      return field === "phone" ? { kind: "conversation_phone" } : null;
    case "variable":
      return { kind: "variable", key: field };
    default:
      return null;
  }
}

/** Número digitado no padrão brasileiro ou americano. `null` se não for número. */
export function parseFlexibleNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let text = String(value ?? "").replace(/[^\d,.-]/g, "");
  if (!/\d/.test(text)) return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma > dot) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (comma >= 0) {
    text = text.replace(/,/g, "");
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, ""); // 1.500 = mil e quinhentos
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Data em AAAA-MM-DD, aceitando DD/MM/AAAA. `null` se inválida. */
export function parseFlexibleDate(value: unknown): string | null {
  const text = String(value ?? "").trim();
  const br = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const [y, m, d] = br ? [br[3], br[2], br[1]] : iso ? [iso[1], iso[2], iso[3]] : ["", "", ""];
  if (!y) return null;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

const DEAL_STATUS: Record<string, string> = {
  open: "open", aberto: "open", aberta: "open", ativo: "open",
  won: "won", ganho: "won", ganha: "won",
  lost: "lost", perdido: "lost", perdida: "lost",
};

/** Converte o texto mapeado para o valor da coluna. Erro em vez de deixar o banco recusar tudo em silêncio. */
export function coerceColumnValue(
  column: string,
  raw: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (["owner_id", "pipeline_id", "stage_id"].includes(column)) {
    if (!text) return { ok: true, value: null };
    return isUuid(text) ? { ok: true, value: text } : { ok: false, error: `"${text}" não é um ID válido` };
  }
  if (column === "value") {
    if (!text) return { ok: true, value: 0 };
    const value = parseFlexibleNumber(text);
    return value === null ? { ok: false, error: `"${text}" não é um número` } : { ok: true, value };
  }
  if (column === "probability") {
    if (!text) return { ok: true, value: 0 };
    const value = parseFlexibleNumber(text);
    return value === null
      ? { ok: false, error: `"${text}" não é um número` }
      : { ok: true, value: Math.min(100, Math.max(0, Math.round(value))) };
  }
  if (column === "expected_close_date") {
    if (!text) return { ok: true, value: null };
    const value = parseFlexibleDate(text);
    return value === null ? { ok: false, error: `"${text}" não é uma data` } : { ok: true, value };
  }
  if (column === "status") {
    const value = DEAL_STATUS[text.toLowerCase()];
    return value ? { ok: true, value } : { ok: false, error: `"${text}" não é um status (use open, won ou lost)` };
  }
  return { ok: true, value: raw };
}

// ============= Variáveis =============

const VARIABLE_ALIASES: Record<string, string> = {
  nome: "name",
  respondentname: "name",
  primeiro_nome: "first_name",
  sobrenome: "last_name",
  telefone: "phone",
  celular: "phone",
  "e-mail": "email",
  documento: "document",
  cpf: "document",
  cnpj: "document",
  empresa: "company_name",
  company: "company_name",
  cep: "address.zipcode",
  endereco: "address.street",
  "endereço": "address.street",
  cidade: "address.city",
  estado: "address.state",
  bairro: "address.neighborhood",
  user_response: "userresponse",
  resposta: "userresponse",
  opcao: "option",
  "opção": "option",
  responsible: "operator_name",
};

/** Variáveis que o motor preenche. As que não tiverem valor saem em branco, nunca como "{texto}". */
export const KNOWN_VARIABLES: readonly string[] = [
  "name", "first_name", "last_name", "phone", "email", "document", "company_name",
  "address.zipcode", "address.street", "address.city", "address.state", "address.neighborhood",
  "userresponse", "option", "operator_name",
  "group_name", "group_id", "group_description",
  "deal_id", "deal_title", "deal_value", "deal_stage", "deal_notes",
  "current_date", "current_time", "weekday", "workflow_name",
];

/** Já foram oferecidas na tela, mas o sistema não tem de onde tirar o valor. */
export const UNSUPPORTED_VARIABLES: readonly string[] = [
  "product_name", "product_price", "product_sku", "conversation_id", "last_message",
  "campo_customizado", "deal_source", "company_phone",
];

/** Nome único de uma variável: {{ lead.name }}, {nome} e {{name}} são a mesma coisa. */
export function canonicalVariable(rawKey: string): string {
  let key = String(rawKey || "").trim().toLowerCase();
  key = key.replace(/^(lead|contact)\./, "").replace(/^custom_fields\./, "").replace(/^custom\.(lead|deal|company)\./, "");
  const deal = key.match(/^deal\.(id|title|value|stage|notes)$/);
  if (deal) return `deal_${deal[1]}`;
  if (key === "workflow.name") return "workflow_name";
  return VARIABLE_ALIASES[key] || key;
}

const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}|\{([^{}\s"':,][^{}"':,\n]*?)\}/g;

export function extractVariables(text: unknown): string[] {
  const found: string[] = [];
  for (const match of String(text ?? "").matchAll(TOKEN_RE)) found.push((match[1] ?? match[2]).trim());
  return found;
}

/** Troca as variáveis para as quais `lookup` devolve texto; as outras ficam como estão. */
export function replaceTokens(text: string, lookup: (key: string) => string | undefined): string {
  return String(text ?? "").replace(TOKEN_RE, (token, double, single) => {
    const value = lookup(String(double ?? single).trim());
    return value === undefined ? token : value;
  });
}

export interface VariableSources {
  lead?: Dict | null;
  deal?: Dict | null;
  stageName?: string | null;
  ownerName?: string | null;
  companyName?: string | null;
  workflowName?: string | null;
  group?: { jid?: string | null; name?: string | null; description?: string | null } | null;
  now?: Date;
}

/** Valores do cadastro (lead, negócio aberto, grupo, data) para as variáveis. Chaves em minúsculas. */
export function buildWorkflowVariables(sources: VariableSources): Record<string, string> {
  const vars: Record<string, string> = {};
  const put = (key: string, value: unknown) => {
    if (isBlank(value)) return;
    vars[key.toLowerCase()] = typeof value === "object" ? JSON.stringify(value) : String(value);
  };

  const { lead, deal, group } = sources;
  if (lead) {
    // Campos adicionais primeiro: em caso de nome igual, vale a coluna do cadastro.
    for (const [key, value] of Object.entries((lead.custom_fields as Dict) || {})) put(key, value);
    const name = String(lead.name || "").trim();
    put("name", name);
    put("first_name", lead.first_name || name.split(/\s+/)[0]);
    put("last_name", lead.last_name || name.split(/\s+/).slice(1).join(" "));
    put("phone", lead.phone);
    put("email", lead.email);
    put("document", lead.document);
    put("company_name", lead.company_name);
    put("website", lead.website);
  }
  if (!vars.company_name) put("company_name", sources.companyName);
  put("operator_name", sources.ownerName);
  put("workflow_name", sources.workflowName);

  if (deal) {
    put("deal_id", deal.id);
    put("deal_title", deal.title);
    if (!isBlank(deal.value)) {
      put("deal_value", Number(deal.value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\u00a0/g, " "));
    }
    put("deal_stage", sources.stageName);
    put("deal_notes", deal.description);
  }
  if (group) {
    put("group_id", group.jid);
    put("group_name", group.name);
    put("group_description", group.description);
  }

  const now = sources.now || new Date();
  const tz = { timeZone: "America/Sao_Paulo" };
  put("current_date", now.toLocaleDateString("pt-BR", tz));
  put("current_time", now.toLocaleTimeString("pt-BR", { ...tz, hour: "2-digit", minute: "2-digit" }));
  put("weekday", now.toLocaleDateString("pt-BR", { ...tz, weekday: "long" }));
  return vars;
}

/** O que veio na execução (gatilho, resposta, mapeamento) vale mais que o cadastro. */
export function lookupVariable(rawKey: string, context: Dict | null | undefined, vars: Record<string, string>): string | undefined {
  const lower = rawKey.trim().toLowerCase();
  const canonical = canonicalVariable(rawKey);
  const ctx = context || {};
  const custom = (ctx.customFields as Dict) || {};

  const fromContext: unknown[] = [];
  if (canonical === "name") fromContext.push(ctx.respondentName);
  else if (canonical === "first_name") fromContext.push(String(ctx.respondentName || "").trim().split(/\s+/)[0]);
  else if (canonical === "phone") fromContext.push(ctx.respondentPhone);
  else if (canonical === "userresponse") fromContext.push(ctx.userResponse);
  else if (canonical === "option") fromContext.push(ctx.pollOptionText, ctx.selectedOptionLabel);
  else if (["email", "document", "company_name"].includes(canonical)) fromContext.push(ctx[canonical]);

  for (const [key, value] of Object.entries(custom)) {
    const k = key.toLowerCase();
    if (k === lower || k === canonical || canonicalVariable(k) === canonical) fromContext.push(value);
  }
  for (const value of [...fromContext, vars[lower], vars[canonical]]) {
    if (!isBlank(value)) return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  return undefined;
}

/** Apaga as variáveis conhecidas que ficaram sem valor, para o cliente não receber "{deal_title}". */
export function blankUnresolvedVariables(text: string): string {
  return replaceTokens(text, (key) => {
    const canonical = canonicalVariable(key);
    return KNOWN_VARIABLES.includes(canonical) || UNSUPPORTED_VARIABLES.includes(canonical) ? "" : undefined;
  });
}

// ============= Destino da Mensagem =============

export type ParsedDestination =
  | { ok: true; jid: string; isGroup: boolean }
  | { ok: false; reason: string };

const NULLISH_TEXT = /^(null|undefined|none|nan|\[object object\])$/i;

/**
 * Lê o destino de um bloco já com as variáveis trocadas. Aceita o ID do grupo com ou sem "@g.us" (e o
 * formato "-group") e o telefone com DDI e DDD. O que não dá para usar volta com o motivo.
 */
export function parseMessageDestination(value: unknown): ParsedDestination {
  const text = String(value ?? "").trim();
  if (!text || NULLISH_TEXT.test(text)) return { ok: false, reason: "o destino chegou vazio" };
  if (/chat\.whatsapp\.com|^https?:/i.test(text)) {
    return { ok: false, reason: `"${text}" é um link; use o ID do grupo (ex.: 120363012345678901)` };
  }
  const invalid: ParsedDestination = {
    ok: false,
    reason: `"${text}" não é um ID de grupo nem um telefone; use só os números (ex.: 120363012345678901 ou 5511999998888)`,
  };

  const [user, server, extra] = text.replace(/-group$/i, "@g.us").split("@");
  if (extra !== undefined || !/^\+?[\d\s().-]+$/.test(user)) return invalid;
  const host = server?.trim().toLowerCase();
  const number = digits(user);

  // Grupos antigos têm hífen no próprio ID (telefone-data de criação) e precisam dele.
  const oldGroup = user.trim().match(/^(\d{10,15})-(\d{9,11})$/);
  if (oldGroup && (!host || host === "g.us")) return { ok: true, jid: `${oldGroup[1]}-${oldGroup[2]}@g.us`, isGroup: true };

  if (host === "g.us") return number.length >= 15 ? { ok: true, jid: `${number}@g.us`, isGroup: true } : invalid;
  if (host && host !== "s.whatsapp.net" && host !== "c.us") return invalid;
  if (!host && (number.startsWith("1203") || number.length > 15)) {
    return number.length >= 15 ? { ok: true, jid: `${number}@g.us`, isGroup: true } : { ok: false, reason: `o ID de grupo "${text}" está incompleto` };
  }
  if (number.length < 10) return { ok: false, reason: `o telefone "${text}" está incompleto (use DDI e DDD)` };
  if (number.length > 15) return invalid;
  return { ok: true, jid: `${number}@s.whatsapp.net`, isGroup: false };
}

/** Destino preenchido num bloco (o campo já teve dois nomes). */
export function nodeCustomDestination(config: Dict | null | undefined): string {
  const raw = config?.customDestination || config?.targetDestination;
  return typeof raw === "string" ? raw.trim() : "";
}

/** {{group_id}} e parecidos sozinhos querem dizer "o grupo deste fluxo": sem valor, valem os grupos padrão. */
export function isDefaultGroupVariable(raw: string): boolean {
  return /^\{\{?\s*(group_id|group_jid|groupjid|chat_id)\s*\}?\}$/i.test(raw);
}

// ============= Itens do bloco Mensagem =============

const MEDIA_TYPES = ["image", "video", "audio", "document", "sticker", "dynamic_url", "ptv"];

const MEDIA_EXTENSIONS: Record<string, string[]> = {
  image: ["jpg", "jpeg", "png", "webp", "gif"],
  video: ["mp4", "mov", "3gp", "webm"],
  audio: ["mp3", "ogg", "oga", "opus", "m4a", "wav", "aac"],
};

/** Tipo de mídia pelo final do endereço; sem extensão conhecida, vai como arquivo. */
export function mediaTypeFromUrl(url: string): "image" | "video" | "audio" | "document" {
  const path = String(url || "").split(/[?#]/)[0].toLowerCase();
  const ext = path.slice(path.lastIndexOf(".") + 1);
  for (const [type, extensions] of Object.entries(MEDIA_EXTENSIONS)) {
    if (extensions.includes(ext)) return type as "image" | "video" | "audio";
  }
  return "document";
}

const listRows = (config: Dict): Dict[] =>
  (Array.isArray(config.sections) ? config.sections : []).flatMap((s: Dict) => (Array.isArray(s?.rows) ? s.rows : []));

const pollLabels = (config: Dict): string[] =>
  (Array.isArray(config.options) ? config.options : []).map((o: any) => String(typeof o === "string" ? o : o?.label ?? "").trim());

function formatEventDate(value: unknown): string {
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/);
  if (!match) return String(value ?? "");
  return `${match[3]}/${match[2]}/${match[1]}${match[4] ? ` às ${match[4]}` : ""}`;
}

/**
 * Traduz o item como a TELA grava para os campos que o ENVIO lê. Sem isso, contato saía sem nome, local
 * sem título, e "URL dinâmica", "Evento" e "Lista" chegavam ao cliente como texto vazio.
 */
export function normalizeContentForSend(type: string, config: Dict): { type: string; config: Dict } {
  switch (type) {
    case "contact":
      return { type, config: { ...config, contactName: config.contactName || config.fullName || config.name || "", contactPhone: digits(config.contactPhone || config.phone) } };
    case "location":
      return {
        type,
        config: {
          ...config,
          title: config.title || config.name || "",
          latitude: Number(String(config.latitude).replace(",", ".")),
          longitude: Number(String(config.longitude).replace(",", ".")),
        },
      };
    case "dynamic_url": {
      const media = mediaTypeFromUrl(config.url);
      const filename = config.filename || decodeURIComponentSafe(String(config.url || "").split(/[?#]/)[0].split("/").pop() || "arquivo");
      return { type: media, config: media === "document" ? { ...config, filename, extension: fileExtension(filename) } : { ...config } };
    }
    case "document":
      return { type, config: { ...config, extension: config.extension || fileExtension(config.filename) || fileExtension(config.url) || "pdf" } };
    case "event": {
      const lines = [
        `📅 *${config.name || "Evento"}*`,
        config.description,
        config.startDate ? `🕒 ${formatEventDate(config.startDate)}${config.endDate ? ` até ${formatEventDate(config.endDate)}` : ""}` : "",
        config.location ? `📍 ${config.location}` : "",
      ].filter((line) => !isBlank(line));
      return { type: "message", config: { ...pickSendFlags(config), content: lines.join("\n") } };
    }
    case "list": {
      // O envio não tem lista nativa (chegava só o texto, sem as opções): vai como menu numerado.
      const lines: string[] = [];
      if (!isBlank(config.title)) lines.push(`*${String(config.title).trim()}*`);
      const body = config.body || config.text || config.content;
      if (!isBlank(body)) lines.push(String(body).trim());
      let n = 0;
      for (const section of Array.isArray(config.sections) ? config.sections : []) {
        const rows = (section?.rows || []).filter((row: Dict) => !isBlank(row?.title));
        if (rows.length === 0) continue;
        lines.push("");
        if (!isBlank(section.title)) lines.push(`*${String(section.title).trim()}*`);
        for (const row of rows) lines.push(`${++n}. ${String(row.title).trim()}${isBlank(row.description) ? "" : ` - ${String(row.description).trim()}`}`);
      }
      return { type: "message", config: { ...pickSendFlags(config), content: lines.join("\n").trim() } };
    }
    default:
      return { type, config };
  }
}

function pickSendFlags(config: Dict): Dict {
  const flags: Dict = {};
  for (const key of ["sendPrivate", "send_private", "mentionMember", "mention_all", "mentionAll", "mentions"]) {
    if (config[key] !== undefined) flags[key] = config[key];
  }
  return flags;
}

function fileExtension(value: unknown): string {
  const match = String(value ?? "").split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
  return match ? match[1].toLowerCase() : "";
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** O que impede o envio de um item do bloco Mensagem. `null` = pode enviar. */
export function contentProblem(type: string, config: Dict): string | null {
  if (type === "message" || type === "text") {
    return isBlank(config.content ?? config.text ?? config.message) ? "a mensagem está sem texto" : null;
  }
  if (MEDIA_TYPES.includes(type)) {
    return isBlank(config.url || config.mediaUrl) ? "falta o arquivo ou o link da mídia" : null;
  }
  switch (type) {
    case "poll": {
      if (isBlank(config.question || config.title)) return "a enquete está sem pergunta";
      const labels = pollLabels(config);
      if (labels.length < 2) return "a enquete precisa de pelo menos 2 opções";
      if (labels.some((label) => !label)) return "a enquete tem opção sem texto";
      if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return "a enquete tem opções repetidas";
      return null;
    }
    case "buttons": {
      const buttons: Dict[] = Array.isArray(config.buttons) ? config.buttons : [];
      if (isBlank(config.text || config.content)) return "os botões estão sem texto da mensagem";
      if (buttons.length === 0) return "não há nenhum botão";
      if (buttons.some((b) => isBlank(b?.label || b?.text))) return "há botão sem texto";
      if (buttons.some((b) => b?.type === "URL" && isBlank(b.url))) return "há botão de link sem endereço";
      if (buttons.some((b) => b?.type === "CALL" && isBlank(b.phone))) return "há botão de ligação sem telefone";
      return null;
    }
    case "list":
      return listRows(config).some((row) => !isBlank(row?.title)) ? null : "a lista está sem opções";
    case "location": {
      const lat = String(config.latitude ?? "").replace(",", ".");
      const lng = String(config.longitude ?? "").replace(",", ".");
      if (isBlank(lat) || isBlank(lng)) return "faltam latitude e longitude";
      if (hasVariable(lat) || hasVariable(lng)) return null;
      return Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180 ? null : "latitude ou longitude inválida";
    }
    case "contact":
      if (isBlank(config.contactName || config.fullName || config.name)) return "o contato está sem nome";
      if (hasVariable(config.contactPhone || config.phone)) return null;
      return digits(config.contactPhone || config.phone).length >= 10 ? null : "o telefone do contato está vazio ou incompleto (use DDI e DDD)";
    case "event":
      if (isBlank(config.name)) return "o evento está sem nome";
      return isBlank(config.startDate) ? "o evento está sem data de início" : null;
    default:
      return null;
  }
}

export function hasVariable(value: unknown): boolean {
  return extractVariables(value).length > 0;
}

/** Tipos de item que o motor sabe enviar dentro do bloco Mensagem. */
export const ENGINE_CONTENT_TYPES: readonly string[] = [
  "message", "image", "video", "audio", "document", "sticker", "dynamic_url",
  "user_input", "delay", "poll", "buttons", "list", "location", "contact", "event",
];

/** Blocos que o motor executa (instagram_message roda no webhook da Meta). */
export const ENGINE_NODE_TYPES: readonly string[] = [
  "trigger", "content", "action", "delay", "condition", "randomizer", "trigger_workflow", "bulk_dispatch",
  "notification", "webhook_response", "create_group", "group_management", "status", "phone_call", "ura",
  "field_op", "instagram_message", "channel_select", "webhook_forward",
  "group_create", "group_rename", "group_photo", "group_description", "group_add_participant",
  "group_remove_participant", "group_promote_admin", "group_remove_admin", "group_settings",
];

// ============= Saídas dos blocos =============

export interface RuleConnection {
  source_node_id: string;
  target_node_id: string;
  condition_path?: string | null;
}

/** Próximo passo normal. Nunca usa a saída de erro ou de tempo esgotado como "próximo passo". */
export function nextConnection<T extends RuleConnection>(connections: T[], nodeId: string): T | undefined {
  return connections.find((c) => c.source_node_id === nodeId && c.condition_path !== "timeout" && c.condition_path !== "error");
}

export function outputConnection<T extends RuleConnection>(connections: T[], nodeId: string, path: string): T | undefined {
  return connections.find((c) => c.source_node_id === nodeId && c.condition_path === path);
}

/** Id da saída de uma regra da Condição (o mesmo que o construtor desenha). */
export function conditionRuleOutput(rule: { id?: string } | null | undefined, index: number): string {
  return rule?.id || (index === 0 ? "yes" : `rule_${index}`);
}

/**
 * Saída da Condição. A regra que bateu vale primeiro: antes a saída "yes" da primeira regra podia ser
 * usada quando quem bateu foi a segunda.
 */
export function conditionConnection<T extends RuleConnection>(
  connections: T[],
  nodeId: string,
  outcome: { matched: boolean; branch: string; ruleCount: number },
): T | undefined {
  const own = connections.filter((c) => c.source_node_id === nodeId);
  const exact = own.find((c) => c.condition_path === outcome.branch);
  if (exact) return exact;
  if (outcome.matched) {
    if (outcome.ruleCount > 1) return undefined;
    return own.find((c) => ["yes", "true", "found", "matched"].includes(String(c.condition_path)));
  }
  return own.find((c) => ["fallback", "no", "false", "not_found", "not_matched"].includes(String(c.condition_path)))
    || own.find((c) => c.condition_path === null || c.condition_path === undefined);
}

/** Troca variáveis em todos os textos do item, menos nos ids (que ligam a opção à sua saída). */
export function replaceDeep(value: unknown, replace: (text: string) => string, key = ""): unknown {
  if (typeof value === "string") return key === "id" || key === "targetField" ? value : replace(value);
  if (Array.isArray(value)) return value.map((item) => replaceDeep(item, replace));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Dict).map(([k, v]) => [k, replaceDeep(v, replace, k)]));
  }
  return value;
}

/** Algum texto da configuração usa variável? */
export function usesVariables(value: unknown): boolean {
  if (typeof value === "string") return hasVariable(value);
  if (value && typeof value === "object") return Object.values(value as Dict).some(usesVariables);
  return false;
}
