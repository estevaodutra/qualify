-- Consistência do chat (revisão de 2026-12-18).
--
-- 1. process_webhook_event_for_crm_chat (gatilho que transforma webhook_events em conversas/mensagens):
--    - Mensagens de GRUPO vão para a conversa do grupo (contact_phone = JID @g.us), não para a conversa
--      privada do participante, e não criam lead para cada participante.
--    - Conversas sem lead (criadas por fluxos ou grupos) são encontradas por contact_phone: o mesmo
--      contato não ganha uma segunda conversa.
--    - LID (123@lid) nunca vira telefone; o lead é procurado primeiro pelo LID e o LID é gravado no lead.
--    - Telefone casa pelo número inteiro (ou a variante do 9º dígito no Brasil), não pelos últimos 8
--      dígitos, que juntava pessoas diferentes. Só leads da própria empresa.
--    - Não conta "não lidas" nem atualiza a prévia: isso fica só em handle_chat_message_insert (antes
--      cada mensagem recebida somava 2).
--    - Tiques não voltam (lido -> entregue) e o status só mexe em mensagens da própria empresa, casando
--      pelo id curto da mensagem (o id "false_<grupo>_<KEY>_<participante>" casava com tudo do
--      participante).
--    - Edição e mensagem apagada não criam mensagem nova (o MessageIngestionService já trata).
--    - Localização, contato e enquete aparecem com texto em vez de balão vazio / sumir.
-- 2. handle_chat_message_insert: mensagem do contato reabre conversa resolvida e tira do arquivo.
-- 3. Fila de envio do chat (message_queue): agendamento a cada minuto, recuperação de itens presos em
--    "processing" e coluna chat_message_id para a fila atualizar exatamente a mensagem do chat.

-- -----------------------------------------------------------------------------
-- Funções auxiliares
-- -----------------------------------------------------------------------------

-- Id curto da mensagem do WhatsApp: "true_5511@c.us_3EB0ABC" e "false_1203@g.us_3EB0ABC_5511@c.us" -> "3EB0ABC".
CREATE OR REPLACE FUNCTION public.wa_message_key(p_id text)
RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_id IS NULL OR p_id = '' THEN NULL
    WHEN p_id ~ '^(true|false)_' AND split_part(p_id, '_', 3) <> '' THEN split_part(p_id, '_', 3)
    ELSE p_id
  END;
$$;

-- A mensagem salva (message_id / zaap_id) é a mensagem com este id do WhatsApp?
CREATE OR REPLACE FUNCTION public.wa_message_matches(p_message_id text, p_zaap_id text, p_target text)
RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_target IS NOT NULL AND p_target <> '' AND (
    p_message_id = p_target
    OR p_zaap_id = p_target
    OR public.wa_message_key(p_message_id) = public.wa_message_key(p_target)
    OR p_message_id = public.wa_message_key(p_target)
    OR p_zaap_id = public.wa_message_key(p_target)
  );
$$;

-- Mesmo telefone? Número inteiro, ou (Brasil) a variante com/sem o 9º dígito no mesmo DDD.
CREATE OR REPLACE FUNCTION public.phones_match(p_a text, p_b text)
RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_a IS NOT NULL AND p_b IS NOT NULL AND (
    regexp_replace(p_a, '\D', '', 'g') = regexp_replace(p_b, '\D', '', 'g')
    OR (
      regexp_replace(p_a, '\D', '', 'g') LIKE '55%'
      AND regexp_replace(p_b, '\D', '', 'g') LIKE '55%'
      AND length(regexp_replace(p_a, '\D', '', 'g')) IN (12, 13)
      AND length(regexp_replace(p_b, '\D', '', 'g')) IN (12, 13)
      AND left(regexp_replace(p_a, '\D', '', 'g'), 4) = left(regexp_replace(p_b, '\D', '', 'g'), 4)
      AND right(regexp_replace(p_a, '\D', '', 'g'), 8) = right(regexp_replace(p_b, '\D', '', 'g'), 8)
    )
  );
$$;

