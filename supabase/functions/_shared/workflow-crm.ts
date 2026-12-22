/**
 * Ações de CRM e Mapeamento de Campos dos fluxos. Recebe o cliente do Supabase por parâmetro e não usa
 * nada do Deno, para os testes rodarem o mesmo código da produção.
 *
 * Todo erro do banco volta como erro do bloco. Antes era ignorado e o bloco aparecia como "sucesso".
 */
// deno-lint-ignore-file no-explicit-any
import {
  canonicalAction,
  coerceColumnValue,
  hasVariable,
  isEngineAction,
  isUuid,
  parseFlexibleNumber,
  replaceTokens,
  resolveMappingDestination,
} from "./workflow-rules.ts";

type Dict = Record<string, any>;

const digits = (value: unknown): string => String(value ?? "").replace(/\D/g, "");

/** DDD + 8 dígitos finais: ignora o 55 e o nono dígito, que variam entre WhatsApp e cadastro. */
function phoneCore(value: unknown): string {
  let phone = digits(value);
  if (phone.length >= 12 && phone.startsWith("55")) phone = phone.slice(2);
  if (phone.length === 11 && phone[2] === "9") phone = phone.slice(0, 2) + phone.slice(3);
  return phone;
}

/** Mesmo número? Só os 8 finais não bastam quando os dois têm DDD: seriam pessoas diferentes. */
export function samePhone(a: unknown, b: unknown): boolean {
  const x = phoneCore(a);
  const y = phoneCore(b);
  if (x.length < 8 || y.length < 8) return false;
  if (x === y) return true;
  return (x.length < 10 || y.length < 10) && x.slice(-8) === y.slice(-8);
}

export function isRealPhone(phone: unknown): boolean {
  const length = digits(phone).length;
  return length >= 10 && length <= 13;
}

export async function findWorkflowLead(
  supabase: any,
  params: { companyId?: string | null; leadId?: string | null; phone?: string | null },
): Promise<Dict | null> {
  const { companyId, leadId } = params;
  if (isUuid(leadId)) {
    const { data, error } = await supabase.from("leads").select("*").eq("id", leadId).maybeSingle();
    if (error) throw new Error(`Falha ao buscar o lead: ${error.message}`);
    if (data && (!data.company_id || !companyId || data.company_id === companyId)) return data;
  }
  const phone = digits(params.phone);
  if (!companyId || phone.length < 8) return null;

  const { data, error } = await supabase
    .from("leads")
    .select("*")
    .eq("company_id", companyId)
    .ilike("phone", `%${phone.slice(-8)}`)
    .limit(20);
  if (error) throw new Error(`Falha ao buscar o lead: ${error.message}`);
  const rows: Dict[] = data || [];
  return rows.find((row) => digits(row.phone) === phone) || rows.find((row) => samePhone(row.phone, phone)) || null;
}

export interface DealEvent {
  dealId: string;
  pipelineId: string;
  stageId: string;
  leadId: string;
  leadName?: string | null;
  leadPhone?: string | null;
}

export interface CrmResult {
  status: "success" | "skipped" | "error";
  message: string;
  leadId?: string | null;
  dealIds: string[];
  /** Negócios criados/movidos: quem chama dispara os fluxos que ouvem a etapa. */
  dealEvents: DealEvent[];
}

export interface CrmTarget {
  companyId: string | null | undefined;
  userId?: string | null;
  leadId?: string | null;
  phone?: string | null;
  name?: string | null;
  /** Negócio que iniciou o fluxo (gatilho de etapa), se houver. */
  dealId?: string | null;
  respondentJid?: string | null;
  defaultSource?: string;
}

const uniq = (values: unknown[]): string[] => Array.from(new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean)));

