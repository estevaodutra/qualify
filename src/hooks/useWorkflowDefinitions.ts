import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCompany } from "@/contexts/CompanyContext";
import { toast } from "sonner";
import { validateWorkflowActivation } from "@/lib/workflows/validateActivation";
import { fetchWorkflowReferences } from "@/lib/workflows/fetchWorkflowReferences";

export type WorkflowSourceType =
  | "dispatch_sequence" | "group_sequence" | "context_campaign" | "pirate_campaign" | "call_campaign";
export type WorkflowStatus = "draft" | "active" | "paused" | "error";

export interface WorkflowDefinition {
  id: string;
  companyId: string;
  folderId?: string;
  name: string;
  description?: string;
  status: WorkflowStatus;
  sourceType: WorkflowSourceType;
  sourceId: string;
  triggerType?: string;
  triggerConfig?: any;
  triggers?: any[];
  createdAt: string;
  updatedAt: string;
}

export function isActionTriggerWorkflow(wf: WorkflowDefinition): boolean {
  if (!wf) return false;
  if (wf.triggerType === "action") return true;
  if (wf.triggerConfig?.triggerType === "action" || wf.triggerConfig?.type === "action") return true;
  if (Array.isArray(wf.triggerConfig?.triggers) && wf.triggerConfig.triggers.some((t: any) => t.type === "action")) return true;
  if (Array.isArray(wf.triggers) && wf.triggers.some((t: any) => t.type === "action")) return true;
  return false;
}

interface DbWorkflowDefinition {
  id: string;
  company_id: string;
  folder_id: string | null;
  name: string;
  description: string | null;
  status: string;
  source_type: string;
  source_id: string;
  trigger_type: string | null;
  created_at: string;
  updated_at: string;
}

const transformDbToFrontend = (
  db: DbWorkflowDefinition, 
  seqConfig?: { trigger_type?: string; trigger_config?: any },
  nodeTriggers?: any[]
): WorkflowDefinition => {
  const triggersFromNode = Array.isArray(nodeTriggers) ? nodeTriggers : [];
  const triggersFromSeq = Array.isArray(seqConfig?.trigger_config?.triggers) ? seqConfig.trigger_config.triggers : [];
  const combinedTriggers = [...triggersFromNode, ...triggersFromSeq];

  return {
    id: db.id,
    companyId: db.company_id,
    folderId: db.folder_id || undefined,
    name: db.name,
    description: db.description || undefined,
    status: (db.status as WorkflowStatus) || "draft",
    sourceType: db.source_type as WorkflowSourceType,
    sourceId: db.source_id,
    triggerType: seqConfig?.trigger_type || db.trigger_type || undefined,
    triggerConfig: seqConfig?.trigger_config || undefined,
    triggers: combinedTriggers,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
  };
};

