-- Favoritas do chat por usuário, no banco (antes ficavam só no navegador de quem marcou).
CREATE TABLE IF NOT EXISTS public.chat_conversation_favorites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.chat_conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT chat_conv_favorites_unique UNIQUE (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_conv_favorites_user
  ON public.chat_conversation_favorites(company_id, user_id);

ALTER TABLE public.chat_conversation_favorites ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_conversation_favorites TO authenticated;
GRANT ALL ON public.chat_conversation_favorites TO service_role;

DROP POLICY IF EXISTS "Users can manage their own conversation favorites" ON public.chat_conversation_favorites;
CREATE POLICY "Users can manage their own conversation favorites"
  ON public.chat_conversation_favorites
  FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.is_company_member(company_id, auth.uid()))
  WITH CHECK (user_id = auth.uid() AND public.is_company_member(company_id, auth.uid()));

NOTIFY pgrst, 'reload schema';
