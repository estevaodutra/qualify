CREATE TABLE IF NOT EXISTS public.instagram_comment_logs (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  comment_id text NOT NULL,
  media_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('received', 'ignored', 'matched', 'duplicate', 'sent', 'error')),
  detail text,
  workflow_id uuid,
  execution_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, account_id, comment_id)
);

CREATE INDEX IF NOT EXISTS instagram_comment_logs_company_received_idx
  ON public.instagram_comment_logs (company_id, received_at DESC);

ALTER TABLE public.instagram_comment_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.instagram_comment_logs FROM anon, authenticated;
GRANT SELECT ON public.instagram_comment_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.instagram_comment_logs TO service_role;

DROP POLICY IF EXISTS "Empresa pode ver logs de comentários" ON public.instagram_comment_logs;
CREATE POLICY "Empresa pode ver logs de comentários"
  ON public.instagram_comment_logs FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.company_members
    WHERE company_members.company_id = instagram_comment_logs.company_id
      AND company_members.user_id = auth.uid()
      AND company_members.is_active = true
  ));
