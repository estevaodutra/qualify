// Bloco "Disparo em massa" (node_type "bulk_dispatch").
//
// Resolve um público (membros ativos de campanhas de grupo, ou leads com tags),
// cria um disparo em broadcast_campaigns/broadcast_recipients e inicia o motor de
// disparos (process-broadcast-campaign, run_now). O motor manda 1 lead por vez
// com intervalo aleatório anti-ban; o cron process-scheduled-messages envia os
// seguintes. Cada lead recebe o fluxo `targetWorkflowId` via start-workflow-for-leads.

const PAGE_SIZE = 1000;
const INSERT_CHUNK = 500;
// Um fluxo de grupos pode rodar uma vez por grupo (fan-out) no mesmo disparo
// agendado; esta janela evita criar um disparo duplicado para o mesmo bloco.
const DEDUPE_WINDOW_MS = 30 * 60 * 1000;
const MIN_DELAY_FLOOR_SECONDS = 60;

export interface BulkDispatchParams {
  supabaseUrl: string;
  serviceKey: string;
  config: Record<string, unknown>;
  companyId: string | null | undefined;
  userId: string | null | undefined;
  sourceWorkflowId: string | null | undefined;
  sourceWorkflowName: string | null | undefined;
  sourceNodeId: string;
  sourceExecutionId: string | null | undefined;
  fallbackInstanceId: string | null | undefined;
}

