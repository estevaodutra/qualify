// Vínculo entre a instância da Qualify e a sessão do WAHA (external_instance_id / external_instance_token),
// e as regras de quando o status da instância pode virar "desconectado".
//
// O WAHA apaga a sessão quando ela é encerrada. Se a Qualify guardar o id antigo, a reconexão
// pede um QR para uma sessão que não existe mais. Por isso, num encerramento de verdade, o vínculo
// é apagado; a próxima conexão cria uma sessão nova e o id novo é salvo pela tela de Instâncias.
//
// "De verdade" = o WAHA informou um estado final (STOPPED, FAILED, LOGOUT...). Uma resposta vazia,
// estranha ou com estado transitório (STARTING, RESUMING...) NÃO prova que a sessão caiu: nesses casos
// o status atual é mantido e o vínculo nunca é apagado. Antes, qualquer resposta que não dissesse
// "conectado" derrubava a instância e apagava o id da sessão, mesmo com o WhatsApp funcionando.

const TERMINAL_STATES = new Set(["STOPPED", "FAILED", "DISCONNECTED", "UNPAIRED", "LOGOUT", "LOGGED_OUT", "NOT_FOUND"]);
// Só estes apagam o vínculo: logout explícito ou sessão que não existe mais no WAHA. STOPPED/FAILED
// acontecem também num reinício rápido (ex.: ajuste de webhooks) e chegam fora de ordem; apagar o
// vínculo ali fazia a instância perder as mensagens recebidas e pedir QR de novo. Quem descarta essas
// sessões é a reconexão (que sempre cria uma nova) e a limpeza de hora em hora (_shared/waha-cleanup.ts).
const UNLINK_STATES = new Set(["LOGOUT", "LOGGED_OUT", "NOT_FOUND"]);
const CONNECTED_STATES = new Set(["WORKING", "CONNECTED", "CONNECTED_TO_WHATSAPP", "OPEN"]);
const WAITING_STATES = new Set(["SCAN_QR_CODE", "WAITING_FOR_QR", "WAITING CONNECTION", "WAITINGCONNECTION", "QR"]);
const TRANSIENT_STATES = new Set(["STARTING", "INITIALIZING", "CONNECTING", "RESUMING", "PAIRING", "SYNCING"]);

export type InstanceStatus = "connected" | "disconnected" | "waiting connection";

export function normalizeState(state: unknown): string {
  return typeof state === "string" ? state.trim().toUpperCase() : "";
}

export function isTerminalSessionState(state: unknown): boolean {
  return TERMINAL_STATES.has(normalizeState(state));
}

export function isTransientSessionState(state: unknown): boolean {
  return TRANSIENT_STATES.has(normalizeState(state));
}

/**
 * Traduz um estado do WAHA para o status da Qualify.
 * Retorna null quando o estado não permite concluir nada (transitório, vazio ou desconhecido):
 * quem chama deve manter o status atual.
 */
export function statusFromProviderState(state: unknown): InstanceStatus | null {
  const s = normalizeState(state);
  if (!s) return null;
  if (CONNECTED_STATES.has(s)) return "connected";
  if (WAITING_STATES.has(s)) return "waiting connection";
  if (TERMINAL_STATES.has(s)) return "disconnected";
  return null;
}

/**
 * Decide se uma desconexão deve apagar o vínculo com a sessão do WAHA: só com estado final informado
 * pelo WAHA. O status anterior não basta (uma resposta mal interpretada apagaria uma sessão viva).
 */
export function shouldUnlinkSession(_previousStatus: string | null | undefined, providerState?: unknown): boolean {
  return UNLINK_STATES.has(normalizeState(providerState));
}

/**
 * Origem de uma mudança de status, gravada em instances.status_source e copiada para o histórico
 * de conexões (instance_connection_logs.details.source). O horário deixa o valor sempre diferente do
 * anterior, assim o histórico sabe que a mudança veio desta gravação e não de outra tela.
 */
export function statusSource(source: string): string {
  return `${source}|${new Date().toISOString()}`;
}

/**
 * Marca a instância como desconectada e apaga o vínculo com a sessão do WAHA. Com onlySession, só age
 * se a instância ainda estiver nessa sessão (não derruba uma conexão nova feita nesse meio-tempo).
 */
export async function unlinkInstanceSession(
  supabase: any,
  instanceId: string,
  extraUpdates: Record<string, unknown> = {},
  onlySession?: string | null,
) {
  let query = supabase
    .from("instances")
    .update({
      ...extraUpdates,
      status: "disconnected",
      external_instance_id: null,
      external_instance_token: null,
    })
    .eq("id", instanceId);
  if (onlySession) query = query.eq("external_instance_id", onlySession);
  const { error } = await query;

  if (error) {
    console.error(`[instance-session] Falha ao desvincular a instância ${instanceId}:`, error.message);
  } else {
    console.log(`[instance-session] Instância ${instanceId} desconectada e desvinculada da sessão do WAHA.`);
  }
  return { error };
}
