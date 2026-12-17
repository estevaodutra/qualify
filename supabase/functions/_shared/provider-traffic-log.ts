// Registra cada chamada da Qualify ao WhatsApp (pelo n8n ou direto no WAHA) em api_logs,
// para aparecer em Logs > WhatsApp com destino, payload enviado e resposta.
//
// Nunca guarda segredos: tokens e api keys são mascarados, e textos muito longos (ex.: QR code em
// base64) são cortados. Uma falha ao gravar o log nunca interrompe a chamada.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const SECRET_KEYS = new Set(["instance_token", "api_key", "apikey", "x-api-key", "token", "authorization", "client-token"]);
const MAX_STRING = 2000;
const MAX_DEPTH = 6;

export type ProviderRoute = "n8n" | "waha-direct";

export interface ProviderTrafficEntry {
  route: ProviderRoute;
  action: string;
  method: string;
  url: string;
  requestBody?: unknown;
  statusCode: number;
  responseBody?: unknown;
  errorMessage?: string | null;
  startedAt: number;
  instanceId?: string | null;
  userId?: string | null;
}

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… (${value.length} caracteres)` : value;
  }
  if (typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[...]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEYS.has(key.toLowerCase()) && v ? "***" : sanitize(v, depth + 1);
  }
  return out;
}

/** Converte o texto de uma resposta em JSON para o log (ou { raw } se não for JSON). */
export function parseForLog(text: string | null | undefined): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

let client: ReturnType<typeof createClient> | null = null;
function getClient() {
  if (client) return client;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  client = createClient(url, key);
  return client;
}

export async function logProviderTraffic(entry: ProviderTrafficEntry): Promise<void> {
  try {
    const supabase = getClient();
    if (!supabase) return;
    const isUuid = (v?: string | null) => !!v && /^[0-9a-f-]{36}$/i.test(v);
    const { error } = await supabase.from("api_logs").insert({
      method: entry.method.toUpperCase(),
      endpoint: entry.url,
      status_code: entry.statusCode,
      response_time_ms: Date.now() - entry.startedAt,
      request_body: sanitize(entry.requestBody ?? null),
      response_body: sanitize(entry.responseBody ?? null),
      error_message: entry.errorMessage || null,
      user_id: isUuid(entry.userId) ? entry.userId : null,
      route: entry.route,
      action: entry.action,
      instance_id: isUuid(entry.instanceId) ? entry.instanceId : null,
    });
    if (error) console.warn("[provider-traffic-log] Falha ao gravar log:", error.message);
  } catch (err: any) {
    console.warn("[provider-traffic-log] Falha ao gravar log:", err?.message || err);
  }
}
