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

const FOLLOW_GATE_PREFIX = "qfg:";
const DEFAULT_FOLLOW_GATE_MESSAGE = "Para receber o conteúdo, siga o nosso perfil e depois toque em \"Já segui\" aqui embaixo. 😉";
const DEFAULT_FOLLOW_GATE_BUTTON = "Já segui";
const DEFAULT_FOLLOW_PROFILE_BUTTON = "Seguir perfil";
const DEFAULT_NOT_FOLLOWING_MESSAGE = "Ainda não encontramos o seu follow. Siga o perfil e toque em \"Já segui\" de novo.";
const textOr = (value: unknown, fallback: string) =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;
const validUsername = (value: unknown) => {
  const username = typeof value === "string" ? value.trim().replace(/^@/, "") : "";
  return /^[a-zA-Z0-9_.]{1,30}$/.test(username) ? username : "";
};

type MessageButton = { type: "web_url"; title: string; url: string } | { type: "postback"; title: string; payload: string };

function buildInstagramMessage(text: string, buttons: MessageButton[]) {
  if (!buttons.length) return { text };
  return {
    attachment: {
      type: "template",
      payload: { template_type: "button", text: text.slice(0, 640), buttons },
    },
  };
}

function followGateMessage(nodeConfig: any, username: string, workflowId: string, nodeId: string, text: string) {
  const buttons: MessageButton[] = [];
  // O Instagram não tem botão nativo de "Seguir" em DM: este botão abre o perfil, onde a pessoa toca em Seguir.
  if (username) buttons.push({
    type: "web_url",
    title: textOr(nodeConfig?.followProfileButtonText, DEFAULT_FOLLOW_PROFILE_BUTTON).slice(0, 20),
    url: `https://www.instagram.com/${username}/`,
  });
  buttons.push({
    type: "postback",
    title: textOr(nodeConfig?.followGateButtonText, DEFAULT_FOLLOW_GATE_BUTTON).slice(0, 20),
    payload: `${FOLLOW_GATE_PREFIX}${workflowId}:${nodeId}`,
  });
  return buildInstagramMessage(text, buttons);
}

