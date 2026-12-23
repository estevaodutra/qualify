// Conversa com o Copiloto: fica só neste navegador, separada por empresa e usuário, e zera 24h
// depois da primeira mensagem.
import { useCallback, useEffect, useState } from "react";

export const COPILOT_CONVERSATION_ID = "copilot-ia";
export const COPILOT_TTL_MS = 24 * 60 * 60 * 1000;
/** Quantas mensagens anteriores vão junto para a IA. */
export const COPILOT_HISTORY_LIMIT = 20;

const CHANGE_EVENT = "qualify-copilot-changed";

export interface CopilotSession<M = any> {
  startedAt: number;
  updatedAt: number;
  messages: M[];
}

const sessionKey = (companyId: string, userId: string) => `qualify_copilot_${companyId}_${userId}`;
const pinKey = (companyId: string, userId: string) => `qualify_copilot_pin_${companyId}_${userId}`;

// Se o navegador recusar o armazenamento (cheio ou bloqueado), a conversa vale até fechar a página.
const memory = new Map<string, CopilotSession>();

const notify = () => window.dispatchEvent(new Event(CHANGE_EVENT));

export function loadCopilotSession<M = any>(companyId: string, userId: string, now = Date.now()): CopilotSession<M> | null {
  const key = sessionKey(companyId, userId);
  let session: CopilotSession | null = memory.get(key) || null;
  if (!session) {
    try {
      const raw = localStorage.getItem(key);
      session = raw ? JSON.parse(raw) : null;
    } catch {
      session = null;
    }
  }
  if (!session || !Array.isArray(session.messages) || typeof session.startedAt !== "number") return null;
  if (now - session.startedAt >= COPILOT_TTL_MS) {
    removeSession(key);
    return null;
  }
  return session as CopilotSession<M>;
}

function save(key: string, session: CopilotSession) {
  try {
    localStorage.setItem(key, JSON.stringify(session));
    memory.delete(key);
  } catch {
    memory.set(key, session);
  }
  notify();
}

function removeSession(key: string) {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // sem armazenamento não há o que apagar
  }
}

/**
 * Acrescenta uma mensagem e devolve o início da sessão. Com `onlyIfStartedAt` (resposta da IA), só grava
 * se ainda for a mesma conversa: a resposta que chega depois de limpar não ressuscita a anterior.
 */
export function appendCopilotMessage<M>(
  companyId: string,
  userId: string,
  message: M,
  options: { onlyIfStartedAt?: number; now?: number } = {},
): number | null {
  const now = options.now ?? Date.now();
  const current = loadCopilotSession<M>(companyId, userId, now);
  if (options.onlyIfStartedAt !== undefined && current?.startedAt !== options.onlyIfStartedAt) return null;
  const startedAt = current?.startedAt ?? now;
  save(sessionKey(companyId, userId), {
    startedAt,
    updatedAt: now,
    messages: [...(current?.messages || []), message],
  });
  return startedAt;
}

export function updateCopilotMessages<M>(companyId: string, userId: string, update: (messages: M[]) => M[]) {
  const current = loadCopilotSession<M>(companyId, userId);
  if (!current) return;
  save(sessionKey(companyId, userId), { ...current, messages: update(current.messages) });
}

export function clearCopilotSession(companyId: string, userId: string) {
  removeSession(sessionKey(companyId, userId));
  notify();
}

export function isCopilotPinned(companyId: string, userId: string): boolean {
  try {
    return localStorage.getItem(pinKey(companyId, userId)) === "1";
  } catch {
    return false;
  }
}

export function setCopilotPinned(companyId: string, userId: string, pinned: boolean) {
  try {
    if (pinned) localStorage.setItem(pinKey(companyId, userId), "1");
    else localStorage.removeItem(pinKey(companyId, userId));
  } catch {
    // sem armazenamento, não fixa
  }
  notify();
}

/** Conversa e fixação do Copiloto, sempre atualizadas (inclusive em outra aba e quando as 24h acabam). */
export function useCopilotSession<M = any>(companyId?: string | null, userId?: string | null) {
  const read = useCallback(
    () => (companyId && userId
      ? { session: loadCopilotSession<M>(companyId, userId), pinned: isCopilotPinned(companyId, userId) }
      : { session: null, pinned: false }),
    [companyId, userId],
  );
  const [state, setState] = useState(read);

  useEffect(() => {
    const refresh = () => setState(read());
    refresh();
    window.addEventListener(CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [read]);

  const startedAt = state.session?.startedAt;
  useEffect(() => {
    if (!startedAt) return;
    const timer = setTimeout(() => setState(read()), Math.max(0, startedAt + COPILOT_TTL_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [startedAt, read]);

  return state;
}
