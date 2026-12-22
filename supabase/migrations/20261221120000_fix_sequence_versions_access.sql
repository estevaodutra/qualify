-- As regras originais de sequence_versions citavam public.company_users, que não existe:
-- a tabela ficava com RLS ligado e sem nenhuma regra, e ninguém salvava nem via versões do fluxo.
-- Idempotente: o deploy reaplica todas as migrations.
ALTER TABLE public.sequence_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view sequence_versions of their company" ON public.sequence_versions;
DROP POLICY IF EXISTS "Users can create sequence_versions for their company" ON public.sequence_versions;
DROP POLICY IF EXISTS "Users can delete sequence_versions of their company" ON public.sequence_versions;

CREATE POLICY "Users can view sequence_versions of their company"
  ON public.sequence_versions FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.message_sequences ms
    WHERE ms.id = sequence_id AND public.is_company_member(ms.company_id, auth.uid())
  ));

CREATE POLICY "Users can create sequence_versions for their company"
  ON public.sequence_versions FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND EXISTS (
    SELECT 1 FROM public.message_sequences ms
    WHERE ms.id = sequence_id AND public.is_company_member(ms.company_id, auth.uid())
  ));

CREATE POLICY "Users can delete sequence_versions of their company"
  ON public.sequence_versions FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.message_sequences ms
    WHERE ms.id = sequence_id AND public.is_company_member(ms.company_id, auth.uid())
  ));

GRANT SELECT, INSERT, DELETE ON public.sequence_versions TO authenticated;
GRANT ALL ON public.sequence_versions TO service_role;

NOTIFY pgrst, 'reload schema';