async function sendInstagramMessage(instagramId: string, accessToken: string, recipient: object, message: object) {
  try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${instagramId}/messages`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ recipient, message }),
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (!response.ok || typeof result.message_id !== "string") {
      const metaCode = Number(result.error?.code);
      return { failure: `A Meta não confirmou o envio da mensagem (HTTP ${response.status}${metaCode > 0 ? `, código ${metaCode}` : ""}).`, messageId: null };
    }
    return { failure: null, messageId: result.message_id as string };
  } catch {
    return { failure: "Não foi possível confirmar o envio com a Meta.", messageId: null };
  }
}

async function executionIdFor(accountId: string, commentId: string, scope = "instagram-reply") {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${scope}:${accountId}:${commentId}`)));
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function processComment(db: ReturnType<typeof createClient>, instagramId: string, value: any, replayCompanyId?: string) {
  const commentId = value?.id ?? value?.comment_id;
  const mediaId = value?.media?.id ?? value?.media_id;
  if (!numericId(commentId) || !numericId(mediaId)) return;

  const accountsQuery = db.from("criafy_instagram_accounts")
    .select("company_id, access_token, connection_status, username").eq("instagram_account_id", instagramId);
  const { data: accounts, error: accountError } = await (replayCompanyId
    ? accountsQuery.eq("company_id", replayCompanyId) : accountsQuery);
  if (accountError) throw accountError;
  if (!accounts?.length && !replayCompanyId) {
    console.info("Instagram: comentário recebido sem conta conectada correspondente.");
    return;
  }

  const companyIds = replayCompanyId ? [replayCompanyId] : [...new Set(accounts.map((account) => account.company_id))];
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
          is_self: value?.is_self === true || value?.from?.id === instagramId,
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

  if (value?.is_self === true || value?.from?.id === instagramId) {
    await Promise.all(companyIds.map((id) => record(id, "ignored", "Comentário da própria conta.")));
    return;
  }
  const reasons = new Map(companyIds.map((id) => [id, "Nenhum gatilho ativo corresponde à conta, publicação e palavra-chave."]));

  const { data: workflows, error: workflowError } = await db.from("message_sequences")
    .select("id, user_id, company_id, group_campaign_id, sequence_nodes(id, node_type, config), sequence_connections(source_node_id, target_node_id, condition_path)")
    .in("company_id", companyIds)
    .eq("active", true).order("id");
  if (workflowError) {
    await Promise.all(companyIds.map((id) => record(id, "error", "Falha ao consultar os workflows ativos.")));
    throw workflowError;
  }

  for (const workflow of workflows ?? []) {
    const account = accounts?.find((item) => item.company_id === workflow.company_id);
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
            (keyword && !normalize(value.text).includes(keyword))) continue;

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

        const requireFollow = target.config?.requireFollow === true;
        const includeProfileButton = target.config?.includeProfileButton === true;
        const username = validUsername(account.username);
        if ((includeProfileButton || requireFollow) && !username) {
          reasons.set(workflow.company_id, "Reconecte o Instagram para obter o nome de usuário do perfil.");
          continue;
        }
        // Com o follow-gate ligado, a resposta ao comentário pede para seguir e traz o botão "Já segui".
        // O conteúdo da mensagem só é enviado depois, em processFollowGatePostback, se a pessoa seguir.
        const instagramMessage = requireFollow
          ? followGateMessage(target.config, username, workflow.id, target.id,
              textOr(target.config?.followGateMessage, DEFAULT_FOLLOW_GATE_MESSAGE))
          : buildInstagramMessage(message, includeProfileButton
              ? [{ type: "web_url", title: "Ver perfil", url: `https://www.instagram.com/${username}/` }] : []);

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
        let claimed = !claimError;
        if (claimError?.code === "23505" && replayCompanyId) {
          const { data: previous, error: previousError } = await db.from("workflow_executions")
            .select("status, error_message").eq("id", executionId).eq("sequence_id", workflow.id).maybeSingle();
          if (previousError) throw previousError;
          const rejected = previous?.status === "error" && /HTTP (400|401|403|404|429)\b/.test(previous.error_message ?? "");
          if (rejected) {
            const { data: retry, error: retryError } = await db.from("workflow_executions")
              .update({ status: "running", error_message: null, finished_at: null })
              .eq("id", executionId).eq("status", "error").eq("error_message", previous.error_message)
              .select("id").maybeSingle();
            if (retryError) throw retryError;
            claimed = Boolean(retry);
            if (claimed) {
              await db.from("instagram_comment_logs").update({ status: "received", detail: null })
                .eq("company_id", workflow.company_id).eq("account_id", instagramId)
                .eq("comment_id", commentId).eq("status", "error");
            }
          }
        }
        if (!claimed && claimError?.code === "23505") {
          return "already_claimed";
        }
        if (!claimed && claimError) {
          await record(workflow.company_id, "error", "Não foi possível registrar a execução do workflow.", workflow.id);
          throw claimError;
        }
        await record(workflow.company_id, "matched", "Workflow encontrado. Enviando resposta privada.", workflow.id, executionId);

        const { failure, messageId } = await sendInstagramMessage(
          instagramId, account.access_token, { comment_id: commentId }, instagramMessage);

        const finishedAt = new Date().toISOString();
        const status = failure ? "error" : "success";
        const { error: updateError } = await db.from("workflow_executions").update({
          status, error_message: failure, finished_at: finishedAt,
        }).eq("id", executionId);
        const { error: nodeError } = await db.from("workflow_node_executions").insert({
          execution_id: executionId, user_id: workflow.user_id, node_id: target.id,
          node_type: "instagram_message", status, started_at: startedAt, finished_at: finishedAt,
          output: messageId ? { messageId, ...(requireFollow ? { followGate: "requested" } : {}) } : null,
          error: failure ? { message: failure } : null,
        });
        await record(workflow.company_id, failure ? "error" : "sent",
          failure ?? (requireFollow ? "Pedido para seguir enviado. O conteúdo sai quando a pessoa tocar no botão e estiver seguindo." : null),
          workflow.id, executionId);
        if (updateError || nodeError) console.error("Instagram: falha ao salvar o resultado da execução.");
        return;
      }
    }
  }
  await Promise.all([...reasons].map(([id, reason]) => record(id, "ignored", reason)));
}

