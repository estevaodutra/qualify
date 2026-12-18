-- Criafy desativada (dez/2026): o módulo saiu do sistema. Os dados ficam guardados; só a rotina de
-- publicação agendada para de rodar. Esta migração roda depois das que agendavam o job
-- (20261014183000 e 20261218120000), então o deploy não o recria.
DO $$
BEGIN
  PERFORM cron.unschedule('criafy-scheduler-worker')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'criafy-scheduler-worker');
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron indisponível neste ambiente: %', SQLERRM;
END $$;
