import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useCompany } from "@/contexts/CompanyContext";
import { Json } from "@/integrations/supabase/types";

export interface SequenceVersion {
  id: string;
  sequenceId: string;
  userId: string;
  name: string;
  nodes: any;
  connections: any;
  createdAt: string;
}

export interface SequenceNode {
  id: string;
  sequenceId: string;
  nodeType: string;
  positionX: number;
  positionY: number;
  nodeOrder: number;
  config: Record<string, unknown>;
  createdAt: string;
}

export interface SequenceConnection {
  id: string;
  sequenceId: string;
  sourceNodeId: string;
  targetNodeId: string;
  conditionPath: string | null;
}

export interface MessageSequence {
  id: string;
  groupCampaignId: string;
  name: string;
  description: string | null;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  nodes?: SequenceNode[];
  connections?: SequenceConnection[];
}

interface DbSequence {
  id: string;
  user_id: string;
  group_campaign_id: string;
  name: string;
  description: string | null;
  trigger_type: string;
  trigger_config: Record<string, unknown> | null;
  active: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

interface DbNode {
  id: string;
  sequence_id: string;
  user_id: string;
  node_type: string;
  position_x: number | null;
  position_y: number | null;
  node_order: number | null;
  config: Record<string, unknown>;
  created_at: string | null;
}

interface DbConnection {
  id: string;
  sequence_id: string;
  user_id: string;
  source_node_id: string;
  target_node_id: string;
  condition_path: string | null;
}

const transformSequence = (db: DbSequence): MessageSequence => ({
  id: db.id,
  groupCampaignId: db.group_campaign_id,
  name: db.name,
  description: db.description,
  triggerType: db.trigger_type,
  triggerConfig: db.trigger_config || {},
  active: db.active ?? true,
  createdAt: db.created_at || new Date().toISOString(),
  updatedAt: db.updated_at || new Date().toISOString(),
});

const transformNode = (db: DbNode): SequenceNode => ({
  id: db.id,
  sequenceId: db.sequence_id,
  nodeType: db.node_type,
  positionX: db.position_x ?? 0,
  positionY: db.position_y ?? 0,
  nodeOrder: db.node_order ?? 0,
  config: db.config,
  createdAt: db.created_at || new Date().toISOString(),
});

const transformConnection = (db: DbConnection): SequenceConnection => ({
  id: db.id,
  sequenceId: db.sequence_id,
  sourceNodeId: db.source_node_id,
  targetNodeId: db.target_node_id,
  conditionPath: db.condition_path,
});

// Hook for managing message sequences
export function useSequences(campaignId: string | undefined) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeCompanyId } = useCompany();

  const { data: sequences = [], isLoading, error, refetch } = useQuery({
    queryKey: ["message_sequences", campaignId],
    queryFn: async () => {
      if (!campaignId) return [];
      const { data, error } = await supabase
        .from("message_sequences")
        .select("*")
        .eq("group_campaign_id", campaignId)
        .order("created_at", { ascending: false });

      if (error) throw error;
      return (data as DbSequence[]).map(transformSequence);
    },
    enabled: !!campaignId,
  });

  const createSequenceMutation = useMutation({
    mutationFn: async (sequence: {
      name: string;
      description?: string;
      triggerType: string;
      triggerConfig?: Record<string, unknown>;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("User not authenticated");

      const { data, error } = await supabase
        .from("message_sequences")
        .insert({
          user_id: user.id,
          company_id: activeCompanyId,
          group_campaign_id: campaignId!,
          name: sequence.name,
          description: sequence.description || null,
          trigger_type: sequence.triggerType,
          trigger_config: (sequence.triggerConfig || {}) as Json,
        })
        .select()
        .single();

      if (error) throw error;
      return transformSequence(data as DbSequence);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["message_sequences", campaignId] });
      toast({ title: "Sequência criada", description: "Sequência criada com sucesso." });
    },
    onError: (error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  const updateSequenceMutation = useMutation({
    mutationFn: async ({ id, updates }: {
      id: string;
      updates: Partial<{
        name: string;
        description: string;
        triggerType: string;
        triggerConfig: Record<string, unknown>;
        active: boolean;
      }>;
    }) => {
      const dbUpdates: Record<string, unknown> = {};
      if (updates.name !== undefined) dbUpdates.name = updates.name;
      if (updates.description !== undefined) dbUpdates.description = updates.description;
      if (updates.triggerType !== undefined) dbUpdates.trigger_type = updates.triggerType;
      if (updates.triggerConfig !== undefined) dbUpdates.trigger_config = updates.triggerConfig;
      if (updates.active !== undefined) dbUpdates.active = updates.active;

      const { error } = await supabase
        .from("message_sequences")
        .update(dbUpdates)
        .eq("id", id);

      if (error) throw error;

      // When deactivating, cancel all paused executions immediately
      if (updates.active === false) {
        await supabase
          .from("sequence_executions")
          .update({ status: "cancelled", error_message: "Sequence deactivated by user", updated_at: new Date().toISOString() })
          .eq("sequence_id", id)
          .eq("status", "paused");
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["message_sequences", campaignId] });
    },
    onError: (error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  const deleteSequenceMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("message_sequences")
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["message_sequences", campaignId] });
      toast({ title: "Deletado", description: "Sequência removida com sucesso." });
    },
    onError: (error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  const duplicateSequenceMutation = useMutation({
    mutationFn: async (id: string) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("User not authenticated");

      // 1. Fetch original sequence
      const { data: original, error: seqError } = await supabase
        .from("message_sequences")
        .select("*")
        .eq("id", id)
        .single();
      if (seqError) throw seqError;

      // 2. Clone sequence
      const { data: newSeq, error: insertError } = await supabase
        .from("message_sequences")
        .insert({
          user_id: user.id,
          company_id: (original as any).company_id ?? activeCompanyId,
          group_campaign_id: original.group_campaign_id,
          name: `Cópia de ${original.name}`,
          description: original.description,
          trigger_type: original.trigger_type,
          trigger_config: original.trigger_config,
          active: false,
        })
        .select()
        .single();
      if (insertError) throw insertError;

      // 3. Clone nodes
      const { data: originalNodes } = await supabase
        .from("sequence_nodes")
        .select("*")
        .eq("sequence_id", id)
        .order("node_order", { ascending: true });

      const idMapping: Record<string, string> = {};

      if (originalNodes && originalNodes.length > 0) {
        const { data: newNodes, error: nodesError } = await supabase
          .from("sequence_nodes")
          .insert(originalNodes.map((n: any) => ({
            sequence_id: newSeq.id,
            user_id: user.id,
            company_id: (newSeq as any).company_id,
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

        // 4. Clone connections
        const { data: originalConns } = await supabase
          .from("sequence_connections")
          .select("*")
          .eq("sequence_id", id);

        if (originalConns && originalConns.length > 0) {
          const { error: connsError } = await supabase
            .from("sequence_connections")
            .insert(originalConns.map((c: any) => ({
              sequence_id: newSeq.id,
              user_id: user.id,
              company_id: (newSeq as any).company_id,
              source_node_id: idMapping[c.source_node_id] || c.source_node_id,
              target_node_id: idMapping[c.target_node_id] || c.target_node_id,
              condition_path: c.condition_path,
            })));
          if (connsError) throw connsError;
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["message_sequences", campaignId] });
      toast({ title: "Sequência duplicada" });
    },
    onError: (error) => {
      toast({ title: "Erro ao duplicar", description: error.message, variant: "destructive" });
    },
  });

  return {
    sequences,
    isLoading,
    error,
    refetch,
    createSequence: createSequenceMutation.mutateAsync,
    updateSequence: updateSequenceMutation.mutateAsync,
    deleteSequence: deleteSequenceMutation.mutateAsync,
    duplicateSequence: duplicateSequenceMutation.mutateAsync,
    isCreating: createSequenceMutation.isPending,
    isUpdating: updateSequenceMutation.isPending,
    isDeleting: deleteSequenceMutation.isPending,
  };
}

export function useAllSequences() {
  const { activeCompanyId } = useCompany();

  const { data: sequences = [], isLoading, error, refetch } = useQuery({
    queryKey: ["message_sequences", "all", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("message_sequences")
        .select("*")
        .eq("company_id", activeCompanyId)
        .order("created_at", { ascending: false });

      if (error) throw error;
      return (data as DbSequence[]).map(transformSequence);
    },
    enabled: !!activeCompanyId,
  });

  return { sequences, isLoading, error, refetch };
}

export function useSequenceNodes(sequenceId: string | undefined) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: nodes = [], isLoading: nodesLoading } = useQuery({
    queryKey: ["sequence_nodes", sequenceId],
    queryFn: async () => {
      if (!sequenceId) return [];
      const { data, error } = await supabase
        .from("sequence_nodes")
        .select("*")
        .eq("sequence_id", sequenceId)
        .order("node_order", { ascending: true });

      if (error) throw error;
      return (data as DbNode[]).map(transformNode);
    },
    enabled: !!sequenceId,
  });

  const { data: connections = [], isLoading: connectionsLoading } = useQuery({
    queryKey: ["sequence_connections", sequenceId],
    queryFn: async () => {
      if (!sequenceId) return [];
      const { data, error } = await supabase
        .from("sequence_connections")
        .select("*")
        .eq("sequence_id", sequenceId);

      if (error) throw error;
      return (data as DbConnection[]).map(transformConnection);
    },
    enabled: !!sequenceId,
  });

  const saveNodesMutation = useMutation({
    mutationFn: async (nodesToSave: Array<{
      localId: string;
      nodeType: string;
      positionX: number;
      positionY: number;
      nodeOrder: number;
      config: Record<string, unknown>;
    }>): Promise<Record<string, string>> => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || !sequenceId) throw new Error("Not authenticated");

      const { data: parentSequence } = await supabase
        .from("message_sequences")
        .select("company_id")
        .eq("id", sequenceId)
        .maybeSingle();
      const companyId = (parentSequence as any)?.company_id ?? null;

      const isUUID = (str: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

      if (nodesToSave.length > 0) {
        const triggerCount = nodesToSave.filter((node) => node.nodeType === "trigger").length;
        if (triggerCount > 1) throw new Error("O workflow deve ter apenas um bloco Início.");

        const findSavedTrigger = async () => {
          const { data, error } = await supabase.from("sequence_nodes")
            .select("id")
            .eq("sequence_id", sequenceId)
            .eq("node_type", "trigger")
            .maybeSingle();
          if (error) throw error;
          return data?.id;
        };

        const idMapping: Record<string, string> = {};
        const savedTriggerId = triggerCount ? await findSavedTrigger() : undefined;
        const seenIds = new Set<string>();
        const rowsToUpsert = nodesToSave.map((node, index) => {
          const persistedId = node.nodeType === "trigger" ? savedTriggerId : undefined;
          let nodeDbId = persistedId ?? (isUUID(node.localId) ? node.localId : crypto.randomUUID());
          if (seenIds.has(nodeDbId)) nodeDbId = crypto.randomUUID();
          seenIds.add(nodeDbId);
          idMapping[node.localId] = nodeDbId;

          return {
            id: nodeDbId,
            sequence_id: sequenceId,
            user_id: user.id,
            company_id: companyId,
            node_type: node.nodeType,
            position_x: node.positionX,
            position_y: node.positionY,
            node_order: node.nodeOrder ?? index,
            config: node.config as Json,
          };
        });

        const saveRows = () => supabase.from("sequence_nodes").upsert(rowsToUpsert, { onConflict: "id" });
        let { error: upsertError } = await saveRows();
        if (upsertError?.code === "23505" && upsertError.message.includes("uq_sequence_nodes_single_trigger")) {
          const index = nodesToSave.findIndex((node) => node.nodeType === "trigger");
          const canonicalId = index >= 0 ? await findSavedTrigger() : undefined;
          if (canonicalId && canonicalId !== rowsToUpsert[index].id) {
            rowsToUpsert[index].id = canonicalId;
            idMapping[nodesToSave[index].localId] = canonicalId;
            ({ error: upsertError } = await saveRows());
          }
        }
        if (upsertError) throw upsertError;

        // 2. Limpar apenas os nós que foram deletados da tela pelo usuário
        const currentIds = rowsToUpsert.map(r => r.id);
        const { data: existingNodes } = await supabase
          .from("sequence_nodes")
          .select("id")
          .eq("sequence_id", sequenceId);

        if (existingNodes && existingNodes.length > 0) {
          const idsToDelete = existingNodes
            .map(n => n.id)
            .filter(id => !currentIds.includes(id));

          if (idsToDelete.length > 0) {
            const { error: delError } = await supabase
              .from("sequence_nodes")
              .delete()
              .in("id", idsToDelete);

            if (delError) {
              console.warn("[saveNodes] Aviso ao remover nós deletados:", delError.message);
            }
          }
        }

        return idMapping;
      } else {
        await supabase
          .from("sequence_nodes")
          .delete()
          .eq("sequence_id", sequenceId);

        return {};
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sequence_nodes", sequenceId] });
    },
    onError: (error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  const saveConnectionsMutation = useMutation({
    mutationFn: async ({ 
      connectionsToSave, 
      idMapping 
    }: {
      connectionsToSave: Array<{
        sourceNodeId: string;
        targetNodeId: string;
        conditionPath?: string;
      }>;
      idMapping: Record<string, string>;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || !sequenceId) throw new Error("Not authenticated");

      const { data: parentSequence } = await supabase
        .from("message_sequences")
        .select("company_id")
        .eq("id", sequenceId)
        .maybeSingle();
      const companyId = (parentSequence as any)?.company_id ?? null;

      // Guarda as ligações atuais: se a gravação das novas falhar, elas voltam (antes o fluxo ficava sem nenhuma).
      const { data: previousConnections, error: previousError } = await supabase
        .from("sequence_connections")
        .select("*")
        .eq("sequence_id", sequenceId);
      if (previousError) throw previousError;

      const { error: clearError } = await supabase
        .from("sequence_connections")
        .delete()
        .eq("sequence_id", sequenceId);
      if (clearError) throw clearError;

      // Only keep connections whose endpoints were actually persisted as real nodes
      const validConnections = connectionsToSave.filter(
        conn => idMapping[conn.sourceNodeId] !== undefined && idMapping[conn.targetNodeId] !== undefined
      );

      // Desduplicar conexões para evitar duplicidades
      const seenConns = new Set<string>();
      const dedupedConnections = validConnections.filter(conn => {
        const sourceId = idMapping[conn.sourceNodeId];
        const targetId = idMapping[conn.targetNodeId];
        const cond = conn.conditionPath || "";
        const key = `${sourceId}_${targetId}_${cond}`;
        if (seenConns.has(key)) return false;
        seenConns.add(key);
        return true;
      });

      // Insert new connections with mapped IDs
      if (dedupedConnections.length > 0) {
        const { error } = await supabase
          .from("sequence_connections")
          .insert(dedupedConnections.map(conn => ({
            sequence_id: sequenceId,
            user_id: user.id,
            company_id: companyId,
            source_node_id: idMapping[conn.sourceNodeId],
            target_node_id: idMapping[conn.targetNodeId],
            condition_path: conn.conditionPath || null,
          })));

        if (error) {
          if (previousConnections && previousConnections.length > 0) {
            const { error: restoreError } = await supabase.from("sequence_connections").insert(previousConnections);
            if (restoreError) console.error("[saveConnections] Falha ao restaurar as ligações anteriores:", restoreError.message);
          }
          throw error;
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sequence_connections", sequenceId] });
    },
    onError: (error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  return {
    nodes,
    connections,
    isLoading: nodesLoading || connectionsLoading,
    saveNodes: saveNodesMutation.mutateAsync,
    saveConnections: saveConnectionsMutation.mutateAsync,
    isSaving: saveNodesMutation.isPending || saveConnectionsMutation.isPending,
  };
}

export function useSaveSequenceVersion(sequenceId: string | undefined) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const saveVersionMutation = useMutation({
    mutationFn: async ({
      name,
      nodes,
      connections
    }: {
      name: string;
      nodes: Array<any>;
      connections: Array<any>;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || !sequenceId) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("sequence_versions" as any)
        .insert({
          sequence_id: sequenceId,
          user_id: user.id,
          name,
          nodes: nodes as Json,
          connections: connections as Json
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sequence_versions", sequenceId] });
      toast({ title: "Versão salva com sucesso!" });
    },
    onError: (error) => {
      console.error("Error saving version:", error);
      toast({ title: "Erro ao salvar versão", description: error.message, variant: "destructive" });
    }
  });

  return { saveVersion: saveVersionMutation.mutateAsync, isSavingVersion: saveVersionMutation.isPending };
}

export function useSequenceVersions(sequenceId: string | undefined) {
  const { data: versions = [], isLoading } = useQuery({
    queryKey: ["sequence_versions", sequenceId],
    queryFn: async (): Promise<SequenceVersion[]> => {
      if (!sequenceId) return [];

      const { data, error } = await supabase
        .from("sequence_versions" as any)
        .select("*")
        .eq("sequence_id", sequenceId)
        .order("created_at", { ascending: false });

      if (error) throw error;

      return (data || []).map(row => ({
        id: row.id,
        sequenceId: row.sequence_id,
        userId: row.user_id,
        name: row.name,
        nodes: row.nodes,
        connections: row.connections,
        createdAt: row.created_at,
      }));
    },
    enabled: !!sequenceId,
  });

  return { versions, isLoading };
}
