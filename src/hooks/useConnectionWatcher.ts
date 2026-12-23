import { useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";

const POLL_MS = 4000;
const MAX_WAIT_MS = 5 * 60 * 1000;

/**
 * Enquanto o QR/código está na tela, pergunta ao WhatsApp se a instância conectou e avisa quando conectar.
 * O aviso em tempo real do banco continua valendo; aqui a tela não depende só dele.
 */
export function useConnectionWatcher(instanceId: string | undefined, active: boolean, onConnected: () => void) {
  const callback = useRef(onConnected);
  callback.current = onConnected;

  useEffect(() => {
    if (!instanceId || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const startedAt = Date.now();

    const check = async () => {
      try {
        await supabase.functions.invoke("refresh-instance-status", { body: { instances: [{ id: instanceId }] } });
        const { data } = await supabase.from("instances").select("status").eq("id", instanceId).maybeSingle();
        if (cancelled) return;
        if (data?.status === "connected") {
          callback.current();
          return;
        }
      } catch (err) {
        console.warn("Falha ao verificar a conexão (tenta de novo):", err);
      }
      if (!cancelled && Date.now() - startedAt < MAX_WAIT_MS) timer = setTimeout(check, POLL_MS);
    };

    timer = setTimeout(check, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [instanceId, active]);
}