-- Ordem dos tiques: um status só substitui outro "menor".
CREATE OR REPLACE FUNCTION public.chat_status_rank(p_status text)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_status
    WHEN 'pending' THEN 0
    WHEN 'sending' THEN 0
    WHEN 'failed' THEN 1
    WHEN 'sent' THEN 2
    WHEN 'received' THEN 2
    WHEN 'delivered' THEN 3
    WHEN 'read' THEN 4
    ELSE 0
  END;
$$;

-- -----------------------------------------------------------------------------
-- 1. Gatilho de webhook_events
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_webhook_event_for_crm_chat()
RETURNS TRIGGER AS $$
DECLARE
  v_instance_id UUID;
  v_company_id UUID;
  v_lead_id UUID := NULL;
  v_lead_lid TEXT;
  v_conv_id UUID;
  v_body TEXT;
  v_media_url TEXT := NULL;
  v_media_type TEXT := NULL;
  v_msg_type TEXT;
  v_direction TEXT;
  v_operator_id UUID := NULL;
  v_phone TEXT;
  v_lid TEXT;
  v_name TEXT;
  v_status_val TEXT;
  v_target_msg_id TEXT;
  v_reaction_val TEXT;
  v_error_reason TEXT := NULL;
  v_is_group BOOLEAN := false;
  v_group_jid TEXT;
  v_group_digits TEXT;
