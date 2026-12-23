import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getInstanceStatus, registerProviderWebhooks } from "../_shared/whatsapp-client.ts";
import { shouldUnlinkSession, statusSource } from "../_shared/instance-session.ts";
import { confirmDisconnection, discardInstanceSession, relinkLiveSessions } from "../_shared/waha-cleanup.ts";
import { triggerSystemWebhook } from "../_shared/system-webhook.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};



Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let instanceIdsToRefresh: string[] = [];
    let relinked = 0;
    if (req.method === "POST") {
      try {
        const body = await req.json();
        if (body && body.instances && Array.isArray(body.instances)) {
          instanceIdsToRefresh = body.instances.map((i: any) => i.id);
        }
      } catch (e) {
        console.log("No valid JSON body, assuming cron or full refresh");
      }
    }

    // Rodada geral (cron): recupera instâncias marcadas como desconectadas cuja sessão segue conectada.
    if (instanceIdsToRefresh.length === 0) {
      try {
        relinked = await relinkLiveSessions(supabase);
      } catch (err: any) {
        console.warn("[status-refresh] Falha ao religar sessões:", err?.message || err);
      }
    }

    // Fetch all instances that have external credentials
    let query = supabase
      .from("instances")
      .select("id, name, phone, status, provider, external_instance_id, external_instance_token, user_id, payment_status, expiration_date")
      .not("external_instance_id", "is", null);

    if (instanceIdsToRefresh.length > 0) {
      query = query.in("id", instanceIdsToRefresh);
    }

    const { data: instances, error: fetchError } = await query;

    if (fetchError) {
      console.error("Error fetching instances:", fetchError);
      return new Response(
        JSON.stringify({ success: false, error: "Failed to fetch instances" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!instances || instances.length === 0) {
      console.log("No instances with external credentials found");
      return new Response(
        JSON.stringify({ success: true, message: "No instances to refresh", updated: 0 }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    console.log(`Found ${instances.length} instances to refresh`);

    // Fetch status directly from WAHA for each instance
    const results = [];
    const isManualRequest = instanceIdsToRefresh.length > 0;
    const source = statusSource(isManualRequest ? "refresh-manual" : "cron-refresh");

    for (const inst of instances) {
      try {
        // Sempre pela URL de webhook da conta, a mesma do botão "Atualizar status". Antes o cron
        // (a cada 5 min) consultava o n8n central, que podia não reconhecer a sessão e derrubava
        // a instância mesmo com o WhatsApp conectado.
        const providerStatus = await getInstanceStatus(inst, true);
        if (providerStatus.status === "disconnected" && inst.status !== "disconnected") {
          const confirmed = await confirmDisconnection(inst, providerStatus.state);
          providerStatus.status = confirmed.status;
          providerStatus.state = confirmed.state;
        }
        if (providerStatus.status === null) {
          console.log(`[status-refresh] ${inst.name}: resposta sem estado conclusivo (${providerStatus.state || "vazio"}); status mantido.`);
        }
        results.push({
          id: inst.external_instance_id,
          status: providerStatus.status ?? inst.status,
          paymentStatus: providerStatus.paymentStatus || "ACTIVE",
          due: providerStatus.due || null, // sem vencimento falso "hoje + 30 dias" a cada 5 min
          returnedId: providerStatus.returnedId,
          returnedToken: providerStatus.returnedToken,
          phone: providerStatus.phone || null,
          state: providerStatus.state || null,
        });
      } catch (err: any) {
        console.warn(`[status-refresh] Network/timeout check for ${inst.name}:`, err.message);
        // Do NOT disconnect instance on temporary network or timeout errors
        results.push({
          id: inst.external_instance_id,
          status: inst.status,
          paymentStatus: inst.payment_status || "ACTIVE",
          due: inst.expiration_date || null,
          phone: inst.phone || null
        });
      }
    }

    console.log(`WAHA status check returned ${results.length} results`);

    let updatedCount = 0;

    for (const result of results) {
      if (!result.id) continue;

      // Match by external instance ID
      const instance = instances.find((i) => i.external_instance_id === result.id);
      if (!instance) continue;

      const newStatus = result.status;
      const previousStatus = instance.status;

      const updates: Record<string, any> = {};

      if (newStatus !== previousStatus) {
        updates.status = newStatus;
        updates.status_source = source;
      }
      // Só grava o que mudou: antes regravava pagamento/vencimento de todas as instâncias a cada
      // rodada, gerando um UPDATE (e recarga da tela de Instâncias) a cada 5 minutos.
      if (result.paymentStatus && result.paymentStatus !== (instance as any).payment_status) {
        updates.payment_status = result.paymentStatus;
      }
      if (result.due && (!(instance as any).expiration_date || new Date(result.due).getTime() !== new Date((instance as any).expiration_date).getTime())) {
        updates.expiration_date = new Date(result.due).toISOString();
      }
      const effectivePhone = result.phone || instance.phone;
      if (result.phone && result.phone !== instance.phone) {
        updates.phone = result.phone;
      }

      // Sessão que caiu de verdade é desvinculada: o WAHA apaga a sessão e a reconexão precisa
      // criar uma nova (ver _shared/instance-session.ts). Erros de rede mantêm o status anterior
      // e nunca desvinculam.
      const unlink = newStatus === "disconnected" && shouldUnlinkSession(previousStatus, (result as any).state);

      if (!unlink && Object.keys(updates).length === 0) continue;

      const { error: updateError } = unlink
        ? await discardInstanceSession(supabase, instance, updates)
        : await supabase
            .from("instances")
            .update(updates)
            .eq("id", instance.id);

      if (updateError) {
        console.error(`Error updating instance ${instance.id}:`, updateError);
        continue;
      }

      // If status changed, trigger system webhook notification
      if (newStatus !== previousStatus) {
        const eventId = newStatus === "connected" ? "instance.connected" : "instance.disconnected";
        
        await triggerSystemWebhook(supabase, eventId, {
          id: instance.id,
          name: instance.name,
          phone: newStatus === "connected" ? effectivePhone : instance.phone,
          provider: instance.provider || "waha",
          user_id: instance.user_id
        });
      }

      updatedCount++;

      // Auto-register phone number when instance becomes connected
      if (newStatus === "connected") {
        try {
          const phoneToRegister = effectivePhone;
          if (phoneToRegister) {
            const { data: existingNumber } = await supabase
              .from("phone_numbers")
              .select("id")
              .eq("number", phoneToRegister)
              .eq("user_id", instance.user_id)
              .maybeSingle();

            if (existingNumber) {
              await supabase
                .from("phone_numbers")
                .update({ connected: true, status: "active", instance_id: instance.id, health: 100 })
                .eq("id", existingNumber.id);
            } else {
              await supabase.from("phone_numbers").insert({
                user_id: instance.user_id,
                instance_id: instance.id,
                number: phoneToRegister,
                type: "whatsapp_normal",
                provider: instance.provider,
                status: "active",
                connected: true,
                health: 100,
              });
            }
          }
        } catch (phoneErr) {
          console.error("Error in phone auto-registration:", phoneErr);
        }
      }

      // Disconnect phone numbers when instance disconnects
      if (newStatus === "disconnected" && previousStatus === "connected") {
        try {
          await supabase
            .from("phone_numbers")
            .update({ connected: false, status: "paused" })
            .eq("instance_id", instance.id);
        } catch (phoneErr) {
          console.error("Error updating phone status:", phoneErr);
        }
      }
    }

    console.log(`Refresh complete. Updated ${updatedCount} of ${instances.length} instances`);

    return new Response(
      JSON.stringify({ success: true, total: instances.length, updated: updatedCount, relinked }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Error in refresh-instance-status:", error);
    return new Response(
      JSON.stringify({ success: false, error: (error as Error).message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
