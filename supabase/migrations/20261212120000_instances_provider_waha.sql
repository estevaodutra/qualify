-- WAHA é o único provedor de WhatsApp em uso. Z-API e Evolution foram removidos do sistema.
-- Converte as instâncias antigas (todas desconectadas em 12/12/2026) e define WAHA como padrão.
-- Idempotente: o deploy reaplica todas as migrations.

UPDATE public.instances
SET provider = 'WAHA'
WHERE provider IS DISTINCT FROM 'WAHA';

ALTER TABLE public.instances
  ALTER COLUMN provider SET DEFAULT 'WAHA';