BEGIN
  IF NEW.classification != 'identified' THEN
    RETURN NEW;
  END IF;

  -- 0. Eventos que não são mensagens de chat
  IF NEW.event_type IN ('group_join', 'group_leave', 'group_participants', 'group_update', 'group_settings', 'group.participant.add', 'group.participant.remove', 'presence', 'presence.update', 'chat.update')
     OR NEW.event_subtype IN ('group_join', 'group_leave', 'join', 'leave')
     OR (NEW.direction = 'system' AND NEW.event_type NOT IN ('system_message', 'message')) THEN
    RETURN NEW;
  END IF;

  -- Edição e mensagem apagada: o MessageIngestionService atualiza a mensagem original.
  IF NEW.event_type IN ('message_edited', 'message_revoked', 'message.edited', 'message.revoked')
     OR NEW.event_subtype IN ('edited', 'revoked') THEN
    RETURN NEW;
  END IF;

  -- Instância e empresa (antes de tudo: reação e status também ficam restritos à empresa)
  IF NEW.instance_id IS NOT NULL THEN
    v_instance_id := NEW.instance_id;
    SELECT company_id INTO v_company_id FROM public.instances WHERE id = v_instance_id LIMIT 1;
  ELSE
    SELECT id, company_id INTO v_instance_id, v_company_id
    FROM public.instances
    WHERE external_instance_id = NEW.external_instance_id
    LIMIT 1;
  END IF;

  IF v_company_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- 1. Reação
  IF NEW.event_type IN ('message.reaction', 'message_reaction', 'reaction', 'reaction_inbound') OR NEW.event_subtype = 'reaction' THEN
    v_target_msg_id := COALESCE(
      NEW.raw_event->>'target_message_id',
      NEW.raw_event->>'targetMessageId',
      NEW.raw_event->'reaction'->>'messageId',
      NEW.raw_event->'reaction'->>'target_message_id',
      NEW.raw_event->>'message_id'
    );
    v_reaction_val := COALESCE(
      NEW.raw_event->>'reaction',
      NEW.raw_event->'reaction'->>'text',
      NEW.raw_event->'reaction'->>'emoji',
      NEW.raw_event->>'emoji',
      NEW.raw_event->>'text'
    );

    IF v_target_msg_id IS NOT NULL THEN
      UPDATE public.chat_messages
      SET reaction = v_reaction_val, updated_at = NOW()
      WHERE company_id = v_company_id
        AND public.wa_message_matches(message_id, zaap_id, v_target_msg_id);
    END IF;
    RETURN NEW;
  END IF;

  -- 2. Status de entrega (tiques)
  IF NEW.event_type IN ('message.status', 'message_status', 'status', 'delivered', 'read', 'ack')
     OR NEW.event_subtype IN ('status', 'delivered', 'read', 'sent', 'failed', 'ack') THEN

    v_target_msg_id := COALESCE(
      NEW.raw_event->>'message_id',
      NEW.raw_event->>'messageId',
      NEW.raw_event->>'id',
      NEW.message_id
    );

    v_status_val := COALESCE(NEW.raw_event->>'status', NEW.raw_event->>'action', NEW.event_subtype, NEW.event_type);

    IF v_status_val ILIKE '%read%' OR v_status_val IN ('READ_ACK', 'played') THEN
      v_status_val := 'read';
    ELSIF v_status_val ILIKE '%delivered%' OR v_status_val = 'DELIVERY_ACK' THEN
      v_status_val := 'delivered';
    ELSIF v_status_val ILIKE '%sent%' OR v_status_val = 'SERVER_ACK' THEN
      v_status_val := 'sent';
    ELSIF v_status_val ILIKE '%failed%' OR v_status_val ILIKE '%error%' THEN
      v_status_val := 'failed';
    ELSE
      -- Status desconhecido: não mexe (antes virava "sent" e apagava o "lido").
      RETURN NEW;
    END IF;

    IF v_status_val = 'failed' THEN
      v_error_reason := COALESCE(
        NEW.raw_event->>'error_message',
        NEW.raw_event->>'error',
        NEW.raw_event->>'reason',
        NEW.raw_event->>'description',
        NEW.processing_error
      );
    END IF;

    IF v_target_msg_id IS NOT NULL THEN
      UPDATE public.chat_messages
      SET
        status = v_status_val,
        error_message = CASE
          WHEN v_status_val = 'failed' AND v_error_reason IS NOT NULL THEN v_error_reason
          ELSE chat_messages.error_message
        END,
        updated_at = NOW()
      WHERE company_id = v_company_id
        AND public.wa_message_matches(message_id, zaap_id, v_target_msg_id)
        AND (
          status IS NULL
          OR (v_status_val = 'failed' AND status IN ('pending', 'sending', 'sent'))
          OR (v_status_val <> 'failed' AND public.chat_status_rank(status) < public.chat_status_rank(v_status_val))
        );
    END IF;
    RETURN NEW;
  END IF;

  -- 3. Conteúdo
  v_body := COALESCE(
    NEW.raw_event->>'text',
    NEW.raw_event->>'body',
    NEW.raw_event->>'message',
    NEW.raw_event->>'caption',
    NEW.raw_event->'message'->>'conversation',
    NEW.raw_event->'message'->'extendedTextMessage'->>'text',
    NEW.raw_event->'message'->'imageMessage'->>'caption',
    NEW.raw_event->'message'->'videoMessage'->>'caption',
    NEW.raw_event->'message'->'documentMessage'->>'caption',
    NEW.raw_event->'body'->>'text',
    NEW.raw_event->'body'->>'caption',
    NEW.raw_event->'body'->>'message',
    NEW.raw_event->'message'->>'text'
  );

  -- Localização, contato e enquete não têm "body": monta um texto legível.
  IF v_body IS NULL OR TRIM(v_body) = '' THEN
    IF NEW.event_type IN ('location', 'location_message') THEN
      v_body := '📍 Localização'
        || COALESCE(': ' || NULLIF(NEW.raw_event->>'name', ''), '')
        || COALESCE(' - ' || NULLIF(NEW.raw_event->>'address', ''), '')
        || CASE WHEN NEW.raw_event->>'latitude' IS NOT NULL
             THEN ' https://maps.google.com/?q=' || (NEW.raw_event->>'latitude') || ',' || (NEW.raw_event->>'longitude')
             ELSE '' END;
    ELSIF NEW.event_type = 'contact_message' THEN
      v_body := '👤 Contato: ' || COALESCE(
        NULLIF(NEW.raw_event->>'contact_name', ''),
        NEW.raw_event->'contacts'->0->>'name',
        NEW.raw_event->>'contact_phone',
        'compartilhado'
      ) || COALESCE(' (' || NULLIF(COALESCE(NEW.raw_event->>'contact_phone', NEW.raw_event->'contacts'->0->>'phone'), '') || ')', '');
    ELSIF NEW.event_type = 'poll_message' THEN
      v_body := '📊 Enquete: ' || COALESCE(NULLIF(NEW.raw_event->>'name', ''), 'sem título');
    END IF;
  END IF;

  v_media_url := COALESCE(
    NEW.raw_event->>'media_url',
    NEW.raw_event->>'mediaUrl',
    NEW.raw_event->>'url',
    NEW.raw_event->>'image',
    NEW.raw_event->>'audio',
    NEW.raw_event->>'video',
    NEW.raw_event->>'document',
    NEW.raw_event->>'file_url',
    NEW.raw_event->>'fileUrl',
    NEW.raw_event->>'stickerUrl',
    NEW.raw_event->>'sticker_url',
    NEW.raw_event->>'link',
    NEW.raw_event->'body'->>'mediaUrl',
    NEW.raw_event->'body'->>'media_url',
    NEW.raw_event->'body'->>'url',
    NEW.raw_event->'body'->>'imageUrl',
    NEW.raw_event->'body'->>'audioUrl',
    NEW.raw_event->'body'->>'videoUrl',
    NEW.raw_event->'body'->>'documentUrl',
    NEW.raw_event->'media'->>'url',
    NEW.raw_event->'file'->>'url'
  );

  v_media_type := COALESCE(
    NEW.raw_event->>'media_type',
    NEW.raw_event->>'mediaType',
    NEW.raw_event->>'mimetype',
    NEW.raw_event->>'mime_type',
    NEW.raw_event->>'contentType',
    CASE
      WHEN NEW.event_type IN ('image_message', 'image') THEN 'image'
      WHEN NEW.event_type IN ('audio_message', 'audio', 'voice') THEN 'audio'
      WHEN NEW.event_type IN ('video_message', 'video') THEN 'video'
      WHEN NEW.event_type IN ('document_message', 'document') THEN 'document'
      WHEN NEW.event_type IN ('sticker_message', 'sticker') THEN 'sticker'
      WHEN v_media_url IS NOT NULL THEN 'image'
      ELSE NULL
    END
  );

  IF (v_body IS NULL OR TRIM(v_body) = '') AND v_media_url IS NULL THEN
    RETURN NEW;
  END IF;

  -- 4. Deduplicação: mesma mensagem na mesma empresa e instância (duas instâncias no mesmo grupo
  --    recebem a mensagem cada uma na sua conversa).
  IF NEW.message_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.chat_messages m
    JOIN public.chat_conversations c ON c.id = m.conversation_id
    WHERE m.company_id = v_company_id
      AND m.message_id = NEW.message_id
      AND c.instance_id IS NOT DISTINCT FROM v_instance_id
  ) THEN
    IF v_media_url IS NOT NULL OR v_media_type IS NOT NULL THEN
      UPDATE public.chat_messages m
      SET
        media_url = COALESCE(m.media_url, v_media_url),
        media_type = COALESCE(m.media_type, v_media_type),
        message_type = CASE
          WHEN (m.message_type = 'text' OR m.message_type IS NULL) AND v_media_type IS NOT NULL THEN v_media_type
          ELSE m.message_type
        END,
        body = CASE
          WHEN NULLIF(TRIM(m.body), '') IS NULL AND NULLIF(TRIM(v_body), '') IS NOT NULL THEN v_body
          ELSE m.body
        END,
        updated_at = NOW()
      FROM public.chat_conversations c
      WHERE c.id = m.conversation_id
        AND m.company_id = v_company_id
        AND m.message_id = NEW.message_id
        AND c.instance_id IS NOT DISTINCT FROM v_instance_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.direction = 'outbound' THEN
    v_direction := 'outbound';
  ELSIF NEW.direction = 'system' THEN
    v_direction := 'system';
  ELSE
    v_direction := 'inbound';
  END IF;

  -- 5. Conversa
  v_group_jid := CASE
    WHEN NEW.chat_jid LIKE '%@g.us' THEN NEW.chat_jid
    WHEN NEW.raw_event->>'group_id' LIKE '%@g.us' THEN NEW.raw_event->>'group_id'
    ELSE NULL
  END;
  v_is_group := v_group_jid IS NOT NULL OR NEW.chat_type = 'group';

  IF v_is_group THEN
    -- 5a. Grupo: uma conversa por grupo e instância, sem lead; o participante é só o remetente.
    v_group_jid := COALESCE(v_group_jid, NEW.chat_jid, NEW.raw_event->>'group_id');
    IF v_group_jid IS NULL THEN
      RETURN NEW;
    END IF;
    v_group_digits := regexp_replace(split_part(v_group_jid, '@', 1), '\D', '', 'g');

    SELECT c.id INTO v_conv_id
    FROM public.chat_conversations c
    LEFT JOIN public.leads l ON l.id = c.lead_id
    WHERE c.company_id = v_company_id
      AND c.instance_id IS NOT DISTINCT FROM v_instance_id
      AND (
        c.contact_phone IN (v_group_jid, v_group_digits)
        OR l.phone IN (v_group_jid, v_group_digits)
      )
    ORDER BY c.updated_at DESC
    LIMIT 1;

    IF v_conv_id IS NULL THEN
      v_name := COALESCE(
        NULLIF(NEW.raw_event->>'group_name', ''),
        (SELECT gc.name FROM public.group_campaigns gc WHERE gc.group_jid = v_group_jid LIMIT 1),
        NULLIF(NEW.chat_name, ''),
        'Grupo ' || v_group_digits
      );
      INSERT INTO public.chat_conversations (
        company_id, lead_id, instance_id, status, contact_phone, contact_name,
        last_message_at, unread_count, created_at, updated_at
      ) VALUES (
        v_company_id, NULL, v_instance_id, 'open', v_group_jid, v_name,
        COALESCE(NEW.event_timestamp, NOW()), 0, NOW(), NOW()
      )
      RETURNING id INTO v_conv_id;
    END IF;
  ELSE
    -- 5b. Conversa privada
    v_lid := COALESCE(
      NULLIF(NEW.sender_lid, ''),
      CASE WHEN NEW.chat_jid LIKE '%@lid' THEN NEW.chat_jid END
    );
    -- LID nunca é telefone.
    v_phone := NULLIF(regexp_replace(COALESCE(
      NULLIF(NEW.sender_phone, ''),
      CASE WHEN NEW.chat_jid IS NOT NULL AND NEW.chat_jid NOT LIKE '%@lid' THEN split_part(NEW.chat_jid, '@', 1) END,
      ''
    ), '\D', '', 'g'), '');
    IF v_phone IS NOT NULL AND length(v_phone) < 8 THEN
      v_phone := NULL;
    END IF;

    v_name := COALESCE(
      CASE WHEN v_direction = 'inbound' THEN NULLIF(NEW.sender_name, '') END,
      CASE WHEN v_direction = 'inbound' THEN NULLIF(NEW.raw_event->>'pushName', '') END,
      CASE WHEN NEW.chat_name IS NOT NULL AND NEW.chat_name NOT LIKE '%@%' THEN NULLIF(NEW.chat_name, '') END,
      v_phone,
      v_lid
    );

    -- Lead: primeiro pelo LID, depois pelo telefone (número inteiro), só da própria empresa.
    IF v_lid IS NOT NULL THEN
      SELECT id, lid INTO v_lead_id, v_lead_lid
      FROM public.leads
      WHERE company_id = v_company_id
        AND lid IN (v_lid, split_part(v_lid, '@', 1))
      ORDER BY created_at DESC
      LIMIT 1;
    END IF;

    IF v_lead_id IS NULL AND v_phone IS NOT NULL THEN
      SELECT id, lid INTO v_lead_id, v_lead_lid
      FROM public.leads
      WHERE company_id = v_company_id
        AND public.phones_match(phone, v_phone)
      ORDER BY (regexp_replace(phone, '\D', '', 'g') = v_phone) DESC, created_at DESC
      LIMIT 1;
    END IF;

    -- Guarda o LID no lead para as próximas mensagens que chegarem só com o LID.
    IF v_lead_id IS NOT NULL AND v_lid IS NOT NULL AND v_lead_lid IS NULL THEN
      UPDATE public.leads SET lid = v_lid, updated_at = NOW() WHERE id = v_lead_id;
    END IF;

    IF v_instance_id IS NOT NULL THEN
      IF v_lead_id IS NOT NULL THEN
        SELECT id INTO v_conv_id
        FROM public.chat_conversations
        WHERE company_id = v_company_id
          AND instance_id = v_instance_id
          AND lead_id = v_lead_id
        ORDER BY updated_at DESC
        LIMIT 1;
      END IF;

      -- Conversa sem lead (criada por fluxo, ou pelo LID antes de saber o telefone)
      IF v_conv_id IS NULL AND (v_phone IS NOT NULL OR v_lid IS NOT NULL) THEN
        SELECT c.id INTO v_conv_id
        FROM public.chat_conversations c
        WHERE c.company_id = v_company_id
          AND c.instance_id = v_instance_id
          AND c.contact_phone NOT LIKE '%@g.us'
          AND (c.lead_id IS NULL OR c.lead_id = v_lead_id)
          AND (
            (v_phone IS NOT NULL AND public.phones_match(split_part(c.contact_phone, '@', 1), v_phone))
            OR (v_lid IS NOT NULL AND c.contact_phone IN (v_lid, split_part(v_lid, '@', 1)))
          )
        ORDER BY c.updated_at DESC
        LIMIT 1;
      END IF;
    END IF;

    IF v_conv_id IS NULL THEN
      IF v_lead_id IS NULL AND v_phone IS NOT NULL THEN
        INSERT INTO public.leads (company_id, user_id, name, phone, lid, status, created_at, updated_at)
        VALUES (v_company_id, NEW.user_id, v_name, v_phone, v_lid, 'lead', NOW(), NOW())
        ON CONFLICT (company_id, phone) DO UPDATE
        SET updated_at = NOW(),
            name = COALESCE(leads.name, EXCLUDED.name),
            lid = COALESCE(leads.lid, EXCLUDED.lid)
        RETURNING id INTO v_lead_id;
      END IF;

      IF v_lead_id IS NOT NULL THEN
        INSERT INTO public.chat_conversations (
          company_id, lead_id, instance_id, status, contact_phone, contact_name,
          last_message_at, unread_count, created_at, updated_at
        ) VALUES (
          v_company_id, v_lead_id, v_instance_id, 'open', COALESCE(v_phone, v_lid), v_name,
          COALESCE(NEW.event_timestamp, NOW()), 0, NOW(), NOW()
        )
        ON CONFLICT (company_id, lead_id, instance_id)
        DO UPDATE SET updated_at = NOW()
        RETURNING id INTO v_conv_id;
      ELSE
        -- Só o LID (telefone ainda desconhecido): conversa sem lead, encontrada depois pelo LID.
        INSERT INTO public.chat_conversations (
          company_id, lead_id, instance_id, status, contact_phone, contact_name,
          last_message_at, unread_count, created_at, updated_at
        ) VALUES (
          v_company_id, NULL, v_instance_id, 'open', v_lid, v_name,
          COALESCE(NEW.event_timestamp, NOW()), 0, NOW(), NOW()
        )
        RETURNING id INTO v_conv_id;
      END IF;
    ELSE
      UPDATE public.chat_conversations
      SET
        lead_id = COALESCE(chat_conversations.lead_id, v_lead_id),
        -- Conversa aberta pelo LID ganha o telefone quando ele aparece.
        contact_phone = CASE
          WHEN v_phone IS NOT NULL AND (chat_conversations.contact_phone IS NULL OR chat_conversations.contact_phone LIKE '%@lid')
            THEN v_phone
          ELSE chat_conversations.contact_phone
        END,
        updated_at = NOW()
      WHERE id = v_conv_id;
    END IF;
  END IF;

  -- 6. Mensagem (prévia, "não lidas" e reabertura ficam em handle_chat_message_insert)
  v_msg_type := CASE
    WHEN NEW.event_type IN ('image_message', 'image') OR v_media_type = 'image' THEN 'image'
    WHEN NEW.event_type IN ('audio_message', 'audio', 'voice') OR v_media_type = 'audio' THEN 'audio'
    WHEN NEW.event_type IN ('video_message', 'video') OR v_media_type = 'video' THEN 'video'
    WHEN NEW.event_type IN ('document_message', 'document') OR v_media_type = 'document' THEN 'document'
    WHEN NEW.event_type IN ('sticker_message', 'sticker') OR v_media_type = 'sticker' THEN 'sticker'
    ELSE 'text'
  END;

  IF v_direction = 'outbound' THEN
    SELECT user_id INTO v_operator_id FROM public.instances WHERE id = v_instance_id LIMIT 1;
  END IF;

  INSERT INTO public.chat_messages (
    conversation_id, company_id, sender_type, sender_id, message_type, body, media_url, media_type,
    status, is_internal, zaap_id, message_id, created_at, updated_at
  ) VALUES (
    v_conv_id,
    v_company_id,
    CASE WHEN v_direction = 'outbound' THEN 'operator' WHEN v_direction = 'system' THEN 'system' ELSE 'lead' END,
    CASE WHEN v_direction = 'outbound' THEN v_operator_id ELSE v_lead_id END,
    v_msg_type,
    v_body,
    v_media_url,
    v_media_type,
    CASE WHEN v_direction = 'inbound' THEN 'received' ELSE 'sent' END,
    false,
    COALESCE(NEW.raw_event->>'zaap_id', NEW.raw_event->>'id', NEW.message_id),
    COALESCE(NEW.message_id, NEW.raw_event->>'id', NEW.raw_event->>'message_id'),
    COALESCE(NEW.event_timestamp, NOW()),
    NOW()
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- -----------------------------------------------------------------------------
-- 2. Prévia, não lidas e reabertura: um lugar só
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_chat_message_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE public.chat_conversations
  SET
    last_message_preview = CASE
      WHEN last_message_at IS NOT NULL AND NEW.created_at < last_message_at THEN last_message_preview
      WHEN NEW.is_internal THEN '[Nota Interna] ' || COALESCE(NEW.body, '[Mídia]')
      ELSE LEFT(COALESCE(NULLIF(NEW.body, ''), '[' || COALESCE(NEW.media_type, NEW.message_type, 'Mídia') || ']'), 100)
    END,
    last_message_at = GREATEST(COALESCE(last_message_at, NEW.created_at), NEW.created_at),
    unread_count = CASE WHEN NEW.sender_type = 'lead' THEN unread_count + 1 ELSE unread_count END,
    waiting_since = CASE
      WHEN NEW.sender_type = 'lead' AND waiting_since IS NULL THEN NEW.created_at
      WHEN NEW.sender_type = 'operator' AND NOT COALESCE(NEW.is_internal, false) THEN NULL
      ELSE waiting_since
    END,
    -- Contato respondeu: conversa resolvida volta a ficar aberta e sai do arquivo.
    status = CASE WHEN NEW.sender_type = 'lead' AND status = 'resolved' THEN 'open' ELSE status END,
    is_archived = CASE WHEN NEW.sender_type = 'lead' THEN false ELSE is_archived END,
    archived_at = CASE WHEN NEW.sender_type = 'lead' THEN NULL ELSE archived_at END,
    archived_by = CASE WHEN NEW.sender_type = 'lead' THEN NULL ELSE archived_by END
  WHERE id = NEW.conversation_id;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- -----------------------------------------------------------------------------
-- 3. Fila de envio do chat
-- -----------------------------------------------------------------------------
ALTER TABLE public.message_queue ADD COLUMN IF NOT EXISTS chat_message_id uuid;
ALTER TABLE public.message_queue ADD COLUMN IF NOT EXISTS processing_started_at timestamptz;

-- Marca quando o item entrou em "processing" (a função process_message_queue_batch não grava hora).
CREATE OR REPLACE FUNCTION public.message_queue_mark_processing()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'processing' AND (OLD.status IS DISTINCT FROM 'processing') THEN
    NEW.processing_started_at := now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_message_queue_mark_processing ON public.message_queue;
CREATE TRIGGER trg_message_queue_mark_processing
  BEFORE UPDATE ON public.message_queue
  FOR EACH ROW EXECUTE FUNCTION public.message_queue_mark_processing();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'queue-worker') THEN
    PERFORM cron.unschedule('queue-worker');
  END IF;
END $$;

-- A cada minuto: devolve à fila o que ficou preso em "processing" (worker caiu no meio) e chama o
-- worker, que antes só rodava quando alguém mandava outra mensagem pelo chat.
SELECT cron.schedule(
  'queue-worker',
  '* * * * *',
  $$
    UPDATE public.message_queue
    SET status = 'pending', scheduled_at = now()
    WHERE status = 'processing'
      AND COALESCE(processing_started_at, created_at) < now() - interval '10 minutes';

    SELECT net.http_post(
      url     := 'https://qualify-supabase.d2x.site/functions/v1/queue-worker',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body    := '{}'::jsonb
    );
  $$
);

NOTIFY pgrst, 'reload schema';
