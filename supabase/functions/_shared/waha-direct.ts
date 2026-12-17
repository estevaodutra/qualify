// Chamada direta da Qualify para a API REST do WAHA, sem passar pelo n8n.
//
// Vale só para instâncias com instances.transport = 'direct' (as outras continuam pelo n8n) e, por
// enquanto, só para as ações da própria sessão: status, QR code, código de pareamento, reiniciar e
// desconectar. Mensagens, grupos, contatos etc. continuam pelo n8n até cada grupo ser migrado.
//
// As respostas são devolvidas no mesmo formato que o n8n devolvia, para que nenhuma função que
// chama callWhatsAppProvider precise mudar.
//
// Configuração: WAHA_BASE_URL (ex.: https://waha.seudominio.com) e WAHA_API_KEY.
// Sessão nova: criada como o fluxo "Manager Instance" do n8n faz (NOWEB com store ligado + webhooks,
// depois start). Os webhooks são os mesmos das sessões que já existem no WAHA (hoje apontam para o
// n8n), para as mensagens recebidas continuarem chegando enquanto a entrada ainda passa pelo n8n.
// WAHA_SESSION_WEBHOOKS (JSON) substitui essa cópia.

import { normalizeState } from "./instance-session.ts";
import { logProviderTraffic, parseForLog } from "./provider-traffic-log.ts";

const DIRECT_ACTIONS = new Set([
  "instance.status",
  "instance.qrcode",
  "instance.connect",
  "instance.connection.pairing-code",
  "instance.restart",
  "instance.disconnect",
]);

const REQUEST_TIMEOUT_MS = 30000;
const READY_WAIT_MS = 15000;
const READY_POLL_MS = 1500;

export function isDirectWahaConfigured(): boolean {
  return !!Deno.env.get("WAHA_BASE_URL");
}

export function isDirectInstanceAction(action: string): boolean {
  return DIRECT_ACTIONS.has(action);
}

/** Nome da sessão no WAHA: o já gravado na instância ou, para uma sessão nova, um derivado do id. */
export function directSessionName(instance: { id: string; external_instance_id?: string | null }): string {
  const current = String(instance.external_instance_id || "").trim();
  if (current) return current;
  return `qualify_${String(instance.id).replace(/-/g, "")}`;
}

function baseUrl(): string {
  return String(Deno.env.get("WAHA_BASE_URL") || "").replace(/\/+$/, "");
}

/** Dados da chamada, para registrar cada requisição ao WAHA em Logs > WhatsApp. */
interface Ctx {
  action: string;
  instanceId: string;
  userId: string | null;
}

