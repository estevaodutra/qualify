import { rejectUnauthorizedInbound } from "../_shared/inbound-auth.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  const unauthorized = rejectUnauthorizedInbound(req, corsHeaders);
  if (unauthorized) return unauthorized;

  try {
    const payloadText = await req.text();
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "http://kong:8000";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // Forward the payload to the main webhook-inbound function
    const targetUrl = `${supabaseUrl}/functions/v1/webhook-inbound`;
    console.log(`[receive_message_status] Forwarding webhook payload to: ${targetUrl}`);

    const response = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: payloadText,
    });

    const respText = await response.text();

    return new Response(respText, {
      status: response.status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    console.error(`[receive_message_status] Error:`, error);
    return new Response(
      JSON.stringify({ error: error.message || "Internal Server Error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
