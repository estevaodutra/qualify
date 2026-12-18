-- Recebimento direto dos eventos do WAHA (sem o n8n no meio).
--
-- instances.inbound_transport: quem recebe os eventos da sessão no WAHA (mensagens, status de entrega,
-- enquetes, grupos, conexão).
--   'n8n'    (padrão, como sempre foi): os webhooks da sessão apontam para os fluxos do n8n.
--   'direct': a sessão manda tudo para a função waha-webhook da Qualify.
-- Só vale para instâncias com transport = 'direct'. A troca dos webhooks no WAHA acontece sozinha na
-- próxima consulta de status (cron de 5 min) ou ao gerar QR/código. Ver _shared/waha-direct.ts.

ALTER TABLE public.instances ADD COLUMN IF NOT EXISTS inbound_transport text NOT NULL DEFAULT 'n8n';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instances_inbound_transport_check') THEN
    ALTER TABLE public.instances
      ADD CONSTRAINT instances_inbound_transport_check CHECK (inbound_transport IN ('n8n', 'direct'));
  END IF;
END $$;
