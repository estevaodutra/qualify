-- Conexão direta com o WAHA (sem o n8n no meio) e rastreio de quem muda o status da instância.
--
-- 1. instances.transport: 'n8n' (padrão, como sempre foi) ou 'direct' (a Qualify chama a API do WAHA).
--    A troca é por instância, para testar numa instância antes de virar todas. Ver _shared/waha-direct.ts.
-- 2. instances.status_source: quem gravou a última mudança de status ("cron-refresh|<horário>",
--    "webhook|<horário>"...). O histórico de conexões passa a mostrar a origem em details.source;
--    mudança sem origem nova (ex.: feita pela tela) aparece como "app".

ALTER TABLE public.instances ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT 'n8n';
ALTER TABLE public.instances ADD COLUMN IF NOT EXISTS status_source text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instances_transport_check') THEN
    ALTER TABLE public.instances
      ADD CONSTRAINT instances_transport_check CHECK (transport IN ('n8n', 'direct'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.handle_log_instance_status_change()
RETURNS TRIGGER AS $$
DECLARE
  v_company_name text := NULL;
  v_event_type text;
  v_reason text;
  v_phone text;
  v_ext_id text;
  v_source text;
BEGIN
  -- Apenas executa se for INSERT ou se o status mudou no UPDATE
  IF (TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status) THEN
    RETURN NEW;
  END IF;

  IF NEW.company_id IS NOT NULL THEN
    SELECT name INTO v_company_name FROM public.companies WHERE id = NEW.company_id;
  END IF;

  IF NEW.status = 'connected' THEN
    v_event_type := 'connected';
    v_reason := 'Instância conectada ao WhatsApp com sucesso';
  ELSIF NEW.status = 'disconnected' THEN
    v_event_type := 'disconnected';
    v_reason := 'Instância desconectada';
  ELSIF NEW.status = 'waiting connection' THEN
    v_event_type := 'waiting connection';
    v_reason := 'Aguardando leitura de QR Code ou conexão';
  ELSE
    v_event_type := NEW.status;
    v_reason := 'Status alterado para ' || NEW.status;
  END IF;

  -- A origem só vale se foi gravada nesta mesma atualização (o valor traz o horário, então muda sempre).
  IF NEW.status_source IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.status_source IS DISTINCT FROM OLD.status_source) THEN
    v_source := split_part(NEW.status_source, '|', 1);
  ELSE
    v_source := 'app';
  END IF;

  v_phone := COALESCE(NULLIF(NEW.phone, ''), (CASE WHEN TG_OP = 'UPDATE' THEN NULLIF(OLD.phone, '') ELSE NULL END), '');
  v_ext_id := COALESCE(NEW.external_instance_id, (CASE WHEN TG_OP = 'UPDATE' THEN OLD.external_instance_id ELSE NULL END));

  INSERT INTO public.instance_connection_logs (
    instance_id,
    instance_name,
    company_id,
    company_name,
    phone,
    external_instance_id,
    previous_status,
    new_status,
    event_type,
    reason,
    details,
    created_at
  ) VALUES (
    NEW.id,
    NEW.name,
    NEW.company_id,
    v_company_name,
    v_phone,
    v_ext_id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END,
    NEW.status,
    v_event_type,
    v_reason,
    jsonb_build_object(
      'provider', NEW.provider,
      'payment_status', NEW.payment_status,
      'trigger_op', TG_OP,
      'source', v_source,
      'transport', NEW.transport
    ),
    now()
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
