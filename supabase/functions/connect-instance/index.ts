import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callWhatsAppProvider } from "../_shared/n8n-router.ts";
import { triggerSystemWebhook } from "../_shared/system-webhook.ts";
import { statusSource, unlinkInstanceSession } from "../_shared/instance-session.ts";
import { deleteWahaSession, isDirectWahaConfigured } from "../_shared/waha-direct.ts";
import { prepareSessionForConnect } from "../_shared/waha-cleanup.ts";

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

    // renew: "Gerar Novo QR" da mesma tentativa. Sem ele, a conexão começa sempre numa sessão nova.
    const { instanceId, method, phone, renew } = await req.json();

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
      .select("id, name, phone, provider, status, user_id, external_instance_id, external_instance_token, company_id, transport")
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
        // Membro da empresa DONA da instância (antes valia ser membro de qualquer empresa).
        .eq("company_id", (instance as any).company_id ?? "00000000-0000-0000-0000-000000000000")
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

    let resolvedId = instance.external_instance_id || "";
    let resolvedToken = instance.external_instance_token || "";
    if (method !== "disconnect") {
      // Nunca reconecta na sessão anterior: ela é apagada no WAHA e a conexão começa numa nova.
      const linkedId = await prepareSessionForConnect(adminClient, instance, renew === true);
      if (linkedId !== resolvedId) resolvedToken = "";
      resolvedId = linkedId;
    }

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

      // 2. Garante que a sessão saiu do WAHA (pelo n8n ela às vezes ficava lá, em FAILED). Se não saiu,
      // mantém o vínculo e avisa: desvincular deixaria uma sessão viva sem ninguém para apagá-la.
      if (resolvedId && isDirectWahaConfigured()) {
        const removed = await deleteWahaSession(resolvedId, { action: "instance.disconnect", instanceId, userId: instance.user_id });
        if (!removed) {
          return new Response(
            JSON.stringify({ success: false, error: "O WAHA não apagou a sessão. Tente desconectar de novo em alguns instantes." }),
            { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        disconnectWarning = null;
      }

      // 3. Desvincula: a próxima conexão cria uma sessão nova (ver _shared/waha-cleanup.ts).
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

    // Grava o vínculo com a sessão aqui mesmo (antes só a tela gravava: se a aba fechasse no meio, a
    // instância ficava "aguardando conexão" para sempre e os eventos da sessão eram descartados).
    try {
      const norm = Array.isArray(data) ? (data[0] || {}) : (data || {});
      const instData = norm.instance || norm;
      const newId = instData?.id || norm.id_instance || norm.instance_id || norm.session_id || null;
      const newToken = instData?.token || norm.token_instance || norm.instance_token || null;
      const stateStr = String(norm.status || norm.state || "").toUpperCase();
      const alreadyConnected = norm.connected === true || stateStr === "WORKING" || stateStr === "CONNECTED";
      const updates: Record<string, unknown> = {};
      if (typeof newId === "string" && newId && newId !== resolvedId) updates.external_instance_id = newId;
      if (typeof newToken === "string" && newToken && newToken !== resolvedToken) updates.external_instance_token = newToken;
      if (alreadyConnected && instance.status !== "connected") {
        updates.status = "connected";
        updates.status_source = statusSource("connect-instance");
      }
      if (Object.keys(updates).length > 0) {
        const { error: linkErr } = await adminClient.from("instances").update(updates).eq("id", instanceId);
        if (linkErr) console.warn("[connect-instance] Falha ao gravar o vínculo da sessão:", linkErr.message);
        // O n8n cria outra sessão a cada QR: a anterior é apagada, sem atrasar a entrega do QR.
        else if (resolvedId && isDirectWahaConfigured() && String(updates.external_instance_id || "").startsWith("session_")) {
          const removal = deleteWahaSession(resolvedId, { action: "instance.discard", instanceId, userId: instance.user_id });
          (globalThis as any).EdgeRuntime?.waitUntil?.(removal);
        }
      }
    } catch (linkErr: any) {
      console.warn("[connect-instance] Falha ao ler o vínculo da sessão:", linkErr?.message || linkErr);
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
