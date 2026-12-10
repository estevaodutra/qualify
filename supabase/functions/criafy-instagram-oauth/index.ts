import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createCriafyOAuthState, verifyCriafyOAuthState } from "../_shared/criafyOAuthState.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

async function getInstagramCredentials(adminClient?: any) {
  let appId: string | undefined;
  let appSecret: string | undefined;

  // 1. Prioridade: chaves configuradas em platform_settings pelo Superadmin
  if (adminClient) {
    try {
      const { data: rows } = await adminClient
        .from("platform_settings")
        .select("key, value")
        .in("key", ["meta_app_id", "instagram_app_id", "instagram_app_secret", "meta_app_secret", "criafy_instagram_app_secret"]);

      if (rows && Array.isArray(rows)) {
        for (const row of rows) {
          const val = typeof row.value === "string"
            ? row.value
            : String(row.value?.secret || row.value?.value || row.value || "");
          if (val && val.trim().length > 0) {
            if (row.key === "meta_app_id" || row.key === "instagram_app_id") {
              if (!appId) appId = val.trim();
            } else if (!appSecret) {
              appSecret = val.trim();
            }
          }
        }
      }
    } catch (e: any) {
      console.warn("[OAuth] Falha ao consultar platform_settings:", e.message);
    }
  }

  // 2. Fallbacks: variáveis de ambiente
  if (!appId) {
    appId = Deno.env.get("META_APP_ID") || Deno.env.get("INSTAGRAM_APP_ID");
  }
  if (!appSecret) {
    appSecret = Deno.env.get("META_APP_SECRET") || Deno.env.get("INSTAGRAM_APP_SECRET");
  }

  if (!appSecret) {
    throw new Error(
      "A Chave Secreta do Aplicativo Meta (App Secret) não está configurada no sistema. Configure o App Secret no painel Superadmin (/admin/criafy) antes de prosseguir."
    );
  }

  return { appId, appSecret };
}

const QUALIFY_INSTAGRAM_APP_ID = "1765794647815993";
const QUALIFY_INSTAGRAM_CONFIG_ID = "1171764308576706";
const QUALIFY_INSTAGRAM_REDIRECT = "https://qualifys.app/integrations/instagram/callback";

async function getQualifyInstagramCredentials(adminClient: ReturnType<typeof createClient>) {
  const { data, error } = await adminClient.from("platform_settings")
    .select("key, value")
    .in("key", ["meta_app_id", "instagram_app_secret"]);
  if (error) throw new Error("Não foi possível carregar a configuração do Instagram.");
  const appId = data?.find((entry) => entry.key === "meta_app_id")?.value;
  const appSecret = data?.find((entry) => entry.key === "instagram_app_secret")?.value;
  if (appId !== QUALIFY_INSTAGRAM_APP_ID || typeof appSecret !== "string" || !appSecret.trim()) {
    throw new Error("Configure o App ID e o App Secret do novo app da Qualify no Super Admin.");
  }
  return { appId, appSecret: appSecret.trim() };
}