export function useWorkflowDefinitions(filters?: { folderId?: string | null; status?: WorkflowStatus }) {
  const { user } = useAuth();
  const { activeCompanyId } = useCompany();
  const queryClient = useQueryClient();

  const { data: definitions = [], isLoading } = useQuery({
    queryKey: ["workflow_definitions", activeCompanyId, filters?.folderId, filters?.status],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      let query = supabase
        .from("workflow_definitions" as any)
        .select("*")
        .or(`company_id.eq.${activeCompanyId},company_id.is.null`)
        .order("name", { ascending: true });

      if (filters?.folderId === null) {
        query = query.is("folder_id", null);
      } else if (filters?.folderId) {
        query = query.eq("folder_id", filters.folderId);
      }
      if (filters?.status) {
        query = query.eq("status", filters.status);
      }

      const [defsRes, seqsRes] = await Promise.all([
        query,
        supabase
          .from("message_sequences")
          .select("id, trigger_type, trigger_config")
          .or(`company_id.eq.${activeCompanyId},company_id.is.null`),
      ]);

      if (defsRes.error) {
        if ((defsRes.error as any).code === "42P01") return [];
        throw defsRes.error;
      }

      const rawDefs = (defsRes.data as unknown as DbWorkflowDefinition[]) || [];
      const sourceIds = rawDefs.map((d) => d.source_id).filter(Boolean);

      // Buscar nós de gatilho para mapear multi-gatilhos configurados no builder
      let triggerNodesData: any[] = [];
      if (sourceIds.length > 0) {
        try {
          const { data: nodes } = await supabase
            .from("sequence_nodes")
            .select("sequence_id, config")
            .eq("node_type", "trigger")
            .in("sequence_id", sourceIds);
          if (nodes) triggerNodesData = nodes;
        } catch (nodeErr) {
          console.warn("[useWorkflowDefinitions] Aviso ao carregar sequence_nodes:", nodeErr);
        }
      }

      const seqsMap = new Map<string, { trigger_type?: string; trigger_config?: any }>();
      if (seqsRes.data) {
        for (const seq of seqsRes.data as any[]) {
          seqsMap.set(seq.id, seq);
        }
      }

      const triggerNodesMap = new Map<string, any[]>();
      for (const row of triggerNodesData) {
        const triggers = (row.config?.triggers as any[]) || [];
        if (row.config?.triggerType) {
          triggers.push({ id: "root", type: row.config.triggerType, config: row.config.triggerConfig || {} });
        }
        if (triggerNodesMap.has(row.sequence_id)) {
          triggerNodesMap.get(row.sequence_id)!.push(...triggers);
        } else {
          triggerNodesMap.set(row.sequence_id, triggers);
        }
      }

      return rawDefs
        .map((d) => 
          transformDbToFrontend(d, seqsMap.get(d.source_id), triggerNodesMap.get(d.source_id))
        )
        .sort((a, b) => (a.name || "").localeCompare(b.name || "", "pt-BR", { numeric: true, sensitivity: "base" }));
    },
    enabled: !!user && !!activeCompanyId,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["workflow_definitions"] });

  const createWorkflowDefinition = useMutation({
    mutationFn: async (input: {
      name: string;
      description?: string;
      folderId?: string | null;
      sourceType: WorkflowSourceType;
      sourceId: string;
      status?: WorkflowStatus;
      triggerType?: string;
    }) => {
      if (!user || !activeCompanyId) throw new Error("Selecione uma empresa ativa");
      const { data, error } = await supabase
        .from("workflow_definitions" as any)
        .insert({
          company_id: activeCompanyId,
          folder_id: input.folderId || null,
          name: input.name,
          description: input.description || null,
          status: input.status || "draft",
          source_type: input.sourceType,
          source_id: input.sourceId,
          trigger_type: input.triggerType || "manual",
          created_by: user.id,
        })
        .select()
        .single();
      if (error) throw error;
      return transformDbToFrontend(data as unknown as DbWorkflowDefinition);
    },
    onSuccess: () => invalidate(),
    onError: (error: Error) => toast.error("Erro ao criar automação", { description: error.message }),
  });

  const moveToFolder = useMutation({
    mutationFn: async ({ id, folderId }: { id: string; folderId: string | null }) => {
      const { error } = await supabase.from("workflow_definitions" as any).update({ folder_id: folderId }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => invalidate(),
    onError: (error: Error) => toast.error("Erro ao mover automação", { description: error.message }),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: WorkflowStatus }) => {
      // 1. Fetch workflow definition to get source_type, source_id, and name
      const { data: wf, error: fetchErr } = await supabase
        .from("workflow_definitions" as any)
        .select("name, source_type, source_id, company_id")
        .eq("id", id)
        .maybeSingle();
      if (fetchErr) throw fetchErr;
      if (!wf) throw new Error("Automação não encontrada.");

      const typedWf = wf as any;
      const isActivating = status === "active";

      // 2. If activating a sequence, validate it first
      if (isActivating && (typedWf.source_type === "group_sequence" || typedWf.source_type === "dispatch_sequence")) {
        const [{ data: dbNodes, error: nodesError }, { data: dbEdges, error: edgesError }] = await Promise.all([
          supabase.from("sequence_nodes" as any).select("*").eq("sequence_id", typedWf.source_id),
          supabase.from("sequence_connections" as any).select("*").eq("sequence_id", typedWf.source_id),
        ]);

        if (nodesError) throw nodesError;
        if (edgesError) throw edgesError;
        if (!dbNodes || dbNodes.length === 0) {
          throw new Error("Esta automação ainda não possui blocos configurados.");
        }

        const localNodes = (dbNodes as any[]).map((n) => ({
          id: n.id,
          nodeType: n.node_type,
          nodeOrder: n.node_order || 0,
          positionX: n.position_x,
          positionY: n.position_y,
          config: n.config || {},
        }));

        const localConnections = (dbEdges || []).map((e: any) => ({
          sourceNodeId: e.source_node_id,
          targetNodeId: e.target_node_id,
          conditionPath: e.condition_path || undefined,
        }));

        const companyId = typedWf.company_id || activeCompanyId;
        const references = companyId ? await fetchWorkflowReferences(companyId) : undefined;
        const validation = validateWorkflowActivation(localNodes, localConnections, { sequenceId: typedWf.source_id, references });
        if (!validation.valid) {
          const others = validation.errors.length - 1;
          throw new Error(
            validation.errors[0] + (others > 0 ? ` (e mais ${others} ${others === 1 ? "erro" : "erros"}; abra o fluxo para ver a lista)` : "")
          );
        }
      }

      // 3. Update the underlying source
      try {
        if (typedWf.source_type === "group_sequence" || typedWf.source_type === "dispatch_sequence") {
          // Sem checar o erro, a biblioteca mostrava "Ativo" com o fluxo desligado.
          const { error: activeError } = await supabase
            .from("message_sequences" as any)
            .update({ active: isActivating, updated_at: new Date().toISOString() })
            .eq("id", typedWf.source_id);
          if (activeError) throw activeError;

          if (typedWf.source_type === "dispatch_sequence") {
            await supabase
              .from("dispatch_sequences" as any)
              .update({ is_active: isActivating, updated_at: new Date().toISOString() })
              .eq("id", typedWf.source_id);
          }

          if (!isActivating) {
            await supabase
              .from("sequence_executions" as any)
              .update({ status: "cancelled", error_message: "Workflow pausado pelo usuário", updated_at: new Date().toISOString() })
              .eq("sequence_id", typedWf.source_id)
              .eq("status", "paused");
          }
        } else if (typedWf.source_type === "context_campaign") {
          await supabase
            .from("context_campaigns" as any)
            .update({ status: isActivating ? "active" : "paused", updated_at: new Date().toISOString() })
            .eq("id", typedWf.source_id);
        } else if (typedWf.source_type === "call_campaign") {
          await supabase
            .from("call_campaigns" as any)
            .update({ status: isActivating ? "active" : "paused", updated_at: new Date().toISOString() })
            .eq("id", typedWf.source_id);
        } else if (typedWf.source_type === "pirate_campaign") {
          await supabase
            .from("pirate_campaigns" as any)
            .update({ status: isActivating ? "active" : "paused", updated_at: new Date().toISOString() })
            .eq("id", typedWf.source_id);
        }
      } catch (sourceErr) {
        console.warn("[updateStatus] Erro ao sincronizar fonte do workflow:", sourceErr);
        throw sourceErr;
      }

      // 4. Update workflow_definitions record
      const { error: updateErr } = await supabase
        .from("workflow_definitions" as any)
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (updateErr) throw updateErr;

      return { status, name: typedWf.name };
    },
    onSuccess: (result) => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["message_sequences"] });
      queryClient.invalidateQueries({ queryKey: ["group_campaigns"] });
      queryClient.invalidateQueries({ queryKey: ["context-campaigns"] });
      queryClient.invalidateQueries({ queryKey: ["call-campaigns"] });
      if (result?.status === "active") {
        toast.success(`Fluxo "${result.name}" ativado com sucesso!`);
      } else {
        toast.info(`Fluxo "${result.name}" desativado.`);
      }
    },
    onError: (error: Error) => toast.error("Não foi possível alterar status", { description: error.message }),
  });

  const deleteWorkflowDefinition = useMutation({
    mutationFn: async (id: string) => {
      // First, get the workflow definition to find sourceId and sourceType
      const { data: wf } = await supabase
        .from("workflow_definitions" as any)
        .select("source_type, source_id")
        .eq("id", id)
        .maybeSingle();
      
      const { error } = await supabase
        .from("workflow_definitions" as any)
        .delete()
        .eq("id", id);
      if (error) throw error;

      // Delete corresponding source if needed
      if (wf) {
        const typedWf = wf as any;
        try {
          if (typedWf.source_type === "group_sequence" || typedWf.source_type === "dispatch_sequence") {
            // Delete message sequence (this will cascade delete nodes and connections)
            await supabase.from("message_sequences").delete().eq("id", typedWf.source_id);
          } else if (typedWf.source_type === "context_campaign") {
            await supabase.from("context_campaigns" as any).delete().eq("id", typedWf.source_id);
          } else if (typedWf.source_type === "pirate_campaign") {
            await supabase.from("pirate_campaigns" as any).delete().eq("id", typedWf.source_id);
          } else if (typedWf.source_type === "call_campaign") {
            await supabase.from("call_campaigns" as any).delete().eq("id", typedWf.source_id);
          }
        } catch (err) {
          console.warn("[deleteWorkflowDefinition] Failed to delete source campaign:", err);
        }
      }
    },
    onSuccess: () => {
      invalidate();
      toast.success("Automação excluída com sucesso");
    },
    onError: (error: Error) => toast.error("Erro ao excluir automação", { description: error.message }),
  });

  const duplicateWorkflowDefinition = useMutation({
    mutationFn: async (id: string) => {
      if (!user || !activeCompanyId) throw new Error("Selecione uma empresa ativa");

      // 1. Fetch original workflow definition
      const { data: originalWf, error: wfError } = await supabase
        .from("workflow_definitions" as any)
        .select("*")
        .eq("id", id)
        .single();
      if (wfError) throw wfError;

      const typedWf = originalWf as any;
      let newSourceId = typedWf.source_id;

      // 2. Clone the source based on sourceType
      if (typedWf.source_type === "group_sequence" || typedWf.source_type === "dispatch_sequence") {
        // A. Fetch original message_sequence
        const { data: originalSeq } = await supabase
          .from("message_sequences")
          .select("*")
          .eq("id", typedWf.source_id)
          .single();

        if (originalSeq) {
          // B. Duplicate group_campaign if group_campaign_id exists
          let newCampaignId = (originalSeq as any).group_campaign_id;
          if (newCampaignId) {
            const { data: originalCamp } = await supabase
              .from("group_campaigns")
              .select("*")
              .eq("id", newCampaignId)
              .single();
            if (originalCamp) {
              const { data: newCamp } = await supabase
                .from("group_campaigns")
                .insert({
                  user_id: user.id,
                  company_id: activeCompanyId,
                  name: `Cópia de ${originalCamp.name}`,
                  description: originalCamp.description,
                  status: "draft"
                })
                .select()
                .single();
              if (newCamp) newCampaignId = newCamp.id;
            }
          }

          // C. Duplicate message_sequence
          const { data: newSeq, error: seqError } = await supabase
            .from("message_sequences")
            .insert({
              user_id: user.id,
              company_id: activeCompanyId,
              group_campaign_id: newCampaignId,
              name: `Cópia de ${originalSeq.name}`,
              description: originalSeq.description,
              trigger_type: originalSeq.trigger_type,
              trigger_config: originalSeq.trigger_config,
              active: false,
            })
            .select()
            .single();
          if (seqError) throw seqError;
          newSourceId = newSeq.id;

          // D. Fetch and clone nodes and connections
          const { data: originalNodes } = await supabase
            .from("sequence_nodes")
            .select("*")
            .eq("sequence_id", typedWf.source_id)
            .order("node_order", { ascending: true });

          const idMapping: Record<string, string> = {};

          if (originalNodes && originalNodes.length > 0) {
            const { data: newNodes, error: nodesError } = await supabase
              .from("sequence_nodes")
              .insert(originalNodes.map((n: any) => ({
                sequence_id: newSeq.id,
                user_id: user.id,
                company_id: activeCompanyId,
                node_type: n.node_type,
                position_x: n.position_x,
                position_y: n.position_y,
                node_order: n.node_order,
                config: n.config,
              })))
              .select("id");
            if (nodesError) throw nodesError;

            originalNodes.forEach((n: any, i: number) => {
              if (newNodes?.[i]) idMapping[n.id] = newNodes[i].id;
            });

            // Clone connections
            const { data: originalConns } = await supabase
              .from("sequence_connections")
              .select("*")
              .eq("sequence_id", typedWf.source_id);

            if (originalConns && originalConns.length > 0) {
              const { error: connsError } = await supabase
                .from("sequence_connections")
                .insert(originalConns.map((c: any) => ({
                  sequence_id: newSeq.id,
                  user_id: user.id,
                  company_id: activeCompanyId,
                  source_node_id: idMapping[c.source_node_id] || c.source_node_id,
                  target_node_id: idMapping[c.target_node_id] || c.target_node_id,
                  condition_path: c.condition_path,
                })));
              if (connsError) throw connsError;
            }
          }
        }
      } else {
        // Fallback or copy other campaign types
        try {
          if (typedWf.source_type === "context_campaign") {
            const { data: original } = await supabase.from("context_campaigns" as any).select("*").eq("id", typedWf.source_id).single();
            if (original) {
              const { data: inserted } = await supabase.from("context_campaigns" as any).insert({ ...original, id: undefined, name: `Cópia de ${original.name}`, company_id: activeCompanyId }).select().single();
              if (inserted) newSourceId = inserted.id;
            }
          } else if (typedWf.source_type === "pirate_campaign") {
            const { data: original } = await supabase.from("pirate_campaigns" as any).select("*").eq("id", typedWf.source_id).single();
            if (original) {
              const { data: inserted } = await supabase.from("pirate_campaigns" as any).insert({ ...original, id: undefined, name: `Cópia de ${original.name}`, company_id: activeCompanyId }).select().single();
              if (inserted) newSourceId = inserted.id;
            }
          } else if (typedWf.source_type === "call_campaign") {
            const { data: original } = await supabase.from("call_campaigns" as any).select("*").eq("id", typedWf.source_id).single();
            if (original) {
              const { data: inserted } = await supabase.from("call_campaigns" as any).insert({ ...original, id: undefined, name: `Cópia de ${original.name}`, company_id: activeCompanyId }).select().single();
              if (inserted) newSourceId = inserted.id;
            }
          }
        } catch (e) {
          console.warn("[duplicateWorkflowDefinition] Failed to duplicate legacy campaign:", e);
        }
      }

      // 3. Insert the new workflow definition
      const { data: newWf, error: newWfError } = await supabase
        .from("workflow_definitions" as any)
        .insert({
          company_id: activeCompanyId,
          folder_id: typedWf.folder_id || null,
          name: `Cópia de ${typedWf.name}`,
          description: typedWf.description || null,
          status: "draft",
          source_type: typedWf.source_type,
          source_id: newSourceId,
          trigger_type: typedWf.trigger_type || "manual",
          created_by: user.id,
        })
        .select()
        .single();

      if (newWfError) throw newWfError;
      return transformDbToFrontend(newWf as unknown as DbWorkflowDefinition);
    },
    onSuccess: () => {
      invalidate();
      toast.success("Automação duplicada com sucesso");
    },
    onError: (error: Error) => toast.error("Erro ao duplicar automação", { description: error.message }),
  });

  return {
    definitions,
    isLoading,
    createWorkflowDefinition: createWorkflowDefinition.mutateAsync,
    moveToFolder: moveToFolder.mutateAsync,
    updateStatus: updateStatus.mutateAsync,
    deleteWorkflowDefinition: deleteWorkflowDefinition.mutateAsync,
    duplicateWorkflowDefinition: duplicateWorkflowDefinition.mutateAsync,
  };
}
