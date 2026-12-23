// Chamada pelo cron de hora em hora (migration 20261223120000): apaga do WAHA as sessões com falha.
// Ver _shared/waha-cleanup.ts. Como as outras rotinas do cron, não exige login; por isso não aceita
// parâmetros e só devolve contagens.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { cleanupFailedSessions } from "../_shared/waha-cleanup.ts";
import { isDirectWahaConfigured } from "../_shared/waha-direct.ts";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ success: false, error: "method_not_allowed" }, 405);
  if (!isDirectWahaConfigured()) {
    console.warn("[cleanup-waha-sessions] WAHA_BASE_URL não configurada: nada a fazer.");
    return json({ success: false, error: "waha_not_configured" }, 503);
  }
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const result = await cleanupFailedSessions(supabase);
    console.log("[cleanup-waha-sessions]", JSON.stringify(result));
    return json({ success: result.errors === 0, ...result });
  } catch (err: any) {
    console.error("[cleanup-waha-sessions] Falha:", err?.message || err);
    return json({ success: false, error: "cleanup_failed" }, 500);
  }
});
