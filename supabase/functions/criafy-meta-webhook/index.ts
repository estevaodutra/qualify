import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = { "Content-Type": "application/json" };
const required = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const asArray = (value: unknown): any[] => Array.isArray(value) ? value : [];
const numericId = (value: unknown): value is string => typeof value === "string" && /^\d+$/.test(value);
const normalize = (text: unknown) => typeof text === "string" ? text.trim().normalize("NFC").toLocaleLowerCase("pt-BR") : "";
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { headers, status });

async function verifySignature(body: ArrayBuffer, signature: string | null, secret: string) {
  const hex = signature?.match(/^sha256=([0-9a-f]{64})$/i)?.[1];
  if (!hex) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(hex.match(/../g)!, (byte) => Number.parseInt(byte, 16));
  return crypto.subtle.verify("HMAC", key, bytes, body);
}

async function executionIdFor(accountId: string, commentId: string) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`instagram-reply:${accountId}:${commentId}`)));
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function processComment(db: ReturnType<typeof createClient>, instagramId: string, value: any) {
  const commentId = value?.id ?? value?.comment_id;
  const mediaId = value?.media?.id ?? value?.media_id;
  if (!numericId(commentId) || !numericId(mediaId)) return;

  const { data: accounts, error: accountError } = await db.from("criafy_instagram_accounts")
    .select("company_id, access_token, connection_status").eq("instagram_account_id", instagramId);
  if (accountError) throw accountError;
  if (!accounts?.length) {
    console.info("Instagram: comentário recebido sem conta conectada correspondente.");
    return;
  }

  const companyIds = [...new Set(accounts.map((account) => account.company_id))];
  const payload = {
    object: "instagram",
    entry: [{
      id: instagramId,
      changes: [{
        field: "comments",
        value: {
          id: commentId,
          media: {
            id: mediaId,
            media_product_type: typeof value?.media?.media_product_type === "string"
              ? value.media.media_product_type : undefined,
          },
          text: typeof value?.text === "string" ? value.text.slice(0, 2200) : undefined,
          parent_id: numericId(value?.parent_id) ? value.parent_id : undefined,
        },
      }],
    }],
  };
  const logRows = companyIds.map((companyId) => ({
    payload,
    company_id: companyId, account_id: instagramId, comment_id: commentId, media_id: mediaId, status: "received",
  }));
  const { error: logError } = await db.from("instagram_comment_logs")
    .upsert(logRows, { onConflict: "company_id,account_id,comment_id", ignoreDuplicates: true });
  if (logError) console.error("Instagram: não foi possível registrar o comentário.", logError.code);

  const record = async (companyId: string, status: string, detail: string | null, workflowId?: string, executionId?: string) => {
    const { error } = await db.from("instagram_comment_logs")
      .update({ status, detail, workflow_id: workflowId, execution_id: executionId, updated_at: new Date().toISOString() })
      .eq("company_id", companyId).eq("account_id", instagramId).eq("comment_id", commentId)
      .in("status", status === "sent" || status === "error" ? ["received", "matched"] : ["received", "ignored"]);
    if (error) console.error("Instagram: não foi possível atualizar o log do comentário.", error.code);
  };

  if (value?.from?.id === instagramId) {
    await Promise.all(companyIds.map((id) => record(id, "ignored", "Comentário da própria conta.")));
    return;
  }
  const reasons = new Map(companyIds.map((id) => [id, "Nenhum gatilho ativo corresponde à conta, publicação e palavra-chave."]));

  const { data: workflows, error: workflowError } = await db.from("message_sequences")
    .select("id, user_id, company_id, group_campaign_id, sequence_nodes(id, node_type, config), sequence_connections(source_node_id, target_node_id, condition_path)")
    .in("company_id", accounts.map((account) => account.company_id))
    .eq("active", true).order("id");
  if (workflowError) {
    await Promise.all(companyIds.map((id) => record(id, "error", "Falha ao consultar os workflows ativos.")));
    throw workflowError;
  }

  for (const workflow of workflows ?? []) {
    const account = accounts.find((item) => item.company_id === workflow.company_id);
    if (!account?.access_token || account.connection_status !== "CONNECTED") {
      reasons.set(workflow.company_id, "A conta do Instagram está desconectada ou sem autorização.");
      continue;
    }
    const nodes = asArray(workflow.sequence_nodes);
    const connections = asArray(workflow.sequence_connections);
    for (const root of nodes.filter((node) => node.node_type === "trigger")) {
      for (const trigger of asArray(root.config?.triggers)) {
        const config = trigger.config ?? {};
        const keyword = normalize(config.keyword);
        if (trigger.type !== "instagram_comment" ||
            String(config.instagramAccountId).trim() !== instagramId ||
            String(config.mediaId).trim() !== mediaId ||
            (keyword && keyword !== normalize(value.text))) continue;

        const outgoing = connections.filter((edge) =>
          edge.source_node_id === root.id && edge.condition_path === trigger.id);
        const target = outgoing.length === 1
          ? nodes.find((node) => node.id === outgoing[0].target_node_id)
          : undefined;
        if (target?.node_type !== "instagram_message" || connections.some((edge) => edge.source_node_id === target.id)) {
          reasons.set(workflow.company_id, "Conecte o gatilho diretamente a um único nó Enviar mensagem, sem etapas depois dele.");
          continue;
        }
        const message = typeof target.config?.message === "string" ? target.config.message.trim() : "";
        if (!message) {
          reasons.set(workflow.company_id, "O nó Enviar mensagem está sem texto.");
          continue;
        }

        const executionId = await executionIdFor(instagramId, commentId);
        const startedAt = new Date().toISOString();
        const { error: claimError } = await db.from("workflow_executions").insert({
          id: executionId,
          user_id: workflow.user_id,
          campaign_id: workflow.group_campaign_id ?? workflow.id,
          sequence_id: workflow.id,
          sequence_type: "message",
          status: "running",
          trigger_type: "instagram_comment",
          trigger_payload: { instagramAccountId: instagramId, mediaId, commentId, triggerId: trigger.id },
          started_at: startedAt,
        });
        if (claimError?.code === "23505") {
          await record(workflow.company_id, "duplicate", "Este comentário já foi processado.", workflow.id, executionId);
          return;
        }
        if (claimError) {
          await record(workflow.company_id, "error", "Não foi possível registrar a execução do workflow.", workflow.id);
          throw claimError;
        }
        await record(workflow.company_id, "matched", "Workflow encontrado. Enviando resposta privada.", workflow.id, executionId);

        let failure: string | null = null;
        let messageId: string | null = null;
        try {
          const response = await fetch(`https://graph.facebook.com/v27.0/${instagramId}/messages`, {
            method: "POST",
            headers: { ...headers, Authorization: `Bearer ${account.access_token}` },
            body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text: message } }),
            signal: AbortSignal.timeout(8000),
          });
          const result = await response.json();
          if (!response.ok || typeof result.message_id !== "string") {
            const metaCode = Number(result.error?.code);
            failure = `A Meta não confirmou a resposta privada (HTTP ${response.status}${metaCode > 0 ? `, código ${metaCode}` : ""}).`;
          } else {
            messageId = result.message_id;
          }
        } catch {
          failure = "Não foi possível confirmar o envio com a Meta.";
        }

        const finishedAt = new Date().toISOString();
        const status = failure ? "error" : "success";
        const { error: updateError } = await db.from("workflow_executions").update({
          status, error_message: failure, finished_at: finishedAt,
        }).eq("id", executionId);
        const { error: nodeError } = await db.from("workflow_node_executions").insert({
          execution_id: executionId, user_id: workflow.user_id, node_id: target.id,
          node_type: "instagram_message", status, started_at: startedAt, finished_at: finishedAt,
          output: messageId ? { messageId } : null,
          error: failure ? { message: failure } : null,
        });
        await record(workflow.company_id, failure ? "error" : "sent", failure, workflow.id, executionId);
        if (updateError || nodeError) console.error("Instagram: falha ao salvar o resultado da execução.");
        return;
      }
    }
  }
  await Promise.all([...reasons].map(([id, reason]) => record(id, "ignored", reason)));
}