// Clique no botão "Já segui" do follow-gate: confere se a pessoa segue a conta e, se seguir,
// envia o conteúdo do nó "Enviar mensagem". Se não seguir, reenvia o pedido com o botão.
async function processFollowGatePostback(db: ReturnType<typeof createClient>, instagramId: string, event: any) {
  const payload = event?.postback?.payload;
  const senderId = event?.sender?.id;
  const postbackId = event?.postback?.mid;
  if (typeof payload !== "string" || !payload.startsWith(FOLLOW_GATE_PREFIX)) return;
  if (!numericId(senderId) || senderId === instagramId || typeof postbackId !== "string" || !postbackId) return;
  const [workflowId, nodeId] = payload.slice(FOLLOW_GATE_PREFIX.length).split(":");
  if (!/^[\da-f-]{36}$/i.test(workflowId ?? "") || !nodeId) return;

  const { data: workflow, error: workflowError } = await db.from("message_sequences")
    .select("id, user_id, company_id, group_campaign_id, active").eq("id", workflowId).maybeSingle();
  if (workflowError) throw workflowError;
  if (!workflow?.active) return;
  const { data: node, error: nodeError } = await db.from("sequence_nodes")
    .select("id, node_type, config").eq("id", nodeId).eq("sequence_id", workflow.id).maybeSingle();
  if (nodeError) throw nodeError;
  if (node?.node_type !== "instagram_message" || node.config?.requireFollow !== true) return;
  const message = typeof node.config?.message === "string" ? node.config.message.trim() : "";
  if (!message) return;

  const { data: account, error: accountError } = await db.from("criafy_instagram_accounts")
    .select("access_token, connection_status, username")
    .eq("instagram_account_id", instagramId).eq("company_id", workflow.company_id).maybeSingle();
  if (accountError) throw accountError;
  if (!account?.access_token || account.connection_status !== "CONNECTED") return;

  // A Meta reenvia o mesmo evento quando não recebe 200 a tempo: o id derivado do postback evita mensagem duplicada.
  const executionId = await executionIdFor(instagramId, postbackId, "instagram-follow-gate");
  const startedAt = new Date().toISOString();
  const { error: claimError } = await db.from("workflow_executions").insert({
    id: executionId,
    user_id: workflow.user_id,
    campaign_id: workflow.group_campaign_id ?? workflow.id,
    sequence_id: workflow.id,
    sequence_type: "message",
    status: "running",
    trigger_type: "instagram_comment",
    trigger_payload: { instagramAccountId: instagramId, senderId, followGate: true },
    started_at: startedAt,
  });
  if (claimError?.code === "23505") return;
  if (claimError) throw claimError;

  let follows: boolean | null = null;
  try {
    const url = new URL(`https://graph.facebook.com/v27.0/${senderId}`);
    url.searchParams.set("fields", "is_user_follow_business");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${account.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (response.ok && typeof result.is_user_follow_business === "boolean") follows = result.is_user_follow_business;
  } catch {
    follows = null;
  }

  const username = validUsername(account.username);
  let outcome: string;
  let instagramMessage: object;
  if (follows === true) {
    outcome = "follow_confirmed";
    instagramMessage = buildInstagramMessage(message, node.config?.includeProfileButton === true && username
      ? [{ type: "web_url", title: "Ver perfil", url: `https://www.instagram.com/${username}/` }] : []);
  } else {
    outcome = follows === false ? "not_following" : "follow_check_failed";
    instagramMessage = followGateMessage(node.config, username, workflow.id, node.id,
      textOr(node.config?.notFollowingMessage, DEFAULT_NOT_FOLLOWING_MESSAGE));
  }
  const { failure, messageId } = await sendInstagramMessage(
    instagramId, account.access_token, { id: senderId }, instagramMessage);

  const finishedAt = new Date().toISOString();
  const status = failure ? "error" : "success";
  const errorMessage = failure ?? (follows === null ? "Não foi possível confirmar se a pessoa segue o perfil; o pedido foi reenviado." : null);
  const { error: updateError } = await db.from("workflow_executions").update({
    status, error_message: errorMessage, finished_at: finishedAt,
  }).eq("id", executionId);
  const { error: nodeExecError } = await db.from("workflow_node_executions").insert({
    execution_id: executionId, user_id: workflow.user_id, node_id: node.id,
    node_type: "instagram_message", status, started_at: startedAt, finished_at: finishedAt,
    output: messageId ? { messageId, followGate: outcome } : { followGate: outcome },
    error: failure ? { message: failure } : null,
  });
  if (updateError || nodeExecError) console.error("Instagram: falha ao salvar o resultado do follow-gate.");
}

async function replayComment(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Acesso não autorizado." }, 401);
  const db = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"));
  const { data: { user }, error: authError } = await db.auth.getUser(authorization.slice(7));
  if (authError || !user) return json({ error: "Acesso não autorizado." }, 401);

  const { companyId, accountId, commentId } = await req.json();
  if (typeof companyId !== "string" || !/^[\da-f-]{36}$/i.test(companyId) ||
      !numericId(accountId) || !numericId(commentId)) {
    return json({ error: "Evento inválido." }, 400);
  }
  const { data: member } = await db.from("company_members").select("role")
    .eq("company_id", companyId).eq("user_id", user.id).eq("is_active", true).maybeSingle();
  if (!["owner", "admin"].includes(member?.role)) {
    const { data: profile } = await db.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (profile?.role !== "superadmin") return json({ error: "Só administradores podem reprocessar este evento." }, 403);
  }

  const query = () => db.from("instagram_comment_logs").select("status, detail, payload, workflow_id, execution_id")
    .eq("company_id", companyId).eq("account_id", accountId).eq("comment_id", commentId).maybeSingle();
  const { data: event, error } = await query();
  if (error || !event) return json({ error: "Evento não encontrado." }, 404);
  if (event.status === "sent" || event.status === "duplicate" || event.status === "matched") {
    return json({ error: "O envio já foi confirmado ou está em processamento." }, 409);
  }
  if (event.execution_id && !/HTTP (400|401|403|404|429)\b/.test(event.detail ?? "")) {
    return json({ error: "O resultado anterior não permite repetir o envio com segurança." }, 409);
  }
  if (event.detail === "Comentário da própria conta.") {
    return json({ error: event.detail }, 422);
  }
  const value = event.payload?.entry?.[0]?.changes?.[0]?.value;
  if (!value || value.id !== commentId) return json({ error: "Este evento antigo não tem payload salvo." }, 422);

  if (!event.execution_id) {
    await db.from("instagram_comment_logs").update({ status: "received", detail: null })
      .eq("company_id", companyId).eq("account_id", accountId).eq("comment_id", commentId)
      .in("status", ["error", "ignored"]);
  }
  const result = await processComment(db, accountId, value, companyId);
  if (result === "already_claimed") {
    return json({ error: "Já existe uma tentativa para este comentário que impede outro envio." }, 409);
  }
  const { data: updated, error: resultError } = await query();
  if (resultError) throw resultError;
  return json({ status: updated?.status, detail: updated?.detail, workflowId: updated?.workflow_id });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const cors = origin === "https://qualifys.app" ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    Vary: "Origin",
  } : undefined;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method === "PATCH") {
    let response: Response;
    try { response = await replayComment(req); }
    catch { response = json({ error: "Não foi possível reprocessar o comentário." }, 503); }
    for (const [key, value] of Object.entries(cors ?? {})) response.headers.set(key, value);
    return response;
  }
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
        for (const event of asArray(entry.messaging)) {
          if (event?.postback) await processFollowGatePostback(db, entry.id, event);
        }
      }
    }
    return json({ received: true });
  } catch {
    console.error("Instagram webhook: falha temporária ao processar evento.");
    return json({ error: "Unable to process event" }, 503);
  }
});