async function wahaFetch(ctx: Ctx, path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const apiKey = Deno.env.get("WAHA_API_KEY");
  if (apiKey) headers["X-Api-Key"] = apiKey;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";

  const method = init.method || "GET";
  const url = `${baseUrl()}${path}`;
  const traffic = { route: "waha-direct" as const, action: ctx.action, method, url, requestBody: init.body ?? null, startedAt: Date.now(), instanceId: ctx.instanceId, userId: ctx.userId };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    // Lê a resposta para o log e devolve uma cópia com o mesmo conteúdo.
    const text = await response.text();
    await logProviderTraffic({
      ...traffic,
      statusCode: response.status,
      responseBody: parseForLog(text),
      errorMessage: response.ok ? null : `HTTP ${response.status}`,
    });
    return new Response(text, { status: response.status, headers: { "Content-Type": response.headers.get("content-type") || "application/json" } });
  } catch (err: any) {
    const message = err?.name === "AbortError" ? `WAHA timeout (${REQUEST_TIMEOUT_MS / 1000}s) em ${path}` : (err?.message || String(err));
    await logProviderTraffic({ ...traffic, statusCode: 0, errorMessage: message });
    if (err?.name === "AbortError") throw new Error(message);
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function readJson(response: Response): Promise<any> {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

const sessionPath = (session: string) => `/api/sessions/${encodeURIComponent(session)}`;

async function getSession(ctx: Ctx, session: string): Promise<{ status: number; data: any }> {
  const response = await wahaFetch(ctx, sessionPath(session));
  return { status: response.status, data: await readJson(response) };
}

const DEFAULT_RETRIES = { policy: "constant", delaySeconds: 2, attempts: 15 };

interface WebhookConfig {
  url: string;
  events: string[];
  retries?: unknown;
  [key: string]: unknown;
}

/**
 * Webhooks para uma sessão nova, iguais aos que o fluxo do n8n (Manager Instance) configura.
 *
 * O n8n monta a lista a partir da tabela "WAHA | Webhooks" (url + evento). Enquanto a entrada de
 * eventos ainda passa pelo n8n, a Qualify usa a mesma lista: junta os webhooks de todas as sessões
 * que já existem no WAHA (uma entrada por URL, somando os eventos), assim nenhum evento fica de fora.
 * WAHA_SESSION_WEBHOOKS (JSON no formato do WAHA) substitui essa cópia, se estiver configurada.
 */
async function webhooksForNewSession(ctx: Ctx): Promise<WebhookConfig[]> {
  const envJson = Deno.env.get("WAHA_SESSION_WEBHOOKS");
  if (envJson) {
    try {
      const parsed = JSON.parse(envJson);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      console.warn("[waha-direct] WAHA_SESSION_WEBHOOKS não é um JSON válido; copiando das sessões existentes.");
    }
  }

  const byUrl = new Map<string, WebhookConfig>();
  try {
    const response = await wahaFetch(ctx, "/api/sessions?all=true");
    const sessions = await readJson(response);
    for (const s of Array.isArray(sessions) ? sessions : []) {
      for (const hook of Array.isArray(s?.config?.webhooks) ? s.config.webhooks : []) {
        const url = String(hook?.url || "").trim();
        if (!url) continue;
        const current = byUrl.get(url) || { ...hook, url, events: [], retries: hook?.retries || DEFAULT_RETRIES };
        for (const event of Array.isArray(hook?.events) ? hook.events : []) {
          if (!current.events.includes(event)) current.events.push(event);
        }
        byUrl.set(url, current);
      }
    }
  } catch (err: any) {
    console.warn("[waha-direct] Não deu para ler os webhooks das sessões existentes:", err.message);
  }

  if (byUrl.size === 0) {
    console.warn("[waha-direct] Nenhum webhook encontrado: a sessão nova não vai mandar eventos (configure WAHA_SESSION_WEBHOOKS).");
  }
  return [...byUrl.values()];
}

/** Garante que a sessão existe e está iniciada; espera ela sair dos estados de inicialização. */
async function ensureSessionStarted(ctx: Ctx, session: string): Promise<{ state: string; data: any }> {
  let { status, data } = await getSession(ctx, session);

  if (status === 404) {
    // Mesmo corpo que o fluxo do n8n usa: NOWEB com store ligado (conversas, contatos e grupos
    // ficam disponíveis) e os webhooks de eventos. Cria parada e inicia em seguida, como o n8n.
    const webhooks = await webhooksForNewSession(ctx);
    const created = await wahaFetch(ctx, "/api/sessions", {
      method: "POST",
      body: {
        name: session,
        start: false,
        config: {
          noweb: { store: { enabled: true, fullSync: true } },
          webhooks,
        },
      },
    });
    if (!created.ok) {
      throw new Error(`WAHA não criou a sessão ${session} (HTTP ${created.status}): ${JSON.stringify(await readJson(created))}`);
    }
    console.log(`[waha-direct] Sessão ${session} criada no WAHA com ${webhooks.length} webhook(s).`);
    await wahaFetch(ctx, `${sessionPath(session)}/start`, { method: "POST" });
  } else if (status >= 400) {
    throw new Error(`WAHA status error (${status}) para a sessão ${session}: ${JSON.stringify(data)}`);
  } else {
    const state = normalizeState(data?.status);
    if (state === "STOPPED") {
      await wahaFetch(ctx, `${sessionPath(session)}/start`, { method: "POST" });
    } else if (state === "FAILED") {
      await wahaFetch(ctx, `${sessionPath(session)}/restart`, { method: "POST" });
    }
  }

  const deadline = Date.now() + READY_WAIT_MS;
  while (true) {
    ({ status, data } = await getSession(ctx, session));
    const state = normalizeState(data?.status);
    if (state === "WORKING" || state === "SCAN_QR_CODE" || Date.now() > deadline) return { state, data };
    await new Promise((r) => setTimeout(r, READY_POLL_MS));
  }
}

function phoneFromMe(me: any): string | null {
  const raw = me?.id || me?.phone || "";
  const digits = String(raw).split("@")[0].replace(/\D/g, "");
  return digits || null;
}

async function handleStatus(ctx: Ctx, session: string): Promise<Response> {
  const { status, data } = await getSession(ctx, session);
  if (status !== 200) {
    // Sem resposta clara do WAHA: erro, para quem chama manter o status atual (ver refresh-instance-status).
    return json({ error: `WAHA respondeu HTTP ${status}`, details: data }, status >= 400 ? status : 502);
  }
  return json({
    session_id: session,
    status: data?.status || null,
    connected: normalizeState(data?.status) === "WORKING",
    me: data?.me || null,
    phone: phoneFromMe(data?.me),
    "@lid": data?.me?.lid || null,
    engine: data?.engine?.engine || null,
  });
}

async function handleQrCode(ctx: Ctx, session: string): Promise<Response> {
  const { state, data } = await ensureSessionStarted(ctx, session);
  if (state === "WORKING") {
    return json({ instance_id: session, connected: true, status: state, phone: phoneFromMe(data?.me), instance: { id: session } });
  }
  if (state !== "SCAN_QR_CODE") {
    return json({ error: `A sessão ainda está em ${state || "estado desconhecido"}. Tente de novo em alguns segundos.`, instance: { id: session } }, 409);
  }

  const response = await wahaFetch(ctx, `/api/${encodeURIComponent(session)}/auth/qr?format=image`);
  const qr = await readJson(response);
  if (!response.ok || !qr?.data) {
    return json({ error: `WAHA não devolveu o QR code (HTTP ${response.status})`, details: qr, instance: { id: session } }, response.ok ? 502 : response.status);
  }
  return json({
    instance_id: session,
    instance: { id: session },
    status: state,
    qrcode_image: `data:${qr.mimetype || "image/png"};base64,${qr.data}`,
  });
}

async function handlePairingCode(ctx: Ctx, session: string, phone: string): Promise<Response> {
  if (!phone) return json({ error: "Informe o telefone para gerar o código de pareamento." }, 400);
  const { state, data } = await ensureSessionStarted(ctx, session);
  if (state === "WORKING") {
    return json({ instance_id: session, connected: true, status: state, phone: phoneFromMe(data?.me), instance: { id: session } });
  }

  const response = await wahaFetch(ctx, `/api/${encodeURIComponent(session)}/auth/request-code`, {
    method: "POST",
    body: { phoneNumber: phone },
  });
  const result = await readJson(response);
  if (!response.ok || !result?.code) {
    return json({ error: `WAHA não devolveu o código (HTTP ${response.status})`, details: result, instance: { id: session } }, response.ok ? 502 : response.status);
  }
  return json({ instance_id: session, instance: { id: session }, status: state, code: result.code });
}

async function handleRestart(ctx: Ctx, session: string): Promise<Response> {
  const response = await wahaFetch(ctx, `${sessionPath(session)}/restart`, { method: "POST" });
  return json(await readJson(response) ?? { success: response.ok }, response.status);
}

/** Desconecta de vez: sai do WhatsApp e apaga a sessão no WAHA (a Qualify desvincula em seguida). */
async function handleDisconnect(ctx: Ctx, session: string): Promise<Response> {
  const logout = await wahaFetch(ctx, `${sessionPath(session)}/logout`, { method: "POST" });
  if (!logout.ok && logout.status !== 404) {
    console.warn(`[waha-direct] Logout da sessão ${session} devolveu HTTP ${logout.status}`);
  }
  const removed = await wahaFetch(ctx, sessionPath(session), { method: "DELETE" });
  const ok = removed.ok || removed.status === 404;
  return json({ success: ok, session_id: session }, ok ? 200 : removed.status);
}

export async function callWahaDirect(
  action: string,
  instance: { id: string; external_instance_id?: string | null; user_id?: string | null },
  content: Record<string, any>,
): Promise<Response> {
  const session = directSessionName(instance);
  const ctx: Ctx = { action, instanceId: instance.id, userId: instance.user_id ?? null };
  console.log(`[waha-direct] ${action} -> sessão ${session}`);

  switch (action) {
    case "instance.status":
      return handleStatus(ctx, session);
    case "instance.qrcode":
    case "instance.connect":
      return handleQrCode(ctx, session);
    case "instance.connection.pairing-code":
      return handlePairingCode(ctx, session, String(content?.phone || "").replace(/\D/g, ""));
    case "instance.restart":
      return handleRestart(ctx, session);
    case "instance.disconnect":
      return handleDisconnect(ctx, session);
    default:
      throw new Error(`Ação ${action} ainda não tem chamada direta ao WAHA`);
  }
}
