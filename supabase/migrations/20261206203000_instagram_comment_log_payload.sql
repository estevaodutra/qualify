ALTER TABLE public.instagram_comment_logs
  ADD COLUMN IF NOT EXISTS payload jsonb;
