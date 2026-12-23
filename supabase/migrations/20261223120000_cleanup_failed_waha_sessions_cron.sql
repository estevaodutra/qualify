-- De hora em hora, apaga do WAHA as sessões com falha (FAILED). Ver _shared/waha-cleanup.ts. Idempotente.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-waha-sessions') THEN
    PERFORM cron.unschedule('cleanup-waha-sessions');
  END IF;

  PERFORM cron.schedule(
    'cleanup-waha-sessions',
    '7 * * * *',
    $cron$
      SELECT net.http_post(
        url     := 'https://qualify-supabase.d2x.site/functions/v1/cleanup-waha-sessions',
        headers := jsonb_build_object('Content-Type', 'application/json'),
        body    := '{}'::jsonb
      );
    $cron$
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron/pg_net indisponível neste ambiente: %', SQLERRM;
END $$;