export interface BulkDispatchResult {
  status: "success" | "skipped" | "error";
  message: string;
  broadcastId?: string;
  details?: Record<string, unknown>;
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
// Mesmo critério da ação "Criar Lead": telefone real tem 10 a 13 dígitos (descarta LIDs).
const isValidPhone = (p: string) => p.length >= 10 && p.length <= 13;

async function fetchAllPages<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data || []) as T[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

// Pastas da página Groups -> grupos (group_campaigns.id) no momento da execução,
// somados aos grupos escolhidos avulsos.
async function expandGroupSelection(
  supabase: any,
  companyId: string,
  folderIds: string[],
  groupIds: string[],
): Promise<string[]> {
  const ids = new Set(groupIds);
  if (folderIds.length > 0) {
    const { data, error } = await supabase
      .from("group_folder_assignments")
      .select("group_id")
      .eq("company_id", companyId)
      .in("folder_id", folderIds);
    if (error) throw new Error(`Erro ao ler as pastas de grupos: ${error.message}`);
    for (const row of data || []) if (row.group_id) ids.add(row.group_id);
  }
  return [...ids];
}

async function resolveLeadsFromGroupCampaigns(
  supabase: any,
  companyId: string,
  userId: string,
  groupCampaignIds: string[],
  createMissingLeads: boolean,
  sourceLabel: string,
) {
  if (groupCampaignIds.length === 0) {
    return { leadIds: [] as string[], details: { groupCount: 0 } as Record<string, unknown> };
  }
  const members = await fetchAllPages<{ phone: string; name: string | null }>((from, to) =>
    supabase
      .from("group_members")
      .select("phone, name")
      .in("group_campaign_id", groupCampaignIds)
      .eq("status", "active")
      .order("id")
      .range(from, to)
  );

  // Telefones únicos e válidos
  const memberByPhone = new Map<string, string | null>();
  let invalidPhones = 0;
  for (const m of members) {
    const p = digits(m.phone);
    if (!isValidPhone(p)) { invalidPhones++; continue; }
    if (!memberByPhone.has(p)) memberByPhone.set(p, m.name || null);
  }

  // Leads da empresa indexados por telefone exato e pelos 8 últimos dígitos
  // (mesma regra de correspondência da ação "Criar Lead").
  const companyLeads = await fetchAllPages<{ id: string; phone: string | null }>((from, to) =>
    supabase
      .from("leads")
      .select("id, phone")
      .eq("company_id", companyId)
      .not("phone", "is", null)
      .order("created_at", { ascending: false })
      .range(from, to)
  );
  const byExact = new Map<string, string>();
  const bySuffix = new Map<string, string>();
  for (const l of companyLeads) {
    const p = digits(l.phone);
    if (!p) continue;
    if (!byExact.has(p)) byExact.set(p, l.id);
    if (p.length >= 8 && !bySuffix.has(p.slice(-8))) bySuffix.set(p.slice(-8), l.id);
  }

  const leadIds = new Set<string>();
  const missing: Array<{ phone: string; name: string | null }> = [];
  for (const [phone, name] of memberByPhone) {
    const id = byExact.get(phone) || bySuffix.get(phone.slice(-8));
    if (id) leadIds.add(id);
    else missing.push({ phone, name });
  }

  let createdLeads = 0;
  if (createMissingLeads && missing.length > 0) {
    for (let i = 0; i < missing.length; i += INSERT_CHUNK) {
      const chunk = missing.slice(i, i + INSERT_CHUNK).map((m) => ({
        company_id: companyId,
        user_id: userId,
        name: m.name || m.phone,
        phone: m.phone,
        source_name: sourceLabel,
      }));
      const { data, error } = await supabase.from("leads").insert(chunk).select("id");
      if (error) throw new Error(`Erro ao cadastrar membros como leads: ${error.message}`);
      for (const row of data || []) leadIds.add(row.id);
      createdLeads += (data || []).length;
    }
  }

  return {
    leadIds: [...leadIds],
    details: {
      groupCount: groupCampaignIds.length,
      members: members.length,
      uniqueValidPhones: memberByPhone.size,
      invalidPhones,
      matchedLeads: memberByPhone.size - missing.length,
      createdLeads,
      skippedWithoutLead: createMissingLeads ? 0 : missing.length,
    },
  };
}

async function resolveLeadsFromTags(supabase: any, companyId: string, tags: string[], matchMode: string) {
  const rows = await fetchAllPages<{ id: string }>((from, to) => {
    let q = supabase.from("leads").select("id").eq("company_id", companyId).not("phone", "is", null);
    q = matchMode === "ALL" ? q.contains("tags", tags) : q.overlaps("tags", tags);
    return q.order("created_at", { ascending: true }).range(from, to);
  });
  return { leadIds: rows.map((r) => r.id), details: { matchedLeads: rows.length } };
}

export async function runBulkDispatch(supabase: any, p: BulkDispatchParams): Promise<BulkDispatchResult> {
  const cfg = p.config || {};
  const audienceSource = (cfg.audienceSource as string) || "group_campaign";
  const groupFolderIds = ((cfg.groupFolderIds as string[]) || []).filter(Boolean);
  const groupCampaignIds = ((cfg.groupCampaignIds as string[]) || []).filter(Boolean);
  const tags = ((cfg.tags as string[]) || []).filter(Boolean);
  const tagMatchMode = (cfg.tagMatchMode as string) === "ALL" ? "ALL" : "ANY";
  const createMissingLeads = cfg.createMissingLeads !== false;
  let targetWorkflowId = (cfg.targetWorkflowId as string) || "";
  const targetWorkflowName = (cfg.targetWorkflowName as string) || "Workflow";

  if (!p.companyId || !p.userId) {
    return { status: "error", message: "Empresa ou usuário do fluxo não identificado." };
  }
  if (!targetWorkflowId) {
    return { status: "skipped", message: "Nenhum fluxo de mensagem configurado no bloco." };
  }
  if (audienceSource === "group_campaign" && groupCampaignIds.length === 0 && groupFolderIds.length === 0) {
    return { status: "skipped", message: "Nenhuma pasta ou grupo selecionado." };
  }
  if (audienceSource === "tags" && tags.length === 0) {
    return { status: "skipped", message: "Nenhuma tag selecionada." };
  }

  // Aceita tanto o id de message_sequences quanto o de workflow_definitions.
  const { data: wfDef } = await supabase
    .from("workflow_definitions")
    .select("source_id")
    .eq("id", targetWorkflowId)
    .maybeSingle();
  if (wfDef?.source_id) targetWorkflowId = wfDef.source_id;

  if (targetWorkflowId === p.sourceWorkflowId) {
    return { status: "error", message: "O fluxo da mensagem não pode ser o próprio fluxo do disparo em massa." };
  }

  // Idempotência: o mesmo bloco já criou um disparo há pouco (fan-out por grupo).
  const { data: recent } = await supabase
    .from("broadcast_campaigns")
    .select("id")
    .contains("audience_filters", { sourceNodeId: p.sourceNodeId })
    .gte("created_at", new Date(Date.now() - DEDUPE_WINDOW_MS).toISOString())
    .limit(1);
  if (recent && recent.length > 0) {
    return {
      status: "skipped",
      message: "Este bloco já criou um disparo nos últimos 30 minutos.",
      broadcastId: recent[0].id,
    };
  }

  const now = new Date();
  const stamp = now.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const sourceLabel = `Disparo em massa: ${p.sourceWorkflowName || "Workflow"}`;

  const resolved = audienceSource === "tags"
    ? await resolveLeadsFromTags(supabase, p.companyId, tags, tagMatchMode)
    : await resolveLeadsFromGroupCampaigns(
        supabase,
        p.companyId,
        p.userId,
        await expandGroupSelection(supabase, p.companyId, groupFolderIds, groupCampaignIds),
        createMissingLeads,
        sourceLabel,
      );

  if (audienceSource === "group_campaign" && resolved.leadIds.length === 0 && (resolved.details as any)?.groupCount === 0) {
    return { status: "skipped", message: "As pastas selecionadas não têm grupos.", details: resolved.details };
  }

  if (resolved.leadIds.length === 0) {
    return { status: "skipped", message: "Nenhum lead encontrado para o público configurado.", details: resolved.details };
  }

  const minDelaySeconds = Math.max(MIN_DELAY_FLOOR_SECONDS, Number(cfg.minDelaySeconds ?? 180) || 0);
  const maxDelaySeconds = Math.max(minDelaySeconds, Number(cfg.maxDelaySeconds ?? 300) || 0);
  const total = resolved.leadIds.length;

  const { data: campaign, error: campaignError } = await supabase
    .from("broadcast_campaigns")
    .insert({
      company_id: p.companyId,
      user_id: p.userId,
      name: `${p.sourceWorkflowName || "Workflow"} · ${stamp}`,
      description: `Criado pelo bloco "Disparo em massa" do fluxo ${p.sourceWorkflowName || p.sourceWorkflowId}. Fluxo enviado: ${targetWorkflowName}.`,
      workflow_id: targetWorkflowId,
      instance_id: (cfg.instanceId as string) || p.fallbackInstanceId || null,
      status: "running",
      scheduled_at: now.toISOString(),
      distribution_mode: "immediate",
      daily_limit: total,
      min_delay_seconds: minDelaySeconds,
      max_delay_seconds: maxDelaySeconds,
      // Sem janela de horário: o disparo nasce do horário do gatilho (ex.: 20:10).
      send_time_start: "00:00",
      send_time_end: "23:59",
      workdays_only: false,
      audience_filters: {
        source: "workflow_bulk_dispatch",
        sourceWorkflowId: p.sourceWorkflowId,
        sourceNodeId: p.sourceNodeId,
        sourceExecutionId: p.sourceExecutionId,
        audienceSource,
        groupFolderIds,
        groupCampaignIds,
        tags,
        tagMatchMode,
        minDelaySeconds,
        maxDelaySeconds,
      },
      total_leads: total,
      pending_count: total,
      sent_count: 0,
      failed_count: 0,
      started_at: now.toISOString(),
    })
    .select("id")
    .single();

  if (campaignError || !campaign) {
    return { status: "error", message: `Erro ao criar disparo: ${campaignError?.message || "desconhecido"}` };
  }

  for (let i = 0; i < resolved.leadIds.length; i += INSERT_CHUNK) {
    const chunk = resolved.leadIds.slice(i, i + INSERT_CHUNK).map((leadId) => ({
      broadcast_id: campaign.id,
      company_id: p.companyId,
      lead_id: leadId,
      batch_index: 1,
      status: "pending",
    }));
    const { error } = await supabase.from("broadcast_recipients").insert(chunk);
    if (error) {
      await supabase
        .from("broadcast_campaigns")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("id", campaign.id);
      return { status: "error", message: `Erro ao gerar fila do disparo: ${error.message}`, broadcastId: campaign.id };
    }
  }

  // Inicia o motor: agenda os leads 1 a 1 e envia o primeiro agora.
  let runResult: unknown = null;
  try {
    const res = await fetch(`${p.supabaseUrl}/functions/v1/process-broadcast-campaign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.serviceKey}` },
      body: JSON.stringify({ broadcastId: campaign.id, action: "run_now" }),
    });
    runResult = await res.json().catch(() => ({ status: res.status }));
  } catch (err) {
    // O cron (process-scheduled-messages) também processa disparos "running".
    runResult = { warning: `Falha ao iniciar agora, o cron seguirá o disparo: ${(err as Error)?.message || err}` };
  }

  return {
    status: "success",
    message: `Disparo criado para ${total} lead(s).`,
    broadcastId: campaign.id,
    details: { ...resolved.details, total, minDelaySeconds, maxDelaySeconds, targetWorkflowId, runResult },
  };
}