Deno.serve(async (req) => {
  if (req.method === "GET") {
    const params = new URL(req.url).searchParams;
    const token = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN");
    return token && params.get("hub.mode") === "subscribe" && params.get("hub.verify_token") === token
      ? new Response(params.get("hub.challenge"), { headers: { "Content-Type": "text/plain" } })
      : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!req.headers.get("x-hub-signature-256")) return new Response("Forbidden", { status: 403 });

  try {
    const db = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"));
    const { data: settings, error } = await db.from("platform_settings").select("key, value")
      .in("key", ["meta_app_id", "instagram_app_secret"]);
    if (error) throw error;
    const appId = settings?.find((row) => row.key === "meta_app_id")?.value;
    const secret = settings?.find((row) => row.key === "instagram_app_secret")?.value;
    if (appId !== "1765794647815993" || typeof secret !== "string" || !secret.trim()) {
      return json({ error: "Instagram app not configured" }, 503);
    }
    const body = await req.arrayBuffer();
    if (!await verifySignature(body, req.headers.get("x-hub-signature-256"), secret.trim())) {
      return new Response("Forbidden", { status: 403 });
    }
    let payload;
    try { payload = JSON.parse(new TextDecoder().decode(body)); }
    catch { return json({ error: "Invalid JSON" }, 400); }

    if (payload?.object === "instagram") {
      for (const entry of asArray(payload.entry)) {
        if (!numericId(entry?.id)) continue;
        for (const change of asArray(entry.changes)) {
          if (change?.field === "comments") await processComment(db, entry.id, change.value);
        }
      }
    }
    return json({ received: true });
  } catch {
    console.error("Instagram webhook: falha temporária ao processar evento.");
    return json({ error: "Unable to process event" }, 503);
  }
});
