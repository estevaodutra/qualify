-- Consistência dos fluxos (automações).
-- Idempotente: o deploy reaplica todas as migrações em ordem.

-- 1) sequence_executions aceita 'cancelled' e 'partial'.
--    O código já gravava esses status (botão "Parar", fluxo desativado, disparo parcial), mas o
--    CHECK rejeitava; o erro era ignorado, a execução continuava 'paused' e o agendador a
--    retomava depois: o contato recebia o resto do fluxo mesmo com ele parado.
ALTER TABLE public.sequence_executions
  DROP CONSTRAINT IF EXISTS sequence_executions_status_check;

ALTER TABLE public.sequence_executions
  ADD CONSTRAINT sequence_executions_status_check
  CHECK (status = ANY (ARRAY[
    'running'::text, 'paused'::text, 'completed'::text, 'failed'::text,
    'orphaned'::text, 'superseded'::text, 'cancelled'::text, 'partial'::text
  ]));

-- 2) Agendamentos que ainda apontavam para o servidor antigo (easypanel).
DO $$
BEGIN
  -- Job antigo do queue-worker: substituído pelo job 'queue-worker' (20261218090000).
  -- Chamava o host antigo a cada minuto.
  PERFORM cron.unschedule('process-queue-worker')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'process-queue-worker');

  -- Agendador do Criafy: reaponta para o Supabase atual.
  PERFORM cron.unschedule('criafy-scheduler-worker')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'criafy-scheduler-worker');

  PERFORM cron.schedule(
    'criafy-scheduler-worker',
    '* * * * *',
    $cron$
      SELECT net.http_post(
        url     := 'https://qualify-supabase.d2x.site/functions/v1/criafy-scheduler-worker',
        headers := jsonb_build_object('Content-Type', 'application/json'),
        body    := '{}'::jsonb
      );
    $cron$
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron/pg_net indisponível neste ambiente: %', SQLERRM;
END $$;

-- 3) sequence_executions guarda execuções de fluxos (message_sequences), de disparos
--    (dispatch_sequences / dispatch_campaigns) e de campanhas de grupo. As FKs só aceitavam
--    group_campaigns / message_sequences, então a pausa de um disparo nunca era gravada e
--    "esperar 3 dias" virava 20 segundos. Sem as FKs, o agendador já cancela a execução quando
--    o fluxo de origem não existe mais.
ALTER TABLE public.sequence_executions DROP CONSTRAINT IF EXISTS sequence_executions_campaign_id_fkey;
ALTER TABLE public.sequence_executions DROP CONSTRAINT IF EXISTS sequence_executions_sequence_id_fkey;