export async function runCrmAction(
  supabase: any,
  rawActionType: string,
  params: Dict,
  target: CrmTarget,
  replace: (text: string) => string,
): Promise<CrmResult> {
  const actionType = canonicalAction(rawActionType);
  const dealIds: string[] = [];
  const dealEvents: DealEvent[] = [];
  let leadId: string | null = null;

  const result = (status: CrmResult["status"], message: string): CrmResult => ({ status, message, leadId, dealIds, dealEvents });
  const check = (error: any, doing: string) => {
    if (error) throw new Error(`Falha ao ${doing}: ${error.message || JSON.stringify(error)}`);
  };
  const text = (value: unknown): string => (value === undefined || value === null ? "" : replace(String(value)).trim());

  if (!isEngineAction(actionType)) return result("error", `A ação "${rawActionType}" ainda não existe no sistema.`);
  const companyId = target.companyId;
  if (!companyId) return result("error", "O fluxo não está ligado a nenhuma empresa.");

  const jidDigits = digits(String(target.respondentJid || "").split("@")[0]);
  const isLid = (phone: string) => String(target.respondentJid || "").includes("@lid") && phone === jidDigits;

  const insertLead = async (values: Dict): Promise<Dict> => {
    const { data, error } = await supabase
      .from("leads")
      .insert({ company_id: companyId, user_id: target.userId || null, ...values })
      .select("*")
      .maybeSingle();
    check(error, "criar o lead");
    if (!data) throw new Error("Falha ao criar o lead: o banco não devolveu o registro.");
    return data;
  };

  try {
    // ===== Ações que não dependem do lead =====
    if (actionType === "create_tag") {
      const name = text(params.tagName || params.name);
      if (!name) return result("error", "Informe o nome da tag.");
      const { data: tags, error } = await supabase.from("tags").select("id, name").eq("company_id", companyId);
      check(error, "buscar as tags");
      if ((tags || []).some((tag: Dict) => String(tag.name).trim().toLowerCase() === name.toLowerCase())) {
        return result("success", `A tag "${name}" já existia.`);
      }
      const { error: insertError } = await supabase.from("tags").insert({ company_id: companyId, name, color: params.color || "#8A3CFF" });
      check(insertError, "criar a tag");
      return result("success", `Tag "${name}" criada.`);
    }

    if (actionType === "create_lead") {
      const phone = digits(text(params.phone) || target.phone);
      if (!isRealPhone(phone) || isLid(phone)) {
        return result("error", `Não dá para criar o lead: telefone ausente ou inválido ("${phone}").`);
      }
      const name = text(params.name) || target.name || null;
      const tags = uniq((Array.isArray(params.tags) ? params.tags : []).map(text));
      const existing = await findWorkflowLead(supabase, { companyId, phone });
      if (!existing) {
        const created = await insertLead({
          name,
          phone,
          email: text(params.email) || null,
          document: digits(text(params.cpf)) || null,
          source_name: text(params.source) || target.defaultSource || "Workflow",
          company_name: text(params.companyName) || null,
          tags,
        });
        leadId = created.id;
        return result("success", "Lead criado.");
      }
      leadId = existing.id;
      const updates: Dict = {};
      if ((!existing.name || existing.name === existing.phone) && name && name !== phone) updates.name = name;
      if (tags.length > 0) updates.tags = uniq([...(existing.tags || []), ...tags]);
      if (Object.keys(updates).length > 0) {
        const { error } = await supabase.from("leads").update(updates).eq("id", existing.id);
        check(error, "atualizar o lead");
      }
      return result("success", "O lead já existia.");
    }

    // ===== Ações sobre o lead do fluxo =====
    let lead = await findWorkflowLead(supabase, { companyId, leadId: target.leadId, phone: target.phone });
    if (!lead && actionType === "create_deal") {
      const phone = digits(target.phone);
      if (isRealPhone(phone) && !isLid(phone)) {
        lead = await insertLead({ name: target.name || null, phone, source_name: "Criar Negócio (Workflow)" });
      }
    }
    if (!lead) return result("error", "Nenhum lead encontrado para este contato.");
    leadId = lead.id;

    const updateLead = async (values: Dict, doing: string) => {
      const { error } = await supabase.from("leads").update(values).eq("id", lead!.id);
      check(error, doing);
    };
    const dealTitle = () => `Negócio - ${lead!.name || target.name || lead!.phone || "sem nome"}`;

    const loadDeals = async (statuses: string[]): Promise<Dict[]> => {
      const { data, error } = await supabase
        .from("deals")
        .select("*")
        .eq("company_id", companyId)
        .eq("lead_id", lead!.id)
        .in("status", statuses)
        .order("created_at", { ascending: true });
      check(error, "buscar os negócios do lead");
      return (data || []).filter((deal: Dict) => !deal.deleted_at);
    };
    /** Fluxo iniciado por um negócio age nele; senão, em todos os abertos do lead. */
    const openDeals = async (): Promise<Dict[]> => {
      const deals = await loadDeals(["open"]);
      const own = deals.filter((deal) => deal.id === target.dealId);
      return own.length > 0 ? own : deals;
    };
    const updateDeals = async (deals: Dict[], values: Dict, doing: string) => {
      const ids = deals.map((deal) => deal.id);
      const { error } = await supabase.from("deals").update(values).in("id", ids);
      check(error, doing);
      dealIds.push(...ids);
    };
    const NO_OPEN_DEAL = "O lead não tem negócio aberto.";

    switch (actionType) {
      case "delete_lead": {
        if (params.confirmed !== true) return result("error", "Marque a confirmação de exclusão no bloco.");
        const { error } = await supabase.from("leads").delete().eq("id", lead.id);
        check(error, "excluir o lead");
        leadId = null;
        return result("success", "Lead excluído.");
      }
      case "add_lead_tags":
      case "remove_lead_tags": {
        const tags = uniq((Array.isArray(params.tags) ? params.tags : [params.tag]).map(text));
        if (tags.length === 0) return result("error", "Nenhuma tag selecionada no bloco.");
        const current: string[] = lead.tags || [];
        const adding = actionType === "add_lead_tags";
        await updateLead({ tags: adding ? uniq([...current, ...tags]) : current.filter((tag) => !tags.includes(tag)) }, "atualizar as tags");
        return result("success", `Tags ${adding ? "adicionadas" : "removidas"}: ${tags.join(", ")}.`);
      }
      case "add_lead_comment": {
        const content = text(params.comment);
        if (!content) return result("error", "O comentário está vazio.");
        const { error } = await supabase.from("lead_notes").insert({ company_id: companyId, lead_id: lead.id, content });
        check(error, "salvar o comentário");
        return result("success", "Comentário adicionado.");
      }
      case "transfer_lead_assignee": {
        if (!params.assigneeId) return result("error", "Nenhum atendente selecionado no bloco.");
        await updateLead({ owner_id: params.assigneeId }, "transferir o lead");
        return result("success", "Lead transferido.");
      }
      case "remove_lead_assignee":
        await updateLead({ owner_id: null }, "remover o atendente do lead");
        return result("success", "Atendente removido do lead.");

      case "create_deal": {
        const { pipelineId, stageId } = params;
        if (!pipelineId || !stageId) return result("error", "Selecione a pipeline e a etapa no bloco.");
        const existing = (await loadDeals(["open"])).find((deal) => deal.pipeline_id === pipelineId);
        if (existing) {
          dealIds.push(existing.id);
          return result("success", "O lead já tinha um negócio aberto nesta pipeline.");
        }
        const { data, error } = await supabase
          .from("deals")
          .insert({
            company_id: companyId,
            lead_id: lead.id,
            pipeline_id: pipelineId,
            stage_id: stageId,
            title: text(params.title) || dealTitle(),
            value: parseFlexibleNumber(typeof params.value === "string" ? text(params.value) : params.value) ?? 0,
            owner_id: params.assigneeId || lead.owner_id || null,
            status: "open",
          })
          .select()
          .single();
        check(error, "criar o negócio");
        dealIds.push(data.id);
        dealEvents.push({ dealId: data.id, pipelineId, stageId, leadId: lead.id, leadName: lead.name, leadPhone: lead.phone });
        return result("success", "Negócio criado.");
      }
      case "move_deal_stage": {
        const stageId = params.stageId || params.stage_id;
        if (!stageId) return result("error", "Selecione a etapa de destino no bloco.");
        const deals = await loadDeals(["open"]); // do mais antigo para o mais novo
        if (deals.length === 0) return result("skipped", NO_OPEN_DEAL);
        const [oldest, ...duplicates] = deals;
        const pipelineId = params.pipelineId || oldest.pipeline_id;
        await updateDeals([oldest], { stage_id: stageId, pipeline_id: pipelineId }, "mover o negócio");
        if (params.unify_deals !== false && duplicates.length > 0) {
          const { error } = await supabase.from("deals").delete().in("id", duplicates.map((deal) => deal.id));
          check(error, "unificar os negócios");
        }
        dealEvents.push({ dealId: oldest.id, pipelineId, stageId, leadId: lead.id, leadName: lead.name, leadPhone: lead.phone });
        return result("success", "Negócio movido de etapa.");
      }
      case "win_deal": {
        const deals = await openDeals();
        if (deals.length === 0) return result("skipped", NO_OPEN_DEAL);
        await updateDeals(deals, { status: "won", won_at: new Date().toISOString() }, "ganhar o negócio");
        return result("success", "Negócio marcado como ganho.");
      }
      case "lose_deal": {
        const deals = await openDeals();
        if (deals.length === 0) return result("skipped", NO_OPEN_DEAL);
        const reason = text(params.lossReasonId);
        await updateDeals(
          deals,
          { status: "lost", lost_at: new Date().toISOString(), ...(isUuid(reason) ? { lost_reason_id: reason } : {}) },
          "perder o negócio",
        );
        if (reason && !isUuid(reason)) {
          // A tela aceita texto livre e a coluna só guarda ID: o motivo vai para o histórico do lead.
          const { error } = await supabase.from("lead_notes").insert({
            company_id: companyId, lead_id: lead.id, deal_id: deals[0].id, content: `Motivo da perda: ${reason}`,
          });
          check(error, "salvar o motivo da perda");
        }
        return result("success", "Negócio marcado como perdido.");
      }
      case "restore_deal": {
        const closed = await loadDeals(["won", "lost"]);
        const closedAt = (deal: Dict) => String(deal.won_at || deal.lost_at || deal.updated_at || deal.created_at || "");
        const deal = closed.find((d) => d.id === target.dealId) || closed.sort((a, b) => closedAt(b).localeCompare(closedAt(a)))[0];
        if (!deal) return result("skipped", "O lead não tem negócio ganho ou perdido.");
        await updateDeals([deal], { status: "open", won_at: null, lost_at: null, lost_reason_id: null }, "restaurar o negócio");
        return result("success", "Negócio restaurado.");
      }
      case "transfer_deal_assignee":
      case "remove_deal_assignee": {
        const transferring = actionType === "transfer_deal_assignee";
        if (transferring && !params.assigneeId) return result("error", "Nenhum atendente selecionado no bloco.");
        const deals = await openDeals();
        if (deals.length === 0) return result("skipped", NO_OPEN_DEAL);
        await updateDeals(deals, { owner_id: transferring ? params.assigneeId : null }, "alterar o atendente do negócio");
        return result("success", transferring ? "Negócio transferido." : "Atendente removido do negócio.");
      }
      case "duplicate_deal": {
        const deals = await openDeals();
        const source = deals[deals.length - 1];
        if (!source) return result("skipped", NO_OPEN_DEAL);
        const { data, error } = await supabase
          .from("deals")
          .insert({
            company_id: companyId,
            lead_id: lead.id,
            pipeline_id: source.pipeline_id,
            stage_id: source.stage_id,
            title: `${source.title} (cópia)`,
            description: source.description ?? null,
            value: source.value ?? 0,
            owner_id: source.owner_id ?? null,
            status: "open",
          })
          .select()
          .single();
        check(error, "duplicar o negócio");
        dealIds.push(data.id);
        return result("success", "Negócio duplicado.");
      }
      case "delete_deal": {
        if (params.confirmed !== true) return result("error", "Marque a confirmação de exclusão no bloco.");
        const deals = await openDeals(); // ganhos e perdidos são histórico: não entram
        if (deals.length === 0) return result("skipped", NO_OPEN_DEAL);
        const ids = deals.map((deal) => deal.id);
        const { error } = await supabase.from("deals").delete().in("id", ids);
        check(error, "excluir o negócio");
        dealIds.push(...ids);
        return result("success", "Negócio excluído.");
      }
      default:
        return result("error", `A ação "${rawActionType}" ainda não existe no sistema.`);
    }
  } catch (err) {
    return result("error", err instanceof Error ? err.message : String(err));
  }
}

