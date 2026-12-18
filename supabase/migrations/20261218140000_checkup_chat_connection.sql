-- Check-up: chat e conexão. Idempotente.

-- 1) Histórico de atribuição do chat: só existia política de leitura, então todo registro de
--    "atribuído para" era recusado em silêncio pelo banco.
DROP POLICY IF EXISTS "Company members can insert attribution history" ON public.chat_attribution_history;
CREATE POLICY "Company members can insert attribution history" ON public.chat_attribution_history
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.chat_conversations c
      WHERE c.id = conversation_id AND public.is_company_member(c.company_id, auth.uid())
    )
  );

-- 2) Fila de envio: item preso em "processing" (worker caiu no meio do envio) volta contando uma
--    tentativa. Antes voltava com as mesmas tentativas e, sem limite, podia reenviar indefinidamente.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'queue-worker') THEN
    PERFORM cron.unschedule('queue-worker');
  END IF;

  PERFORM cron.schedule(
    'queue-worker',
    '* * * * *',
    $cron$
      UPDATE public.message_queue
      SET status = CASE WHEN COALESCE(attempts, 0) + 1 >= COALESCE(max_attempts, 3) THEN 'failed' ELSE 'pending' END,
          attempts = COALESCE(attempts, 0) + 1,
          scheduled_at = now(),
          error_message = 'Envio interrompido no meio (tempo esgotado); conferido antes de reenviar.'
      WHERE status = 'processing'
        AND COALESCE(processing_started_at, created_at) < now() - interval '10 minutes';

      SELECT net.http_post(
        url     := 'https://qualify-supabase.d2x.site/functions/v1/queue-worker',
        headers := jsonb_build_object('Content-Type', 'application/json'),
        body    := '{}'::jsonb
      );
    $cron$
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron/pg_net indisponível neste ambiente: %', SQLERRM;
END $$;

-- 3) Rotinas que existiam mas nada chamava:
--    - scheduling-reminders (lembretes de agendamento 1 dia / 1 h / 15 min antes) a cada 5 min;
--    - prospecting-queue-processor (fila de prospecção de campanhas em "disparando") a cada minuto.
--    Só agenda se nenhum job existente já chama a função (evita rodar em dobro caso tenha sido
--    agendada à mão no banco).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE command ILIKE '%/functions/v1/scheduling-reminders%' AND jobname <> 'scheduling-reminders') THEN
    PERFORM cron.unschedule('scheduling-reminders') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'scheduling-reminders');
    PERFORM cron.schedule(
      'scheduling-reminders',
      '*/5 * * * *',
      $cron$
        SELECT net.http_post(
          url     := 'https://qualify-supabase.d2x.site/functions/v1/scheduling-reminders',
          headers := jsonb_build_object('Content-Type', 'application/json'),
          body    := '{}'::jsonb
        );
      $cron$
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE command ILIKE '%/functions/v1/prospecting-queue-processor%' AND jobname <> 'prospecting-queue-processor') THEN
    PERFORM cron.unschedule('prospecting-queue-processor') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'prospecting-queue-processor');
    PERFORM cron.schedule(
      'prospecting-queue-processor',
      '* * * * *',
      $cron$
        SELECT net.http_post(
          url     := 'https://qualify-supabase.d2x.site/functions/v1/prospecting-queue-processor',
          headers := jsonb_build_object('Content-Type', 'application/json'),
          body    := '{}'::jsonb
        );
      $cron$
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron/pg_net indisponível neste ambiente: %', SQLERRM;
END $$;

-- 4) Listas de execução de grupo com horário marcado ou "ao fim da janela": nada chamava o
--    processador fora dos botões da tela, então essas listas nunca rodavam sozinhas.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE command ILIKE '%/functions/v1/group-execution-processor%' AND jobname <> 'group-execution-processor') THEN
    PERFORM cron.unschedule('group-execution-processor') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'group-execution-processor');
    PERFORM cron.schedule(
      'group-execution-processor',
      '* * * * *',
      $cron$
        SELECT net.http_post(
          url     := 'https://qualify-supabase.d2x.site/functions/v1/group-execution-processor',
          headers := jsonb_build_object('Content-Type', 'application/json'),
          body    := '{}'::jsonb
        );
      $cron$
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron/pg_net indisponível neste ambiente: %', SQLERRM;
END $$;
