-- O WAHA apaga a sessão quando ela é desconectada. Instâncias desconectadas que ainda guardam o id
-- da sessão antiga fazem a reconexão pedir QR para uma sessão inexistente.
-- Esta limpeza roda uma única vez (o deploy reaplica todas as migrations); daqui em diante as
-- funções desvinculam a sessão no momento da desconexão (_shared/instance-session.ts).

CREATE TABLE IF NOT EXISTS public.data_fix_runs (
  name TEXT PRIMARY KEY,
  ran_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.data_fix_runs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_fix_runs WHERE name = '20261212_unlink_disconnected_instances') THEN
    UPDATE public.instances
    SET external_instance_id = NULL,
        external_instance_token = NULL
    WHERE status = 'disconnected'
      AND (external_instance_id IS NOT NULL OR external_instance_token IS NOT NULL);

    INSERT INTO public.data_fix_runs (name) VALUES ('20261212_unlink_disconnected_instances');
  END IF;
END $$;