// ============= Mapeamento de Campos =============

export function applyTransform(value: string, transform?: string | null): string {
  switch (transform) {
    case "uppercase": return value.toUpperCase();
    case "lowercase": return value.toLowerCase();
    case "trim": return value.replace(/\s+/g, " ").trim();
    // \b não conhece acento: "joão" virava "JoãO".
    case "capitalize": return value.replace(/(^|[\s\-/(])(\p{L})/gu, (_all, before, letter) => before + letter.toUpperCase());
    case "numbers_only": return digits(value);
    case "format_phone_br": {
      const phone = digits(value);
      return phone.length >= 10 && phone.length <= 11 ? `55${phone}` : phone;
    }
    default: return value;
  }
}

export interface MappingResult extends CrmResult {
  /** Telefone que passou a valer para o contato, quando o mapeamento o alterou. */
  phone?: string | null;
}

export async function runFieldMapping(
  supabase: any,
  mappings: Array<{ source?: string; targetType?: string; targetField?: string; transform?: string }>,
  target: CrmTarget,
  context: Dict,
  resolveSource: (source: string) => string,
): Promise<MappingResult> {
  const dealIds: string[] = [];
  const dealEvents: DealEvent[] = [];
  const problems: string[] = [];
  const empty: string[] = [];
  let leadId: string | null = null;
  let mappedPhone: string | null = null;
  const done = (status: CrmResult["status"], message: string): MappingResult => ({ status, message, leadId, dealIds, dealEvents, phone: mappedPhone });
  const check = (error: any, doing: string) => {
    if (error) throw new Error(`Falha ao ${doing}: ${error.message || JSON.stringify(error)}`);
  };

  const leadUpdates: Dict = {};
  const customUpdates: Dict = {};
  const dealUpdates: Dict = {};
  let newTags: string[] = [];
  context.customFields = context.customFields || {};

  for (const mapping of mappings) {
    const destination = resolveMappingDestination(mapping.targetField, mapping.targetType);
    if (!destination) {
      problems.push(mapping.targetField ? `o destino "${mapping.targetField}" não pode ser gravado` : "há um mapeamento sem campo de destino");
      continue;
    }
    const source = mapping.source || "";
    const value = applyTransform(replaceTokens(resolveSource(source), () => ""), mapping.transform);
    // Variável sem valor nesta execução: mantém o que já está no cadastro em vez de apagar.
    if (!value.trim() && (hasVariable(source) || /^(body|headers|query_params)\./.test(source.trim()))) {
      empty.push(String(mapping.targetField));
      continue;
    }

    if (destination.kind === "lead_custom") {
      customUpdates[destination.key] = value;
      context.customFields[destination.key] = value;
    } else if (destination.kind === "variable") {
      context.customFields[destination.key] = value;
    } else if (destination.kind === "lead_tags") {
      newTags = uniq([...newTags, ...value.split(",")]);
    } else if (destination.kind === "conversation_phone" || (destination.kind === "lead" && destination.column === "phone")) {
      const phone = digits(value);
      if (!isRealPhone(phone)) {
        problems.push(`o telefone "${value}" é inválido`);
        continue;
      }
      mappedPhone = phone;
      context.respondentPhone = phone;
      if (destination.kind === "lead") {
        leadUpdates.phone = phone;
        context.customFields.phone = phone;
      }
    } else {
      const coerced = coerceColumnValue(destination.column, value);
      if (coerced.ok === false) {
        problems.push(`${destination.column}: ${coerced.error}`);
        continue;
      }
      if (destination.kind === "deal") {
        dealUpdates[destination.column] = coerced.value;
      } else {
        leadUpdates[destination.column] = coerced.value;
        context.customFields[destination.column] = value;
        if (destination.column === "name") context.respondentName = value;
      }
    }
  }

  try {
    const touchesLead = Object.keys(leadUpdates).length > 0 || Object.keys(customUpdates).length > 0 || newTags.length > 0;
    const touchesDeal = Object.keys(dealUpdates).length > 0;

    if (touchesLead || touchesDeal) {
      if (!target.companyId) return done("error", "O fluxo não está ligado a nenhuma empresa.");
      let lead = await findWorkflowLead(supabase, {
        companyId: target.companyId,
        leadId: target.leadId,
        phone: target.phone || mappedPhone,
      });
      if (!lead) {
        const phone = mappedPhone || digits(target.phone);
        if (!isRealPhone(phone)) return done("error", "Nenhum lead encontrado e não há telefone válido para criar um.");
        const { data, error } = await supabase
          .from("leads")
          .insert({
            company_id: target.companyId,
            user_id: target.userId || null,
            phone,
            name: context.respondentName || target.name || phone,
            custom_fields: {},
          })
          .select("*")
          .maybeSingle();
        check(error, "criar o lead");
        lead = data;
      }
      if (!lead) return done("error", "Falha ao criar o lead.");
      leadId = lead.id;

      if (touchesLead) {
        const updates: Dict = { ...leadUpdates };
        if (Object.keys(customUpdates).length > 0) updates.custom_fields = { ...(lead.custom_fields || {}), ...customUpdates };
        if (newTags.length > 0) updates.tags = uniq([...(lead.tags || []), ...newTags]);
        const { error } = await supabase.from("leads").update(updates).eq("id", lead.id);
        check(error, "atualizar o lead");
        Object.assign(lead, updates);
      }

      if (touchesDeal) {
        const { data: openDeals, error } = await supabase
          .from("deals")
          .select("*")
          .eq("company_id", target.companyId)
          .eq("lead_id", lead.id)
          .eq("status", "open")
          .order("created_at", { ascending: false });
        check(error, "buscar o negócio");
        const deal = (openDeals || []).find((d: Dict) => d.id === target.dealId) || (openDeals || [])[0];

        // Etapa define a pipeline: gravar uma sem a outra deixava o negócio fora de qualquer funil.
        if (dealUpdates.stage_id && !dealUpdates.pipeline_id) {
          const { data: stage, error: stageError } = await supabase
            .from("pipeline_stages").select("pipeline_id").eq("id", dealUpdates.stage_id).maybeSingle();
          check(stageError, "buscar a etapa");
          if (!stage) throw new Error("a etapa mapeada não existe");
          dealUpdates.pipeline_id = stage.pipeline_id;
        }
        if (dealUpdates.status === "won") dealUpdates.won_at = new Date().toISOString();
        if (dealUpdates.status === "lost") dealUpdates.lost_at = new Date().toISOString();

        let saved: Dict;
        if (deal) {
          const { error: updateError } = await supabase.from("deals").update(dealUpdates).eq("id", deal.id);
          check(updateError, "atualizar o negócio");
          saved = { ...deal, ...dealUpdates };
        } else {
          if (!dealUpdates.pipeline_id || !dealUpdates.stage_id) {
            throw new Error("o lead não tem negócio aberto; para criar um, mapeie também a etapa ou use a ação Criar negócio antes");
          }
          const { data: created, error: insertError } = await supabase
            .from("deals")
            .insert({
              title: `Negócio ${lead.name || lead.phone}`,
              value: 0,
              status: "open",
              ...dealUpdates,
              company_id: target.companyId,
              lead_id: lead.id,
            })
            .select("*")
            .single();
          check(insertError, "criar o negócio");
          saved = created;
        }
        dealIds.push(saved.id);
        if ((dealUpdates.stage_id || dealUpdates.pipeline_id) && saved.pipeline_id && saved.stage_id) {
          dealEvents.push({
            dealId: saved.id, pipelineId: saved.pipeline_id, stageId: saved.stage_id,
            leadId: lead.id, leadName: lead.name, leadPhone: lead.phone,
          });
        }
      }
    }
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  }

  return problems.length > 0
    ? done("error", `Mapeamento com problema: ${uniq(problems).join("; ")}.`)
    : done("success", empty.length > 0 ? `Campos gravados. Sem valor nesta execução: ${empty.join(", ")}.` : "Campos gravados.");
}

// ============= Variáveis do cadastro =============

/** Busca o que as variáveis precisam: lead, responsável, negócio aberto, etapa e grupo. */
export async function loadVariableSources(
  supabase: any,
  target: { companyId?: string | null; leadId?: string | null; phone?: string | null; dealId?: string | null; groupJid?: string | null },
): Promise<Dict> {
  const sources: Dict = {};
  const lead = await findWorkflowLead(supabase, target);
  if (lead) {
    sources.lead = lead;
    if (lead.owner_id) {
      const { data: owner } = await supabase.from("profiles").select("full_name, email").eq("id", lead.owner_id).maybeSingle();
      sources.ownerName = owner?.full_name || owner?.email || null;
    }
    const { data: deals } = await supabase
      .from("deals").select("*").eq("lead_id", lead.id).eq("status", "open").order("created_at", { ascending: false });
    const deal = (deals || []).find((d: Dict) => d.id === target.dealId) || (deals || [])[0];
    if (deal) {
      sources.deal = deal;
      if (deal.stage_id) {
        const { data: stage } = await supabase.from("pipeline_stages").select("name").eq("id", deal.stage_id).maybeSingle();
        sources.stageName = stage?.name || null;
      }
    }
  }
  if (target.groupJid) {
    const { data: groups } = await supabase
      .from("group_campaigns").select("group_name, group_description, name").eq("group_jid", target.groupJid).limit(1);
    const group = groups?.[0];
    sources.group = { jid: target.groupJid, name: group?.group_name || group?.name || null, description: group?.group_description || null };
  }
  return sources;
}
