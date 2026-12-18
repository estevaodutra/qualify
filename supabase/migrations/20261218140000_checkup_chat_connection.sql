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
