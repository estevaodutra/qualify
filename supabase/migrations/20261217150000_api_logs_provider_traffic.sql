-- Tráfego Qualify -> WhatsApp no log de API (Logs > WhatsApp), para ver para onde cada chamada vai.
--
-- Cada chamada ao n8n ou direto ao WAHA vira uma linha em api_logs com:
--   route:       'n8n' ou 'waha-direct'
--   action:      ação da Qualify (ex.: instance.qrcode, message.send_text)
--   instance_id: instância da Qualify que fez a chamada
-- O endpoint é a URL chamada, então a tela de Logs já mostra a linha como "saída".
-- Ver supabase/functions/_shared/provider-traffic-log.ts.

ALTER TABLE public.api_logs ADD COLUMN IF NOT EXISTS route text;
ALTER TABLE public.api_logs ADD COLUMN IF NOT EXISTS action text;
ALTER TABLE public.api_logs ADD COLUMN IF NOT EXISTS instance_id uuid;

CREATE INDEX IF NOT EXISTS idx_api_logs_instance_id ON public.api_logs(instance_id);
CREATE INDEX IF NOT EXISTS idx_api_logs_created_at ON public.api_logs(created_at DESC);

-- SuperAdmin vê os logs de todas as contas (o resto continua vendo só os próprios).
DROP POLICY IF EXISTS "Superadmin can view all api_logs" ON public.api_logs;
CREATE POLICY "Superadmin can view all api_logs"
  ON public.api_logs
  FOR SELECT
  TO authenticated
  USING (is_superadmin(auth.uid()));
