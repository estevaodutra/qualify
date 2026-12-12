// Vínculo entre a instância da Qualify e a sessão do WAHA (external_instance_id / external_instance_token).
//
// O WAHA apaga a sessão quando ela é desconectada. Se a Qualify guardar o id antigo, a reconexão
// pede um QR para uma sessão que não existe mais. Por isso, ao desconectar de verdade, o vínculo
// é apagado; a próxima conexão cria uma sessão nova e o id novo é salvo pela tela de Instâncias.
//
// "De verdade" = a sessão estava conectada e caiu, ou o WAHA informou um estado final.
// Estados do meio da conexão (QR na tela, STARTING etc.) nunca desvinculam: isso quebraria
// uma conexão em andamento.

const TERMINAL_STATES = new Set(["STOPPED", "FAILED", "DISCONNECTED", "UNPAIRED", "LOGOUT", "LOGGED_OUT"]);

export function isTerminalSessionState(state: unknown): boolean {
  return typeof state === "string" && TERMINAL_STATES.has(state.trim().toUpperCase());
}

/** Decide se uma desconexão deve apagar o vínculo com a sessão do WAHA. */
export function shouldUnlinkSession(previousStatus: string | null | undefined, providerState?: unknown): boolean {
  return previousStatus === "connected" || isTerminalSessionState(providerState);
}

/** Marca a instância como desconectada e apaga o vínculo com a sessão do WAHA. */
export async function unlinkInstanceSession(supabase: any, instanceId: string, extraUpdates: Record<string, unknown> = {}) {
  const { error } = await supabase
    .from("instances")
    .update({
      ...extraUpdates,
      status: "disconnected",
      external_instance_id: null,
      external_instance_token: null,
    })
    .eq("id", instanceId);

  if (error) {
    console.error(`[instance-session] Falha ao desvincular a instância ${instanceId}:`, error.message);
  } else {
    console.log(`[instance-session] Instância ${instanceId} desconectada e desvinculada da sessão do WAHA.`);
  }
  return { error };
}
