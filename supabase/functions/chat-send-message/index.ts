import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { sendWhatsAppMessage, StandardizedPayload } from "../_shared/whatsapp-client.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // 1. Validate Authentication JWT
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Missing authorization header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const token = authHeader.replace("Bearer ", "");
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authClient = createClient(supabaseUrl, supabaseServiceKey);
    const { data: { user }, error: userError } = await authClient.auth.getUser(token);

    if (userError || !user) {
      return new Response(
        JSON.stringify({ error: "Invalid or expired token" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 2. Parse request body
    const { conversationId, body: rawBody, mediaUrl, mediaType, isInternal = false } = await req.json();
    // Sem espaços nas pontas: a cópia que o WhatsApp devolve chega assim e é comparada com este texto.
    const body = typeof rawBody === "string" ? rawBody.trim() : rawBody;

    if (!conversationId) {
      return new Response(
        JSON.stringify({ error: "Missing required fields: conversationId" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceKey);

    // 3. Fetch conversation and check permissions (company membership)
    const { data: conv, error: convErr } = await adminClient
      .from("chat_conversations")
      .select("id, company_id, lead_id, instance_id, contact_phone")
      .eq("id", conversationId)
      .single();

    if (convErr || !conv) {
      return new Response(
        JSON.stringify({ error: "Conversation not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Check if the user is active in the conversation's company
    let hasAccess = false;
    const { data: membership } = await adminClient
      .from("company_members")
      .select("id")
      .eq("company_id", conv.company_id)
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (membership) {
      hasAccess = true;
    } else {
      const { data: profile } = await adminClient
        .from("profiles")
        .select("is_superadmin")
        .eq("id", user.id)
        .maybeSingle();
      if (profile?.is_superadmin) hasAccess = true;
    }

    if (!hasAccess) {
      return new Response(
        JSON.stringify({ error: "Forbidden: user is not an active member of this company" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 4. Handle internal note (database-only insert)
    if (isInternal) {
      const { data: noteMsg, error: noteErr } = await adminClient
        .from("chat_messages")
        .insert({
          company_id: conv.company_id,
          conversation_id: conversationId,
          sender_type: "operator",
          sender_id: user.id,
          message_type: mediaUrl ? (mediaType || "image") : "text",
          body,
          media_url: mediaUrl || null,
          media_type: mediaType || null,
          is_internal: true,
          status: "read",
        })
        .select()
        .single();

      if (noteErr) {
        throw new Error(`Failed to insert internal note: ${noteErr.message}`);
      }

      await adminClient
        .from("chat_conversations")
        .update({
          last_message_preview: `[Nota Interna] ${body || (mediaUrl ? "[Mídia]" : "")}`,
          last_message_at: noteMsg.created_at,
          updated_at: noteMsg.created_at,
        })
        .eq("id", conversationId);

      return new Response(
        JSON.stringify({ success: true, message: noteMsg }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 5. Handle WhatsApp send (Outbound Message)
    // Fetch instance details
    const { data: inst, error: instErr } = await adminClient
      .from("instances")
      .select("id, name, phone, provider, external_instance_id, external_instance_token")
      .eq("id", conv.instance_id)
      .single();

    if (instErr || !inst?.external_instance_id) {
      return new Response(
        JSON.stringify({ error: "Instance configuration or credentials not found (Missing ID)" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (inst.provider?.toLowerCase() !== 'waha' && !inst?.external_instance_token) {
      return new Response(
        JSON.stringify({ error: "Instance configuration or credentials not found (Missing Token)" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Fetch lead details or fallback to conversation phone
    let targetPhone = "";
    let targetLeadId = conv.lead_id || null;

    const isGroupConv = Boolean(
      conv.is_group ||
      conv.contact_phone?.includes("@g.us") ||
      conv.contact_phone?.includes("-group") ||
      conv.contact_phone?.replace(/\D/g, "").startsWith("1203") ||
      (conv.contact_phone && conv.contact_phone.replace(/\D/g, "").length > 15)
    );

    if (isGroupConv) {
      // Em conversas de grupo, sempre enviar para o JID do grupo com @g.us
      const cleanDigits = (conv.contact_phone || "").replace("@g.us", "").replace("-group", "").replace(/\D/g, "");
      targetPhone = `${cleanDigits}@g.us`;
    } else {
      if (conv.lead_id) {
        const { data: lead } = await adminClient
          .from("leads")
          .select("id, phone, name")
          .eq("id", conv.lead_id)
          .maybeSingle();

        if (lead?.phone) {
          targetPhone = lead.phone;
          targetLeadId = lead.id;
        }
      }

      if (!targetPhone && conv.contact_phone) {
        targetPhone = conv.contact_phone;
      }

      if (targetPhone && targetPhone.endsWith("@lid")) {
        // Contato conhecido só pelo LID: o WhatsApp entrega pelo endereço @lid (os dígitos do LID não são telefone).
      } else if (targetPhone) {
        // Mensagem normal individual: apenas dígitos limpos, NUNCA @c.us nem prefixo @
        targetPhone = targetPhone.replace("@s.whatsapp.net", "").replace("@c.us", "").replace("-group", "").replace("@g.us", "").replace(/\D/g, "");
      }
    }

    if (!targetPhone) {
      return new Response(
        JSON.stringify({ error: "Lead details or contact phone not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 5. Primeiro a mensagem do chat (pendente), depois o item da fila apontando para ela: a fila
    //    atualiza exatamente esta mensagem (chat_message_id) e um erro aqui não deixa item órfão na
    //    fila sendo enviado sem aparecer no chat.
    const { data: outboundMsg, error: outErr } = await adminClient
      .from("chat_messages")
      .insert({
        company_id: conv.company_id,
        conversation_id: conversationId,
        sender_type: "operator",
        sender_id: user.id,
        message_type: mediaUrl ? (mediaType || "image") : "text",
        body,
        media_url: mediaUrl || null,
        media_type: mediaType || null,
        is_internal: false,
        status: "pending",
      })
      .select()
      .single();

    if (outErr || !outboundMsg) {
      throw new Error(`Failed to persist pending message to database: ${outErr?.message}`);
    }

    const { data: queueItem, error: queueErr } = await adminClient
      .from("message_queue")
      .insert({
        company_id: conv.company_id,
        instance_id: conv.instance_id,
        phone: targetPhone,
        message_type: mediaUrl ? (mediaType || "image") : "text",
        body,
        media_url: mediaUrl || null,
        media_type: mediaType || null,
        source_type: "chat",
        conversation_id: conversationId,
        chat_message_id: outboundMsg.id,
        lead_id: targetLeadId,
        priority: 100, // Chat priority
        status: "pending",
      })
      .select("id")
      .single();

    if (queueErr || !queueItem) {
      await adminClient
        .from("chat_messages")
        .update({ status: "failed", error_message: `Não entrou na fila de envio: ${queueErr?.message || "erro desconhecido"}` })
        .eq("id", outboundMsg.id);
      throw new Error(`Failed to queue message: ${queueErr?.message}`);
    }

    // 6. Chama o worker na hora (o agendamento de 1 minuto cobre falhas e novas tentativas).
    const workerUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/queue-worker`;
    const workerCall = fetch(workerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${supabaseServiceKey}` },
      body: "{}",
    }).catch(err => console.error("Failed to trigger worker:", err));
    // Mantém a função viva até o worker ser chamado (sem isso a chamada pode ser cortada).
    (globalThis as any).EdgeRuntime?.waitUntil?.(workerCall);

    return new Response(
      JSON.stringify({ success: true, message: outboundMsg }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );


  } catch (error: any) {
    console.error("Error sending message:", error);
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