async function subscribeInstagramComments(account: {
  instagram_account_id?: string;
  access_token?: string;
  metadata?: { facebook_page_id?: string };
}) {
  if (!account.access_token) return "token_missing";
  const candidates = [
    // messaging_postbacks: clique no botão "Já segui" do follow-gate. Se a Meta recusar esse campo,
    // a próxima tentativa assina só os comentários, para não quebrar a resposta a comentários.
    { id: account.instagram_account_id, fields: "comments,messaging_postbacks", asset: "instagram" },
    { id: account.instagram_account_id, fields: "comments", asset: "instagram" },
    { id: account.metadata?.facebook_page_id, fields: "feed,messaging_postbacks", asset: "page" },
    { id: account.metadata?.facebook_page_id, fields: "feed", asset: "page" },
  ];
  const results: string[] = [];
  for (const candidate of candidates) {
    if (!candidate.id || !/^\d+$/.test(candidate.id)) continue;
    try {
      const url = new URL(`https://graph.facebook.com/v27.0/${candidate.id}/subscribed_apps`);
      url.searchParams.set("subscribed_fields", candidate.fields);
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${account.access_token}` },
        signal: AbortSignal.timeout(6000),
      });
      const result = await response.json();
      if (response.ok && result.success === true) return `subscribed:${candidate.asset}`;
      const metaCode = Number(result.error?.code);
      results.push(`${candidate.asset}:${response.status}${metaCode > 0 ? `/meta-${metaCode}` : ""}`);
    } catch {
      results.push(`${candidate.asset}:request_failed`);
    }
  }
  return results.join(",") || "asset_missing";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("Missing Authorization header");

    const supabaseUrl = requiredEnv("SUPABASE_URL");
    const supabaseAnonKey = requiredEnv("SUPABASE_ANON_KEY");
    const supabaseServiceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    let user: any = null;
    const cleanToken = authHeader.replace(/^Bearer\s+/i, "");
    if (cleanToken === supabaseServiceKey) {
      user = { id: "00000000-0000-0000-0000-000000000000", isServiceRole: true };
    } else {
      const { data: { user: authUser }, error: userError } = await userClient.auth.getUser();
      if (!userError && authUser) {
        user = authUser;
      }
    }
    if (!user) throw new Error("Unauthorized");

    const adminClient = createClient(supabaseUrl, supabaseServiceKey);
    const body = await req.json();
    const { action, companyId, accountId, code, state, redirectUri } = body;

    if (["list-all-accounts", "save-meta-secret", "get-meta-secret-status"].includes(action) &&
        !user.isServiceRole) {
      const { data: profile } = await adminClient.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (profile?.role !== "superadmin") return jsonResponse({ error: "Forbidden" }, 403);
    }

    if (["check-token-status", "disconnect-account"].includes(action) && !user.isServiceRole) {
      const { data: account } = await userClient.from("criafy_instagram_accounts").select("id").eq("id", accountId).maybeSingle();
      if (!account) {
        const { data: profile } = await adminClient.from("profiles").select("role").eq("id", user.id).maybeSingle();
        if (profile?.role !== "superadmin") return jsonResponse({ error: "Forbidden" }, 403);
      }
    }

    if (companyId && !user.isServiceRole) {
      const { data: member } = await adminClient
        .from("company_members")
        .select("id")
        .eq("company_id", companyId)
        .eq("user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

      if (!member) {
        const { data: profile } = await adminClient
          .from("profiles")
          .select("role")
          .eq("id", user.id)
          .maybeSingle();
        if (profile?.role !== "admin" && profile?.role !== "superadmin") {
          throw new Error("Forbidden: User is not an active member of this company");
        }
      }
    }

    // ==========================================
    // ACTION 1: Generate OAuth URL (Facebook Login for Business com BM)
    // ==========================================
    if (action === "get-auth-url") {
      if (!companyId || !redirectUri) throw new Error("CompanyId and redirectUri are required");

      const { appId, appSecret } = await getQualifyInstagramCredentials(adminClient);
      const stateSecret = Deno.env.get("CRIAFY_OAUTH_STATE_SECRET") || appSecret;

      const cleanRedirectUri = String(redirectUri).split("#")[0].trim();
      if (cleanRedirectUri !== QUALIFY_INSTAGRAM_REDIRECT) {
        throw new Error("URL de retorno do Instagram inválida.");
      }

      const signedState = await createCriafyOAuthState(
        { companyId, userId: user.id, redirectUri: cleanRedirectUri, provider: "INSTAGRAM" },
        stateSecret
      );

      const loginUrl = new URL("https://www.facebook.com/dialog/oauth");
      loginUrl.search = new URLSearchParams({
        client_id: appId,
        config_id: QUALIFY_INSTAGRAM_CONFIG_ID,
        display: "popup",
        override_default_response_type: "true",
        redirect_uri: cleanRedirectUri,
        response_type: "code",
        state: signedState,
        prompt: "login",
      }).toString();
      const authUrl = loginUrl.toString();

      return jsonResponse({ success: true, authUrl, provider: "FACEBOOK_BUSINESS" });
    }

    // ==========================================
    // ACTION 2: Exchange Code via Facebook Graph API & Register Accounts
    // ==========================================
    if (action === "exchange-code") {
      if (!companyId || !code || !redirectUri || !state) {
        throw new Error("CompanyId, code, redirectUri and state are required");
      }

      const { appId, appSecret } = await getQualifyInstagramCredentials(adminClient);
      const stateSecret = Deno.env.get("CRIAFY_OAUTH_STATE_SECRET") || appSecret;

      // Sanitizar fragmentos anexados pelo Facebook (#_)
      const cleanCode = String(code).split("#")[0].trim();
      const cleanState = String(state).split("#")[0].trim();
      const cleanRedirectUri = String(redirectUri).split("#")[0].trim();
      if (cleanRedirectUri !== QUALIFY_INSTAGRAM_REDIRECT) {
        throw new Error("URL de retorno do Instagram inválida.");
      }

      // Validar state criptográfico
      await verifyCriafyOAuthState(cleanState, stateSecret, { companyId, userId: user.id, redirectUri: cleanRedirectUri });

      console.log(`[Exchange Code BM] appId=${appId}, redirectUri=${cleanRedirectUri}, codeLen=${cleanCode.length}`);

      // 1. Trocar o código temporário por Short-Lived User Token
      const tokenUrl = `https://graph.facebook.com/v21.0/oauth/access_token?client_id=${appId}&redirect_uri=${encodeURIComponent(
        cleanRedirectUri
      )}&client_secret=${appSecret}&code=${cleanCode}`;

      const tokenRes = await fetch(tokenUrl);
      const tokenData = await tokenRes.json();

      if (tokenData.error) {
        console.error("[Exchange Code BM] Erro Meta:", tokenData.error);
        throw new Error(`Meta OAuth Error: ${tokenData.error.message || JSON.stringify(tokenData.error)}`);
      }

      const userAccessToken = tokenData.access_token;
      if (!userAccessToken) throw new Error("A Meta não retornou o token de acesso.");
      const expiresIn = Number(tokenData.expires_in);
      const tokenExpiresAt = expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;

      const pagesUrl = new URL("https://graph.facebook.com/v21.0/me/accounts");
      pagesUrl.searchParams.set("fields", "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}");
      const pagesRes = await fetch(pagesUrl, { headers: { Authorization: `Bearer ${userAccessToken}` } });
      const pagesData = pagesRes.ok ? await pagesRes.json() : { data: [] };

      const connectedAccounts = [];
      const foundPages: string[] = [];
      const debugLogs: string[] = [];

      // A) Conjunto de alvos conhecidos e descobertos
      const candidateIgIds = new Set<string>();
      const candidatePageIds = new Set<string>();
      let tokenOwnerId: string | undefined;

      // 1. Inspeciona o token na Meta para extrair os target_ids reais concedidos nos granular_scopes
      try {
        const debugTokenUrl = `https://graph.facebook.com/debug_token?input_token=${userAccessToken}&access_token=${appId}|${appSecret}`;
        const debugRes = await fetch(debugTokenUrl);
        const debugData = await debugRes.json();
        const debugOwner = debugData?.data?.user_id;
        tokenOwnerId = typeof debugOwner === "string" && /^\d+$/.test(debugOwner) ? debugOwner : undefined;
        const granularScopes = debugData?.data?.granular_scopes || [];
        for (const gs of granularScopes) {
          if (Array.isArray(gs.target_ids)) {
            for (const tid of gs.target_ids) {
              const strId = String(tid);
              if (String(gs.scope).includes("instagram")) candidateIgIds.add(strId);
              if (String(gs.scope).includes("page")) candidatePageIds.add(strId);
            }
          }
        }
        debugLogs.push(`debug_token_targets=ig:[${Array.from(candidateIgIds).join(",")}],pages:[${Array.from(candidatePageIds).join(",")}]`);
      } catch (e: any) {
        debugLogs.push(`debug_token_err=${e.message}`);
      }

      // Unified login can assign Instagram directly to the system user.
      try {
        const assignedUrl = new URL(
          `https://graph.facebook.com/v21.0/${tokenOwnerId ?? "me"}/assigned_instagram_accounts`,
        );
        assignedUrl.searchParams.set("fields", "id");
        const assignedResponse = await fetch(assignedUrl, {
          headers: { Authorization: `Bearer ${userAccessToken}` },
        });
        const assigned = await assignedResponse.json();
        for (const account of Array.isArray(assigned.data) ? assigned.data : []) {
          if (typeof account?.id === "string" && /^\d+$/.test(account.id)) candidateIgIds.add(account.id);
        }
        debugLogs.push(`assigned_instagram_status=${assignedResponse.status}; candidates=${candidateIgIds.size}`);
      } catch {
        debugLogs.push("assigned_instagram_request_failed");
      }

      // 2. Consulta direta de cada Página candidata
      for (const pageId of candidatePageIds) {
        try {
          const pUrl = `https://graph.facebook.com/v21.0/${pageId}?fields=id,name,access_token,instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}&access_token=${userAccessToken}`;
          const pRes = await fetch(pUrl);
          const pData = await pRes.json();
          if (pData?.id && !pData.error) {
            foundPages.push(pData.name || pageId);
            const igAcc = pData.instagram_business_account || pData.connected_instagram_account;
            if (igAcc?.id && !connectedAccounts.some((acc: any) => String(acc.instagram_account_id) === String(igAcc.id))) {
              const accountToken = pData.access_token || userAccessToken;
              const resolvedUsername = igAcc.username || igAcc.name || "instagram_account";
              const { data: inserted, error: insertErr } = await adminClient
                .from("criafy_instagram_accounts")
                .upsert(
                  {
                    company_id: companyId,
                    instagram_account_id: String(igAcc.id),
                    instagram_user_id: String(igAcc.id),
                    username: resolvedUsername,
                    name: igAcc.name || pData.name || resolvedUsername,
                    profile_picture_url: igAcc.profile_picture_url || null,
                    account_type: "INSTAGRAM_BUSINESS",
                    access_token: accountToken,
                    token_expires_at: tokenExpiresAt,
                    connection_status: "CONNECTED",
                    error_message: null,
                    metadata: { facebook_page_id: String(pData.id), page_name: pData.name },
                    created_by: user.id,
                    updated_at: new Date().toISOString(),
                  },
                  { onConflict: "company_id,instagram_account_id" }
                )
                .select()
                .single();

              if (insertErr) {
                debugLogs.push(`insert_candidate_page_err=${insertErr.message}`);
              } else if (inserted) {
                connectedAccounts.push(inserted);
              }
            }
          }
        } catch (e: any) {
          debugLogs.push(`candidate_page_err_${pageId}=${e.message}`);
        }
      }

      // 3. Consulta direta de cada conta Instagram candidata
      for (const igId of candidateIgIds) {
        if (connectedAccounts.some((acc: any) => String(acc.instagram_account_id) === String(igId))) continue;
        try {
          const igUrl = `https://graph.facebook.com/v21.0/${igId}?fields=id,username,name,profile_picture_url&access_token=${userAccessToken}`;
          const igRes = await fetch(igUrl);
          const igData = await igRes.json();

          if (igData && igData.id && !igData.error && (igData.username || igData.name)) {

            const matchedPage = (pagesData.data || []).find(
              (p: any) =>
                p.instagram_business_account?.id === igData.id ||
                p.connected_instagram_account?.id === igData.id
            );

            const pageId = matchedPage?.id ?? null;
            const pageName = matchedPage?.name ?? null;
            const accountToken = matchedPage?.access_token || userAccessToken;

            const { data: inserted, error: insertErr } = await adminClient
              .from("criafy_instagram_accounts")
              .upsert(
                {
                  company_id: companyId,
                  instagram_account_id: String(igData.id),
                  instagram_user_id: String(igData.id),
                  username: igData.username || "instagram_account",
                  name: igData.name || pageName || igData.username,
                  profile_picture_url: igData.profile_picture_url || null,
                  account_type: "INSTAGRAM_BUSINESS",
                  access_token: accountToken,
                  token_expires_at: tokenExpiresAt,
                  connection_status: "CONNECTED",
                  error_message: null,
                  metadata: { facebook_page_id: pageId, page_name: pageName },
                  created_by: user.id,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "company_id,instagram_account_id" }
              )
              .select()
              .single();

            if (insertErr) {
              debugLogs.push(`insert_candidate_ig_err=${insertErr.message}`);
            } else if (inserted) {
              connectedAccounts.push(inserted);
            }
          }
        } catch (e: any) {
        }
      }

      // B) Varredura pelas páginas encontradas
      if (pagesData.data && Array.isArray(pagesData.data)) {
        for (const page of pagesData.data) {
          if (page.name) foundPages.push(page.name);
          let igAcc = page.instagram_business_account || page.connected_instagram_account;

          // 1. Consulta individual com Page Access Token
          if (!igAcc && page.access_token && page.id) {
            try {
              const detailUrl = `https://graph.facebook.com/v21.0/${page.id}?fields=instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}&access_token=${page.access_token}`;
              const detailRes = await fetch(detailUrl);
              const detailData = await detailRes.json();
              if (page.name?.toLowerCase().includes("fornecedor")) {
                debugLogs.push(`page_pat_${page.name}=${JSON.stringify(detailData)}`);
              }
              if (detailData.instagram_business_account || detailData.connected_instagram_account) {
                igAcc = detailData.instagram_business_account || detailData.connected_instagram_account;
              }
            } catch (_) {}
          }

          // 2. Consulta individual com User Access Token (muitas vezes necessário para escopo instagram_basic)
          if (!igAcc && page.id) {
            try {
              const detailUrlUser = `https://graph.facebook.com/v21.0/${page.id}?fields=instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}&access_token=${userAccessToken}`;
              const detailResUser = await fetch(detailUrlUser);
              const detailDataUser = await detailResUser.json();
              if (page.name?.toLowerCase().includes("fornecedor")) {
                debugLogs.push(`page_user_token_${page.name}=${JSON.stringify(detailDataUser)}`);
              }
              if (detailDataUser.instagram_business_account || detailDataUser.connected_instagram_account) {
                igAcc = detailDataUser.instagram_business_account || detailDataUser.connected_instagram_account;
              }
            } catch (_) {}
          }

            if (igAcc) {
            const accountToken = page.access_token || userAccessToken;
            const resolvedUsername = igAcc.username || igAcc.name || "instagram_account";
            const { data: inserted, error: insertErr } = await adminClient
              .from("criafy_instagram_accounts")
              .upsert(
                {
                  company_id: companyId,
                  instagram_account_id: String(igAcc.id),
                  instagram_user_id: String(igAcc.id),
                  username: resolvedUsername,
                  name: igAcc.name || page.name || resolvedUsername,
                  profile_picture_url: igAcc.profile_picture_url || null,
                  account_type: "INSTAGRAM_BUSINESS",
                  access_token: accountToken,
                  token_expires_at: tokenExpiresAt,
                  connection_status: "CONNECTED",
                  error_message: null,
                  metadata: { facebook_page_id: String(page.id), page_name: page.name },
                  created_by: user.id,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "company_id,instagram_account_id" }
              )
              .select()
              .single();

            if (insertErr) {
              debugLogs.push(`insert_page_err=${insertErr.message}`);
            } else if (inserted) {
              connectedAccounts.push(inserted);
            }
          }
        }
      }

      // C) Se ainda não conectou, busca via /me/businesses (Business Managers)
      if (connectedAccounts.length === 0) {
        try {
          const bmUrl = `https://graph.facebook.com/v21.0/me/businesses?fields=id,name,owned_pages{id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}},client_pages{id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}},owned_instagram_business_accounts{id,username,name,profile_picture_url},instagram_business_accounts{id,username,name,profile_picture_url}&access_token=${userAccessToken}`;
          const bmRes = await fetch(bmUrl);
          const bmData = await bmRes.json();

          if (bmData.data && Array.isArray(bmData.data)) {
            for (const bm of bmData.data) {
              const bmPages = [...(bm.owned_pages?.data || []), ...(bm.client_pages?.data || [])];
              for (const p of bmPages) {
                const ig = p.instagram_business_account;
                if (ig?.id && !connectedAccounts.some((acc: any) => String(acc.instagram_account_id) === String(ig.id))) {
                  const accountToken = p.access_token || userAccessToken;
                  const resolvedBmUsername = ig.username || ig.name || "instagram_business";
                  const { data: inserted } = await adminClient
                    .from("criafy_instagram_accounts")
                    .upsert(
                      {
                        company_id: companyId,
                        instagram_account_id: String(ig.id),
                        instagram_user_id: String(ig.id),
                        username: resolvedBmUsername,
                        name: ig.name || p.name || resolvedBmUsername,
                        profile_picture_url: ig.profile_picture_url || null,
                        account_type: "INSTAGRAM_BUSINESS",
                        access_token: accountToken,
                        token_expires_at: tokenExpiresAt,
                        connection_status: "CONNECTED",
                        error_message: null,
                        metadata: { facebook_page_id: String(p.id), page_name: p.name },
                        created_by: user.id,
                        updated_at: new Date().toISOString(),
                      },
                      { onConflict: "company_id,instagram_account_id" }
                    )
                    .select()
                    .single();

                  if (inserted) connectedAccounts.push(inserted);
                }
              }

              const accounts = bm.owned_instagram_business_accounts?.data || bm.instagram_business_accounts?.data || [];
              for (const ig of accounts) {
                if (connectedAccounts.some((acc: any) => String(acc.instagram_account_id) === String(ig.id))) continue;
                const resolvedBmUsername = ig.username || ig.name || "instagram_business";
                const { data: inserted } = await adminClient
                  .from("criafy_instagram_accounts")
                  .upsert(
                    {
                      company_id: companyId,
                      instagram_account_id: String(ig.id),
                      instagram_user_id: String(ig.id),
                      username: resolvedBmUsername,
                      name: ig.name || ig.username || "Instagram Business",
                      profile_picture_url: ig.profile_picture_url || null,
                      account_type: "INSTAGRAM_BUSINESS",
                      access_token: userAccessToken,
                      token_expires_at: tokenExpiresAt,
                      connection_status: "CONNECTED",
                      error_message: null,
                      created_by: user.id,
                      updated_at: new Date().toISOString(),
                    },
                    { onConflict: "company_id,instagram_account_id" }
                  )
                  .select()
                  .single();

                if (inserted) connectedAccounts.push(inserted);
              }
            }
          }
        } catch (e: any) {
          debugLogs.push(`bm_err=${e.message}`);
        }
      }

      const commentSubscriptions = await Promise.all(connectedAccounts.map(async (account) => {
        const status = await subscribeInstagramComments(account);
        debugLogs.push(`comments_subscription:${status}`);
        const subscribed = status.startsWith("subscribed:");
        const metadata = { ...account.metadata, comments_webhook: { subscribed, status } };
        const { error } = await adminClient.from("criafy_instagram_accounts")
          .update({ metadata }).eq("id", account.id).eq("company_id", companyId);
        if (error) debugLogs.push("comments_subscription_status_not_saved");
        return { accountId: account.id, subscribed, status };
      }));

      // Salva log de execução em platform_settings para diagnóstico em tempo real
      try {
        await adminClient.from("platform_settings").upsert({
          key: "criafy_last_oauth_log",
          value: JSON.stringify({
            timestamp: new Date().toISOString(),
            companyId,
            userId: user.id,
            foundPages,
            connectedAccounts: connectedAccounts.map(a => ({ id: a.id, username: a.username })),
            debugLogs
          }),
          description: "Log da última tentativa de OAuth do Instagram",
          updated_at: new Date().toISOString()
        }, { onConflict: "key" });
      } catch (_) {}

      if (connectedAccounts.length === 0) {
        return jsonResponse({
          success: false,
          error: "A Meta autorizou o aplicativo da Qualify, mas nenhuma conta profissional do Instagram pôde ser localizada. Reconecte e confira se o perfil profissional aparece entre os ativos autorizados.",
        }, 422);
      }

      return jsonResponse({
        success: true,
        count: connectedAccounts.length,
        accounts: connectedAccounts.map(({ access_token: _token, ...account }) => account),
        commentSubscriptions,
      });
    }

    // ==========================================
    // ACTION: Listar Todas as Contas do Sistema (Superadmin)
    // ==========================================
    if (action === "list-all-accounts") {
      const { data: accounts, error: accError } = await adminClient
        .from("criafy_instagram_accounts")
        .select("id, company_id, instagram_account_id, instagram_user_id, username, name, profile_picture_url, account_type, token_expires_at, connection_status, error_message, metadata, created_at, updated_at, company:companies(id, name)")
        .order("created_at", { ascending: false });

      if (accError) throw new Error(`Falha ao listar contas: ${accError.message}`);

      return jsonResponse({
        success: true,
        count: accounts?.length || 0,
        accounts: accounts || [],
      });
    }

    // ==========================================
    // ACTION: Gestão de Credenciais Meta (Superadmin)
    // ==========================================
    if (action === "save-meta-secret") {
      const { appId, secret } = body;
      if (secret && typeof secret === "string" && secret.trim().length >= 8) {
        await adminClient.from("platform_settings").upsert(
          {
            key: "instagram_app_secret",
            value: secret.trim(),
            description: "Meta App Secret para Criafy OAuth",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "key" }
        );
      }

      if (appId && typeof appId === "string" && appId.trim().length >= 5) {
        await adminClient.from("platform_settings").upsert(
          {
            key: "meta_app_id",
            value: appId.trim(),
            description: "Meta App ID Principal da Criafy",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "key" }
        );
      }

      return jsonResponse({ success: true, message: "Credenciais da Meta salvas com sucesso no banco de dados." });
    }

    if (action === "get-meta-secret-status") {
      let isConfigured = false;
      let masked: string | null = null;
      let configuredAppId: string | null = null;
      try {
        const { appId, appSecret } = await getInstagramCredentials(adminClient);
        configuredAppId = appId;
        if (appSecret && appSecret.length > 5) {
          isConfigured = true;
          masked = "••••••••••••" + appSecret.slice(-4);
        }
      } catch (_) {}

      return jsonResponse({ success: true, isConfigured, maskedSecret: masked, appId: configuredAppId });
    }

    // ==========================================
    // ACTION 3: Verify Token Health & Connection Status
    // ==========================================
    if (action === "check-token-status") {
      if (!accountId) throw new Error("AccountId is required");
      const { data: account, error: fetchError } = await adminClient
        .from("criafy_instagram_accounts")
        .select("*")
        .eq("id", accountId)
        .single();
      if (fetchError || !account) throw new Error(`Account not found: ${fetchError?.message || accountId}`);

      if (!account.access_token) {
        await adminClient
          .from("criafy_instagram_accounts")
          .update({ connection_status: "DISCONNECTED", error_message: "Access token ausente" })
          .eq("id", accountId);
        return jsonResponse({ success: true, status: "DISCONNECTED", valid: false });
      }

      let status = "CONNECTED";
      let errorMessage: string | null = null;
      try {
        const checkUrl = `https://graph.facebook.com/v21.0/${account.instagram_account_id}?fields=id,username&access_token=${encodeURIComponent(account.access_token)}`;
        const checkRes = await fetch(checkUrl);
        const checkData = await checkRes.json();
        if (checkData.error) {
          status = "EXPIRED";
          errorMessage = checkData.error.message;
        }
      } catch (error) {
        status = "EXPIRED";
        errorMessage = error instanceof Error ? error.message : "Meta token validation failed";
      }

      await adminClient
        .from("criafy_instagram_accounts")
        .update({ connection_status: status, error_message: errorMessage, updated_at: new Date().toISOString() })
        .eq("id", accountId);
      return jsonResponse({ success: true, status, valid: status === "CONNECTED", error: errorMessage });
    }

    // ==========================================
    // ACTION 4: Disconnect Account Token
    // ==========================================
    if (action === "disconnect-account") {
      if (!accountId) throw new Error("AccountId is required");
      const { error: updateError } = await adminClient
        .from("criafy_instagram_accounts")
        .update({
          connection_status: "DISCONNECTED",
          access_token: null,
          error_message: "Desconectado manualmente pelo usuário",
          updated_at: new Date().toISOString(),
        })
        .eq("id", accountId);
      if (updateError) throw new Error(`Unable to disconnect account: ${updateError.message}`);
      return jsonResponse({ success: true });
    }

    throw new Error(`Invalid action: ${action}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected OAuth error";
    console.error("[Criafy OAuth]", message);
    try {
      const supabaseUrl = requiredEnv("SUPABASE_URL");
      const supabaseServiceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
      const adminClient = createClient(supabaseUrl, supabaseServiceKey);
      await adminClient.from("platform_settings").upsert({
        key: "criafy_last_oauth_log",
        value: JSON.stringify({
          timestamp: new Date().toISOString(),
          status: "failed",
          error: message,
        }),
        description: "Log da última tentativa de OAuth do Instagram",
        updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
    } catch (_) {}
    return jsonResponse({ success: false, error: message }, 400);
  }
});
