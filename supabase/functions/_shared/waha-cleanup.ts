// Limpeza das sessões do WAHA: sessão que caiu nunca é reaproveitada.
//
//  - ao desconectar, a sessão é apagada no WAHA (não só desvinculada);
//  - ao conectar, uma sessão parada ou com falha é apagada e a conexão começa numa sessão nova;
//  - de hora em hora, a função cleanup-waha-sessions apaga as sessões em FAILED.
//
// A instância da Qualify (nome, campanhas, conversas) é sempre mantida: só o vínculo com a sessão sai.

import { statusSource, unlinkInstanceSession } from "./instance-session.ts";
import { triggerSystemWebhook } from "./system-webhook.ts";
import {
  deleteWahaSession,
  getWahaSessionState,
  isDirectWahaConfigured,
  listWahaSessions,
  newSessionName,
} from "./waha-direct.ts";

const DEAD_STATES = new Set(["STOPPED", "FAILED", "NOT_FOUND"]);

/** Desvincula a instância e apaga a sessão no WAHA. Falha ao apagar não impede a desvinculação. */
export async function discardInstanceSession(
  supabase: any,
  instance: { id: string; user_id?: string | null; external_instance_id?: string | null },
  extraUpdates: Record<string, unknown> = {},
) {
  const session = instance.external_instance_id;
  if (session && isDirectWahaConfigured()) {
    const removed = await deleteWahaSession(session, { action: "instance.discard", instanceId: instance.id, userId: instance.user_id });
    if (!removed) console.warn(`[waha-cleanup] Sessão ${session} não foi apagada no WAHA; se entrar em FAILED, a limpeza de hora em hora apaga.`);
  }
  return await unlinkInstanceSession(supabase, instance.id, extraUpdates, session);
}

/**
 * Antes de gerar QR/código: descarta a sessão que caiu e, no modo direto, reserva um nome novo.
 * Sessão viva (conectada, iniciando ou aguardando o QR) é mantida, senão cada QR renovado na tela
 * criaria mais uma sessão. Devolve o id da sessão vinculada ("" = o n8n cria uma nova).
 */
export async function prepareSessionForConnect(
  supabase: any,
  instance: { id: string; user_id?: string | null; external_instance_id?: string | null; transport?: string | null },
): Promise<string> {
  const current = instance.external_instance_id || "";
  if (!isDirectWahaConfigured()) return current;

  if (current) {
    const state = await getWahaSessionState(current, { action: "instance.status", instanceId: instance.id, userId: instance.user_id });
    // null = o WAHA não respondeu com clareza: não dá para afirmar que a sessão caiu.
    if (!state || !DEAD_STATES.has(state)) return current;
    const { error } = await discardInstanceSession(supabase, instance, { status_source: statusSource("connect-new-session") });
    if (error) throw new Error(`Não foi possível desvincular a sessão antiga: ${error.message}`);
  }
  if (instance.transport !== "direct") return "";

  // O nome é gravado antes de a sessão existir: assim os eventos dela já encontram a instância.
  const name = newSessionName(instance.id);
  const { error } = await supabase
    .from("instances")
    .update({ external_instance_id: name })
    .eq("id", instance.id)
    .is("external_instance_id", null);
  if (error) throw new Error(`Não foi possível vincular a sessão nova: ${error.message}`);

  // Duas conexões ao mesmo tempo: vale o nome que foi gravado primeiro.
  const { data } = await supabase.from("instances").select("external_instance_id").eq("id", instance.id).maybeSingle();
  return data?.external_instance_id || name;
}

const CONFIRM_WAIT_MS = 10000;
const TIME_BUDGET_MS = 45000;

/**
 * Apaga as sessões em FAILED, com ou sem instância vinculada. Confere duas vezes, com um intervalo,
 * para não apagar uma sessão que está só reiniciando. STOPPED fica de fora: é o estado de quem foi
 * pausado de propósito ou de um reinício do servidor.
 */
export async function cleanupFailedSessions(supabase: any, confirmWaitMs = CONFIRM_WAIT_MS) {
  const startedAt = Date.now();
  const failedNow = async () => (await listWahaSessions()).filter((s) => s.state === "FAILED").map((s) => s.name);

  const first = await failedNow();
  const result = { found: first.length, deleted: 0, errors: 0, pending: 0 };
  if (first.length === 0) return result;

  await new Promise((r) => setTimeout(r, confirmWaitMs));
  const second = new Set(await failedNow());
  const sessions = first.filter((name) => second.has(name));
  if (sessions.length === 0) return result;

  // Sem saber a quem pertencem, não apaga: a instância ficaria presa a uma sessão que não existe.
  const { data: linked, error } = await supabase
    .from("instances")
    .select("id, name, phone, provider, status, user_id, external_instance_id")
    .in("external_instance_id", sessions);
  if (error) throw new Error(`Falha ao buscar as instâncias vinculadas: ${error.message}`);

  for (const [index, session] of sessions.entries()) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      result.pending = sessions.length - index; // ficam para a próxima hora
      break;
    }
    const instance = (linked || []).find((i: any) => i.external_instance_id === session);
    const removed = await deleteWahaSession(session, { action: "instance.cleanup", instanceId: instance?.id, userId: instance?.user_id });
    if (!removed) {
      result.errors++; // vínculo mantido: tenta de novo na próxima hora
      continue;
    }
    result.deleted++;
    if (!instance) continue;

    const { error: unlinkError } = await unlinkInstanceSession(supabase, instance.id, { status_source: statusSource("cron-cleanup") }, session);
    if (unlinkError) {
      result.errors++;
      continue;
    }
    await supabase.from("phone_numbers").update({ connected: false, status: "paused" }).eq("instance_id", instance.id);
    if (instance.status !== "disconnected") {
      await triggerSystemWebhook(supabase, "instance.disconnected", {
        id: instance.id,
        name: instance.name,
        phone: instance.phone,
        provider: instance.provider || "waha",
        user_id: instance.user_id,
      });
    }
  }
  return result;
}
