// Limpeza das sessões do WAHA: sessão que caiu nunca é reaproveitada.
//
//  - ao desconectar, a sessão é apagada no WAHA (não só desvinculada);
//  - ao conectar, a sessão anterior é apagada e a conexão começa numa sessão nova;
//  - de hora em hora, a função cleanup-waha-sessions apaga as sessões com falha e as vazias.
//
// O contrário também vale: antes de marcar uma instância como desconectada, o WAHA é consultado
// (confirmDisconnection), e uma sessão conectada que perdeu o vínculo volta para a sua instância
// (relinkLiveSessions).
//
// A instância da Qualify (nome, campanhas, conversas) é sempre mantida: só o vínculo com a sessão sai.

import { type InstanceStatus, statusFromProviderState, statusSource, unlinkInstanceSession } from "./instance-session.ts";
import { triggerSystemWebhook } from "./system-webhook.ts";
import {
  deleteWahaSession,
  getWahaSessionState,
  isDirectWahaConfigured,
  listWahaSessions,
  newSessionName,
} from "./waha-direct.ts";

const DEAD_STATES = new Set(["STOPPED", "FAILED", "NOT_FOUND"]);
const CONFIRM_DROP_MS = 3000;

/**
 * Um aviso de queda pode ser só um reinício rápido ou chegar fora de ordem. Pergunta ao WAHA o estado
 * de agora e, se ainda parecer caída, pergunta de novo após alguns segundos.
 * status null = não dá para concluir: quem chama mantém o status atual.
 */
export async function confirmDisconnection(
  instance: { id: string; user_id?: string | null; external_instance_id?: string | null },
  reportedState?: string | null,
): Promise<{ status: InstanceStatus | null; state: string | null }> {
  const session = instance.external_instance_id;
  if (!session || !isDirectWahaConfigured()) return { status: "disconnected", state: reportedState ?? null };

  const meta = { action: "instance.status", instanceId: instance.id, userId: instance.user_id };
  let state = await getWahaSessionState(session, meta);
  let status = statusFromProviderState(state);
  if (status === null || status === "disconnected") {
    await new Promise((r) => setTimeout(r, CONFIRM_DROP_MS));
    state = await getWahaSessionState(session, meta);
    status = statusFromProviderState(state);
  }
  return { status, state };
}

/**
 * Sessão conectada no WAHA que nenhuma instância usa: devolve à instância que a usou por último, segundo
 * o histórico de conexões. Só se essa instância estiver sem sessão. O telefone digitado no cadastro não
 * serve de prova: outra empresa poderia informar o mesmo número e receber as conversas.
 */
export async function relinkLiveSessions(supabase: any): Promise<number> {
  if (!isDirectWahaConfigured()) return 0;
  const live = (await listWahaSessions()).filter((s) => s.state === "WORKING");
  if (live.length === 0) return 0;

  const { data: linked, error } = await supabase
    .from("instances").select("external_instance_id").in("external_instance_id", live.map((s) => s.name));
  if (error) throw new Error(error.message);
  const used = new Set((linked || []).map((i: any) => i.external_instance_id));

  let count = 0;
  for (const session of live.filter((s) => !used.has(s.name))) {
    const { data: last } = await supabase
      .from("instance_connection_logs").select("instance_id").eq("external_instance_id", session.name)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!last?.instance_id) continue;
    const { data: instance } = await supabase
      .from("instances").select("id, external_instance_id, payment_status").eq("id", last.instance_id).maybeSingle();
    if (!instance || instance.external_instance_id || instance.payment_status === "CANCELED") continue;

    const { error: linkError } = await supabase
      .from("instances")
      .update({
        external_instance_id: session.name,
        status: "connected",
        status_source: statusSource("relink-live-session"),
        ...(session.phone ? { phone: session.phone } : {}),
      })
      .eq("id", instance.id)
      .is("external_instance_id", null);
    if (linkError) {
      console.warn(`[waha-cleanup] Sessão ${session.name} não foi religada:`, linkError.message);
      continue;
    }
    await supabase.from("phone_numbers").update({ connected: true, status: "active" }).eq("instance_id", instance.id);
    console.log(`[waha-cleanup] Sessão ${session.name} estava conectada sem vínculo; religada à instância ${instance.id}.`);
    count++;
  }
  return count;
}

/** Desvincula a instância e apaga a sessão no WAHA. Falha ao apagar não impede a desvinculação. */
export async function discardInstanceSession(
  supabase: any,
  instance: { id: string; user_id?: string | null; external_instance_id?: string | null },
  extraUpdates: Record<string, unknown> = {},
) {
  const session = instance.external_instance_id;
  if (session && isDirectWahaConfigured()) {
    const removed = await deleteWahaSession(session, { action: "instance.discard", instanceId: instance.id, userId: instance.user_id });
    if (!removed) console.warn(`[waha-cleanup] Sessão ${session} não foi apagada no WAHA; a limpeza de hora em hora tenta de novo.`);
  }
  return await unlinkInstanceSession(supabase, instance.id, extraUpdates, session);
}

/**
 * Antes de gerar QR/código: apaga a sessão anterior e, no modo direto, reserva um nome novo.
 * Só duas exceções: a sessão está conectada agora (o CRM é que estava desatualizado) ou é só a
 * renovação do QR desta mesma tentativa (renew). Devolve o id da sessão vinculada ("" = o n8n cria uma nova).
 */
export async function prepareSessionForConnect(
  supabase: any,
  instance: { id: string; user_id?: string | null; external_instance_id?: string | null; transport?: string | null },
  renew = false,
): Promise<string> {
  const current = instance.external_instance_id || "";
  if (!isDirectWahaConfigured()) return current;

  if (current) {
    const state = await getWahaSessionState(current, { action: "instance.status", instanceId: instance.id, userId: instance.user_id });
    // null = o WAHA não respondeu com clareza: não dá para afirmar que a sessão caiu.
    if (!state || state === "WORKING" || (renew && !DEAD_STATES.has(state))) return current;
    const { error } = await discardInstanceSession(supabase, instance, { status_source: statusSource("connect-new-session") });
    if (error) throw new Error(`Não foi possível desvincular a sessão antiga: ${error.message}`);
  }
  if (instance.transport !== "direct") return "";

  // O nome é gravado antes de a sessão existir: assim os eventos dela já encontram a instância.
  const name = newSessionName();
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
 * Apaga as sessões em FAILED e as paradas sem nenhuma conta, com ou sem instância vinculada. Confere duas
 * vezes, com um intervalo, para não apagar uma sessão que está só reiniciando. Parada COM conta fica de
 * fora: depois de um reinício do servidor do WAHA todas podem aparecer assim, com o login ainda válido.
 */
export async function cleanupFailedSessions(supabase: any, confirmWaitMs = CONFIRM_WAIT_MS) {
  const startedAt = Date.now();
  const failedNow = async () => (await listWahaSessions())
    .filter((s) => s.state === "FAILED" || (s.state === "STOPPED" && !s.hasAccount))
    .map((s) => s.name);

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
