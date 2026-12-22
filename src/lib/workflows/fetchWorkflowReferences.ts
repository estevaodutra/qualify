import { supabase } from "@/integrations/supabase/client";
import type { WorkflowReferences } from "./validateWorkflow";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/**
 * Cadastros usados para achar referência quebrada (funil apagado, conexão removida...). Consulta que
 * falha ou volta vazia vira "não sei": sem permissão de leitura o banco devolve lista vazia, e acusar
 * tudo como apagado impediria de ativar um fluxo certo.
 */
export async function fetchWorkflowReferences(companyId: string): Promise<WorkflowReferences> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any;
  const orShared = `company_id.eq.${companyId},company_id.is.null`;
  const read = async (query: PromiseLike<{ data: Row[] | null; error: unknown }>): Promise<Row[] | null> => {
    try {
      const { data, error } = await query;
      return error ? null : data || [];
    } catch {
      return null;
    }
  };

  const [pipelines, instances, definitions, sequences, departments, members, fields] = await Promise.all([
    read(db.from("pipelines").select("id").eq("company_id", companyId)),
    read(db.from("instances").select("id, name, status").eq("company_id", companyId)),
    read(db.from("workflow_definitions").select("id, source_id").or(orShared)),
    read(db.from("message_sequences").select("id, name, active, trigger_type").or(orShared)),
    read(db.from("departments").select("id").or(orShared)),
    read(db.from("company_members").select("user_id").eq("company_id", companyId).eq("is_active", true)),
    read(db.from("custom_fields_metadata").select("key, name").eq("company_id", companyId)),
  ]);

  const pipelineIds = (pipelines || []).map((p) => p.id);
  const sequenceIds = (sequences || []).map((s) => s.id);
  const [stages, triggerNodes] = await Promise.all([
    pipelineIds.length > 0 ? read(db.from("pipeline_stages").select("id, pipeline_id").in("pipeline_id", pipelineIds)) : null,
    sequenceIds.length > 0
      ? read(db.from("sequence_nodes").select("sequence_id, config").eq("node_type", "trigger").in("sequence_id", sequenceIds))
      : null,
  ]);

  return buildWorkflowReferences({ pipelines, stages, instances, definitions, sequences, triggerNodes, departments, members, fields });
}

export function buildWorkflowReferences(rows: {
  pipelines: Row[] | null; stages: Row[] | null; instances: Row[] | null; definitions: Row[] | null;
  sequences: Row[] | null; triggerNodes: Row[] | null; departments: Row[] | null; members: Row[] | null; fields: Row[] | null;
}): WorkflowReferences {
  const ids = (list: Row[] | null, column = "id") => (list && list.length > 0 ? new Set<string>(list.map((r) => r[column])) : undefined);

  let workflows: WorkflowReferences["workflows"];
  if (rows.sequences && rows.sequences.length > 0 && rows.definitions && rows.triggerNodes) {
    const byAction = new Set<string>();
    for (const node of rows.triggerNodes) {
      const types = [node.config?.triggerType, ...(Array.isArray(node.config?.triggers) ? node.config.triggers.map((t: Row) => t?.type) : [])];
      if (types.includes("action")) byAction.add(node.sequence_id);
    }
    workflows = new Map();
    for (const s of rows.sequences) {
      workflows.set(s.id, { name: s.name, active: s.active === true, startsByAction: s.trigger_type === "action" || byAction.has(s.id) });
    }
    // Alguns blocos guardam o id da automação, outros o do fluxo de origem.
    for (const d of rows.definitions) {
      const source = workflows.get(d.source_id);
      if (source) workflows.set(d.id, source);
    }
  }

  return {
    pipelineIds: ids(rows.pipelines),
    stages: rows.stages && rows.stages.length > 0 ? new Map(rows.stages.map((s) => [s.id, s.pipeline_id])) : undefined,
    instances: rows.instances && rows.instances.length > 0
      ? new Map(rows.instances.map((i) => [i.id, { name: i.name || "sem nome", connected: i.status === "connected" }]))
      : undefined,
    workflows,
    departmentIds: ids(rows.departments),
    memberIds: ids(rows.members, "user_id"),
    customFieldKeys: rows.fields ? new Set(rows.fields.flatMap((f) => [f.key, f.name]).filter(Boolean)) : undefined,
  };
}
