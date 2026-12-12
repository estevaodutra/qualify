// Autenticação dos webhooks que recebem eventos do WhatsApp (WAHA via n8n).
//
// Aceita a chamada quando:
// - o cabeçalho `x-qualify-webhook-secret` é igual a WHATSAPP_WEBHOOK_SECRET; ou
// - vem de outra função do próprio projeto, com `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`.
//
// Enquanto WHATSAPP_WEBHOOK_SECRET não estiver configurado, a chamada é aceita com um aviso no log,
// para não derrubar o recebimento antes de o n8n passar a mandar o cabeçalho.

export const INBOUND_SECRET_HEADER = "x-qualify-webhook-secret";

function safeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function isServiceRoleCall(req: Request): boolean {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const auth = req.headers.get("Authorization") ?? "";
  return Boolean(serviceKey) && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), serviceKey!);
}

function unauthorized(corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify({ success: false, error: "unauthorized" }), {
    status: 401,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Webhook protegido por segredo compartilhado: aceita a service role ou o cabeçalho `headerName`
 * igual à variável `secretEnv`. Sem a variável configurada, aceita com aviso (para não derrubar a integração).
 */
export function rejectUnauthorizedWebhook(
  req: Request,
  corsHeaders: Record<string, string>,
  secretEnv: string,
  headerName: string,
): Response | null {
  if (isServiceRoleCall(req)) return null;

  const secret = Deno.env.get(secretEnv);
  if (!secret) {
    console.warn(`[inbound-auth] ${secretEnv} não configurado: chamada aceita sem autenticação.`);
    return null;
  }

  const provided = req.headers.get(headerName) ?? "";
  if (provided && safeEqual(provided, secret)) return null;
  return unauthorized(corsHeaders);
}

/** Devolve uma resposta 401 se a chamada não for autorizada; null se puder seguir. */
export function rejectUnauthorizedInbound(req: Request, corsHeaders: Record<string, string> = {}): Response | null {
  return rejectUnauthorizedWebhook(req, corsHeaders, "WHATSAPP_WEBHOOK_SECRET", INBOUND_SECRET_HEADER);
}

/** Para funções internas (cron, outras funções): só aceita a service role. */
export function rejectUnlessServiceRole(req: Request, corsHeaders: Record<string, string> = {}): Response | null {
  return isServiceRoleCall(req) ? null : unauthorized(corsHeaders);
}

/** Para funções chamadas pelo app e por outras funções: aceita a service role ou um usuário logado. */
export async function rejectUnlessUserOrService(
  req: Request,
  corsHeaders: Record<string, string> = {},
): Promise<Response | null> {
  if (isServiceRoleCall(req)) return null;

  const auth = req.headers.get("Authorization") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!auth.startsWith("Bearer ") || !supabaseUrl || !anonKey) return unauthorized(corsHeaders);

  try {
    // A chave anon também chega como "Bearer"; só um token de usuário válido passa por /auth/v1/user.
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: auth },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const user = await res.json();
      if (user?.id) return null;
    }
  } catch (error) {
    console.warn("[inbound-auth] Falha ao validar usuário:", (error as Error)?.message);
  }
  return unauthorized(corsHeaders);
}
