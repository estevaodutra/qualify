import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callWhatsAppProvider } from "../_shared/n8n-router.ts";
import { triggerSystemWebhook } from "../_shared/system-webhook.ts";
import { statusSource, unlinkInstanceSession } from "../_shared/instance-session.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Validate JWT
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

    const { instanceId, method, phone } = await req.json();

    if (!instanceId || !method) {
      return new Response(
        JSON.stringify({ error: "Missing required fields: instanceId, method" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Fetch instance credentials
    const adminClient = createClient(supabaseUrl, supabaseServiceKey);
    const { data: instance, error: instanceError } = await adminClient
      .from("instances")
      .select("id, name, phone, provider, status, user_id, external_instance_id, external_instance_token")
      .eq("id", instanceId)
      .single();

    if (instanceError || !instance) {
      return new Response(
        JSON.stringify({ error: "Instance not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Check permissions
    if (instance.user_id !== user.id) {
      let hasAccess = false;
      const { data: membership } = await adminClient
        .from("company_members")
        .select("id")
        .eq("user_id", user.id)
        .eq("is_active", true)
        .limit(1);

      if (membership && membership.length > 0) {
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
          JSON.stringify({ error: "Unauthorized access to instance" }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    const { external_instance_id: id, external_instance_token: token_val } = instance;
    const resolvedId = id || "";
    const resolvedToken = token_val || "";

    let providerResponse;
    
    if (method === "disconnect") {
      console.log(`[connect-instance] Disconnecting session ${resolvedId}`);

      // 1. Avisa o WAHA primeiro, enquanto o id da sessão ainda está gravado (o roteador lê o id do banco).
      let disconnectWarning: string | null = null;
      try {
        const disconnectResponse = await callWhatsAppProvider(
          resolvedId,
          resolvedToken,
          "/disconnect",
          "POST",
          null,
          {},
          instanceId
        );
        if (!disconnectResponse.ok) {
          disconnectWarning = "Provider session already stopped or disconnected";
          console.warn(`[connect-instance] WAHA disconnect returned HTTP ${disconnectResponse.status}`);
        }
      } catch (providerErr: any) {
        console.error("WAHA disconnect request failed:", providerErr);
        disconnectWarning = "WAHA disconnect failed, but unlinked in database";
      }

      // 2. Desvincula: o WAHA apaga a sessão ao desconectar, então a próxima conexão cria uma nova
      // (ver _shared/instance-session.ts).
      const { error: dbError } = await unlinkInstanceSession(adminClient, instanceId, { status_source: statusSource("manual-disconnect") });
      if (!dbError) {
        await triggerSystemWebhook(adminClient, "instance.disconnected", {
          id: instanceId,
          name: instance.name,
          phone: instance.phone,
          provider: instance.provider || "waha",
          user_id: instance.user_id
        });
      }

      return new Response(
        JSON.stringify({ success: !dbError, unlinked: !dbError, ...(disconnectWarning ? { warning: disconnectWarning } : {}) }),
        { status: dbError ? 500 : 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } else if (method === "phone") {
      const cleanPhone = phone?.replace(/\D/g, "");
      console.log(`[connect-instance] Generating pairing code for ${cleanPhone}`);
      providerResponse = await callWhatsAppProvider(
        resolvedId,
        resolvedToken,
        "/pairing-code",
        "POST",
        { phone: cleanPhone },
        {},
        instanceId
      );
    } else {
      console.log(`[connect-instance] Generating QR code image`);
      providerResponse = await callWhatsAppProvider(
        resolvedId,
        resolvedToken,
        "/qr-code/image",
        "GET",
        null,
        {},
        instanceId
      );
    }

    const responseText = await providerResponse.text();
    let data = null;
    try {
      data = responseText ? JSON.parse(responseText) : null;
    } catch (e) {
      console.error("Failed to parse WAHA response as JSON:", responseText);
    }

    if (!providerResponse.ok) {
      console.error(`[connect-instance] WAHA Error (HTTP ${providerResponse.status}):`, data || responseText);
      return new Response(
        JSON.stringify({ error: "WAHA request failed", details: data || responseText }),
        { status: providerResponse.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify(data),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    console.error("connect-instance error:", err.message);
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
