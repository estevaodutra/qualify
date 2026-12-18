-- Trava curta de início de fluxo por (fluxo, lead). O execute-message insere a chave; a segunda
-- chamada para o mesmo lead dentro de 30 s bate na chave primária e é descartada.
-- Idempotente.
CREATE TABLE IF NOT EXISTS public.workflow_start_locks (
  lock_key   text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.workflow_start_locks ENABLE ROW LEVEL SECURITY;
-- Só o service role (funções) usa; sem políticas para usuários.

-- Limpeza: travas com mais de 1 hora não servem para nada.
DO $$
BEGIN
  PERFORM cron.unschedule('workflow-start-locks-cleanup')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'workflow-start-locks-cleanup');

  PERFORM cron.schedule(
    'workflow-start-locks-cleanup',
    '17 * * * *',
    $cron$ DELETE FROM public.workflow_start_locks WHERE created_at < now() - interval '1 hour'; $cron$
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron indisponível neste ambiente: %', SQLERRM;
END $$;
