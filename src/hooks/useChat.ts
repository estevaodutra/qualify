import { useEffect, useMemo, useRef } from "react";
import { useQuery, useMutation, useQueryClient, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useCompany } from "@/contexts/CompanyContext";
import { getLocalPins, getLocalArchived, getLocalFavorites, removeLocalFavorite } from "@/hooks/useConversationActions";
import { hidesResolved, isGroupConversation, normalizeSearchTerm } from "@/lib/chat/chatHelpers";

export interface ChatConversation {
  id: string;
  company_id: string;
  lead_id?: string | null;
  contact_phone?: string | null;
  contact_name?: string | null;
  instance_id: string | null;
  status: "open" | "in_progress" | "waiting" | "resolved";
  operator_id: string | null;
  unread_count: number;
  last_message_preview: string | null;
  last_message_at: string;
  waiting_since: string | null;
  tags: string[];
  is_archived?: boolean;
  is_muted?: boolean;
  is_favorite?: boolean;
  archived_at?: string | null;
  archived_by?: string | null;
  is_pinned?: boolean;
  created_at: string;
  updated_at: string;
  lead?: {
    id: string;
    name: string | null;
    phone: string;
    email: string | null;
    tags?: string[];
    custom_fields?: Record<string, any> | null;
  } | null;
  operator?: {
    id: string;
    full_name: string | null;
    email: string | null;
  };
  instance?: {
    id: string;
    name: string;
    phone: string | null;
    provider: string | null;
    status: string | null;
  };
  allLeadConversations?: any[];
  instanceCount?: number;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_type: "lead" | "operator" | "system";
  sender_id: string | null;
  message_type: "text" | "image" | "video" | "audio" | "document" | "location" | "contact";
  body: string | null;
  media_url: string | null;
  media_type: string | null;
  status: "pending" | "sent" | "delivered" | "read" | "failed";
  error_message?: string | null;
  is_internal: boolean;
  zaap_id: string | null;
  message_id: string | null;
  reaction?: string | null;
  created_at: string;
  metadata?: Record<string, any> | null;
}

export interface PipelineStage {
  id: string;
  company_id: string;
  name: string;
  color: string;
  order_index: number;
}

export interface ChatTemplate {
  id: string;
  company_id: string;
  shortcut: string;
  title: string;
  body: string;
}

export interface ChatFilters {
  status?: string;
  instanceId?: string;
  tags?: string[];
  operatorId?: string;
  search?: string;
}

import { AdvancedChatFilters, getActiveCategoryCount, normalizeFilters } from "@/types/chatFilterTypes";

/** Ordem usada no banco. A paginação precisa andar pela mesma coluna e no mesmo sentido. */
function getServerSort(filters?: AdvancedChatFilters): {
  column: "waiting_since" | "last_message_at" | "created_at";
  ascending: boolean;
} {
  if (filters?.waitingOnly) return { column: "waiting_since", ascending: true };
  switch (filters?.sortBy) {
    case "last_message_asc": return { column: "last_message_at", ascending: true };
    case "created_desc": return { column: "created_at", ascending: false };
    case "created_asc": return { column: "created_at", ascending: true };
    default: return { column: "last_message_at", ascending: false };
  }
}

export function useChat(filters?: AdvancedChatFilters | ChatFilters, activeConversationId?: string | null) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { activeCompanyId } = useCompany();

  const activeConversationIdRef = useRef(activeConversationId);
  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  // Forçar atualização quando o usuário volta para a aba do navegador
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });
        if (activeConversationIdRef.current) {
          queryClient.invalidateQueries({ queryKey: ["chat-messages", activeConversationIdRef.current] });
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleVisibilityChange);
    
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleVisibilityChange);
    };
  }, [activeCompanyId, queryClient]);

  // Normalized filters for queryKey
  const normalizedFilters = useMemo(() => {
    if (!filters) return {};
    return normalizeFilters(filters as AdvancedChatFilters);
  }, [filters]);

  // Favoritas do usuário (banco). As que ficaram só neste navegador são enviadas para o banco uma vez.
  const { data: userFavorites = [] } = useQuery({
    queryKey: ["chat-favorites", activeCompanyId, user?.id],
    queryFn: async () => {
      if (!activeCompanyId || !user) return [];
      const local = getLocalFavorites(activeCompanyId, user.id);
      const { data, error } = await supabase
        .from("chat_conversation_favorites" as any)
        .select("conversation_id")
        .eq("company_id", activeCompanyId)
        .eq("user_id", user.id);
      if (error) return local;

      const saved = (data || []).map((f: any) => f.conversation_id as string);
      const missing = local.filter((id) => !saved.includes(id));
      if (missing.length > 0) {
        const { data: existing, error: existingError } = await supabase
          .from("chat_conversations")
          .select("id")
          .in("id", missing);
        if (existingError) return [...saved, ...missing];
        const rows = (existing || []).map((c) => ({ company_id: activeCompanyId, conversation_id: c.id, user_id: user.id }));
        if (rows.length > 0) {
          const { error: upsertError } = await supabase
            .from("chat_conversation_favorites" as any)
            .upsert(rows, { onConflict: "conversation_id,user_id" });
          if (upsertError) return [...saved, ...missing];
        }
        saved.push(...rows.map((row) => row.conversation_id));
      }
      local.forEach((id) => removeLocalFavorite(activeCompanyId, user.id, id));
      return saved;
    },
    enabled: !!activeCompanyId && !!user,
  });

  const favoritesOnly = Boolean((filters as AdvancedChatFilters | undefined)?.favoritesOnly);

  // 1. Fetch Conversations
  const {
    data: conversationsData,
    isLoading: isConversationsLoading,
    isPlaceholderData: isRefreshingConversations,
    fetchNextPage: fetchNextConversations,
    hasNextPage: hasNextConversations,
    isFetchingNextPage: isFetchingNextConversations,
    refetch: refetchConversations,
  } = useInfiniteQuery({
    queryKey: ["chat-conversations", activeCompanyId, normalizedFilters, favoritesOnly ? [...userFavorites].sort() : null],
    initialPageParam: null as { value: string; id: string } | null,
    // Ao buscar ou filtrar, mantém a lista anterior na tela até chegar a nova (só da mesma empresa).
    placeholderData: (previous: InfiniteData<ChatConversation[], any> | undefined, previousQuery: any) =>
      previousQuery?.queryKey[1] === activeCompanyId ? previous : undefined,
    queryFn: async ({ pageParam }): Promise<ChatConversation[]> => {
      if (!activeCompanyId) return [];
      if (favoritesOnly && userFavorites.length === 0) return [];

      const executeQuery = async (includeArchiveFields: boolean) => {
        let selectStr = `
          id,
          company_id,
          lead_id,
          contact_phone,
          contact_name,
          instance_id,
          status,
          operator_id,
          unread_count,
          last_message_preview,
          last_message_at,
          tags,
          waiting_since,
          created_at,
          updated_at,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `;

        if (includeArchiveFields) {
          selectStr += `, is_archived, archived_at, archived_by`;
        }

        let query = supabase
          .from("chat_conversations")
          .select(selectStr)
          .eq("company_id", activeCompanyId);

        const advFilters = filters as AdvancedChatFilters | undefined;

        // 0. Archive Mode (Active / Archived / All)
        if (includeArchiveFields) {
          if (advFilters?.archiveMode === "archived_only") {
            query = query.eq("is_archived", true);
          } else if (advFilters?.archiveMode === "all") {
            // do not filter by is_archived
          } else {
            // default: active_only
            query = query.or("is_archived.is.null,is_archived.eq.false");
          }
        }

        if (favoritesOnly) query = query.in("id", userFavorites);
        if (hidesResolved(advFilters)) query = query.neq("status", "resolved");
        if (advFilters?.waitingOnly) query = query.not("waiting_since", "is", null);

        // 0.1 Conversation Type (All / Individual Leads / Groups)
        if (advFilters?.conversationType === "group") {
          query = query.or("contact_phone.ilike.%@g.us%,contact_phone.ilike.%-group%,contact_phone.ilike.1203%");
        } else if (advFilters?.conversationType === "individual") {
          query = query.not("contact_phone", "ilike", "%@g.us%").not("contact_phone", "ilike", "%-group%").not("contact_phone", "ilike", "1203%");
        }

        // 1. Statuses (Multi-select / Legacy)
        if (advFilters?.statuses && advFilters.statuses.length > 0) {
          const hasUnread = advFilters.statuses.includes("unread");
          const hasUnassigned = advFilters.statuses.includes("unassigned");
          const standardStatuses = advFilters.statuses.filter(s => s !== "unread" && s !== "unassigned");

          const statusOrClauses: string[] = [];
          if (standardStatuses.length > 0) {
            statusOrClauses.push(`status.in.(${standardStatuses.join(",")})`);
          }
          if (hasUnread) {
            statusOrClauses.push("unread_count.gt.0");
          }
          if (hasUnassigned) {
            statusOrClauses.push("operator_id.is.null");
          }

          if (statusOrClauses.length > 0) {
            query = query.or(statusOrClauses.join(","));
          }
        }

        // Botão "Não lidas" (unreadMode): antes marcava o filtro como ativo mas não filtrava nada.
        const unreadMode = (advFilters as AdvancedChatFilters | undefined)?.unreadMode;
        if (unreadMode === "unread_only") {
          query = query.gt("unread_count", 0);
        } else if (unreadMode === "read_only") {
          query = query.eq("unread_count", 0);
        }

        if (advFilters?.statuses && advFilters.statuses.length > 0) {
          // já tratado acima
        } else if (filters?.status && filters.status !== "all") {
          if (filters.status === "unread") {
            query = query.gt("unread_count", 0);
          } else if (filters.status === "unassigned") {
            query = query.is("operator_id", null);
          } else {
            query = query.eq("status", filters.status);
          }
        }

        // 2. Operators
        if (advFilters?.operatorIds && advFilters.operatorIds.length > 0) {
          const hasUnassigned = advFilters.operatorIds.includes("unassigned");
          const specificIds = advFilters.operatorIds.filter(id => id !== "unassigned" && id !== "has_operator");
          const opOrClauses: string[] = [];
          if (specificIds.length > 0) {
            opOrClauses.push(`operator_id.in.(${specificIds.join(",")})`);
          }
          if (hasUnassigned) {
            opOrClauses.push("operator_id.is.null");
          }
          if (opOrClauses.length > 0) {
            query = query.or(opOrClauses.join(","));
          }
        } else if (filters?.operatorId && filters.operatorId !== "all") {
          if (filters.operatorId === "unassigned") {
            query = query.is("operator_id", null);
          } else {
            query = query.eq("operator_id", filters.operatorId);
          }
        }

        // 3. Instances
        if (advFilters?.instanceIds && advFilters.instanceIds.length > 0) {
          query = query.in("instance_id", advFilters.instanceIds);
        } else if (filters?.instanceId) {
          query = query.eq("instance_id", filters.instanceId);
        }

        // 4. Tags
        if (advFilters?.tagPresence === "no_tags") {
          query = query.or("tags.is.null,tags.eq.{}");
        } else if (advFilters?.tagPresence === "has_tags") {
          query = query.not("tags", "is", null);
        }

        if (advFilters?.tags && advFilters.tags.length > 0) {
          if (advFilters.tagMode === "all") {
            query = query.contains("tags", advFilters.tags);
          } else {
            query = query.overlaps("tags", advFilters.tags);
          }
        } else if (filters?.tags && filters.tags.length > 0) {
          query = query.contains("tags", filters.tags);
        }

        // 5. CRM Pipeline & Stage & Deals Filter
        if (
          advFilters?.pipelineId ||
          (advFilters?.stageIds && advFilters.stageIds.length > 0) ||
          (advFilters?.dealPresence && advFilters.dealPresence !== "all") ||
          (advFilters?.dealStatus && advFilters.dealStatus !== "all")
        ) {
          if (advFilters.dealPresence === "no_deal") {
            const { data: dealLeads } = await supabase
              .from("deals")
              .select("lead_id")
              .eq("company_id", activeCompanyId);
            
            const leadIdsWithDeals = Array.from(new Set((dealLeads || []).map(d => d.lead_id)));
            if (leadIdsWithDeals.length > 0) {
              query = query.not("lead_id", "in", `(${leadIdsWithDeals.join(",")})`);
            }
          } else {
            let dealQuery = supabase
              .from("deals")
              .select("lead_id")
              .eq("company_id", activeCompanyId);

            if (advFilters.pipelineId) dealQuery = dealQuery.eq("pipeline_id", advFilters.pipelineId);
            if (advFilters.stageIds && advFilters.stageIds.length > 0) dealQuery = dealQuery.in("stage_id", advFilters.stageIds);
            if (advFilters.dealStatus && advFilters.dealStatus !== "all") dealQuery = dealQuery.eq("status", advFilters.dealStatus);

            const { data: matchedDeals } = await dealQuery;
            const matchedLeadIds = Array.from(new Set((matchedDeals || []).map(d => d.lead_id)));
            
            if (matchedLeadIds.length === 0) {
              return { data: [], error: null }; // No lead matches criteria
            }
            query = query.in("lead_id", matchedLeadIds);
          }
        }

        // 6. Dates (Last Message Date Preset)
        if (advFilters?.lastMessageAtPreset) {
          const now = new Date();
          let targetDate: Date | null = null;
          let isOlderThan = false;

          switch (advFilters.lastMessageAtPreset) {
            case "today":
              targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
              break;
            case "last_24h":
              targetDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
              break;
            case "last_3d":
              targetDate = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
              break;
            case "last_7d":
              targetDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
              break;
            case "last_30d":
              targetDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
              break;
            case "more_than_7d":
              targetDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
              isOlderThan = true;
              break;
            case "more_than_30d":
              targetDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
              isOlderThan = true;
              break;
          }

          if (targetDate) {
            if (isOlderThan) {
              query = query.lt("last_message_at", targetDate.toISOString());
            } else {
              query = query.gte("last_message_at", targetDate.toISOString());
            }
          }
        }

        // 7. Search Filter (Text)
        if (filters?.search && filters.search.trim()) {
          const s = normalizeSearchTerm(filters.search);
          if (!s) return { data: [], error: null };
          const { data: matchedLeads } = await supabase
            .from("leads")
            .select("id")
            .eq("company_id", activeCompanyId)
            .or(`name.ilike.%${s}%,phone.ilike.%${s}%,email.ilike.%${s}%`)
            .limit(150);

          const leadIds = (matchedLeads || []).map(l => l.id);
          const searchOrs = [
            `last_message_preview.ilike.%${s}%`,
            `contact_name.ilike.%${s}%`,
            `contact_phone.ilike.%${s}%`,
          ];
          if (leadIds.length > 0) {
            searchOrs.push(`lead_id.in.(${leadIds.join(",")})`);
          }
          query = query.or(searchOrs.join(","));
        }

        const { column, ascending } = getServerSort(advFilters);

        // Pagination cursor
        if (pageParam) {
          const op = ascending ? "gt" : "lt";
          query = query.or(`${column}.${op}.${pageParam.value},and(${column}.eq.${pageParam.value},id.${op}.${pageParam.id})`);
        }

        query = query.order(column, { ascending }).order("id", { ascending }).limit(30);

        return await query;
      };

      let res = await executeQuery(true);

      // Fallback if is_archived column is missing on DB schema
      if (res.error && (res.error.message?.includes("is_archived") || res.error.message?.includes("column"))) {
        res = await executeQuery(false);
      }

      if (res.error) {
        console.error("Error fetching conversations:", res.error);
        toast({ title: "Erro ao buscar conversas", description: res.error.message, variant: "destructive" });
        throw res.error;
      }

      return (res.data || []).map((item: any) => ({
        ...item,
        // undefined = coluna is_archived não existe no banco (só aí vale o arquivo local do navegador)
        is_archived: "is_archived" in item ? (item.is_archived ?? false) : undefined,
      })) as unknown as ChatConversation[];
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage || lastPage.length < 30) return undefined;
      const last = lastPage[lastPage.length - 1];
      const value = last[getServerSort(filters as AdvancedChatFilters | undefined).column];
      return value ? { value, id: last.id } : undefined;
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 0,
    refetchInterval: 3000,
  });

  // Fetch User Pins (combines DB pins + local storage pins)
  const { data: userPins = [] } = useQuery({
    queryKey: ["chat-pins", activeCompanyId, user?.id],
    queryFn: async () => {
      if (!activeCompanyId || !user) return [];
      let dbPins: string[] = [];
      try {
        const { data } = await supabase
          .from("chat_conversation_pins" as any)
          .select("conversation_id")
          .eq("company_id", activeCompanyId)
          .eq("user_id", user.id);
        if (data) dbPins = data.map((p: any) => p.conversation_id as string);
      } catch {}

      const localPins = getLocalPins(activeCompanyId, user.id);
      return Array.from(new Set([...dbPins, ...localPins]));
    },
    enabled: !!activeCompanyId && !!user,
  });

  const { data: mutedConversationIds = [] } = useQuery({
    queryKey: ["chat-muted-conversations", activeCompanyId, user?.id],
    queryFn: async () => {
      if (!activeCompanyId || !user) return [];
      const { data, error } = await supabase.from("chat_notification_preferences" as any)
        .select("conversation_id")
        .eq("company_id", activeCompanyId)
        .eq("user_id", user.id)
        .eq("is_muted", true);
      if (error) throw error;
      return (data || []).map((preference: { conversation_id: string }) => preference.conversation_id);
    },
    enabled: !!activeCompanyId && !!user,
  });

  // Fetch Count of Archived Conversations (combines DB count + local storage count)
  const { data: archivedCount = 0 } = useQuery({
    queryKey: ["chat-archived-count", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return 0;
      let dbCount = 0;
      try {
        const { count, error } = await supabase
          .from("chat_conversations")
          .select("id", { count: "exact", head: true })
          .eq("company_id", activeCompanyId)
          .eq("is_archived", true);
        if (!error && count) dbCount = count;
      } catch {}

      const localArchived = getLocalArchived(activeCompanyId);
      return Math.max(dbCount, localArchived.length);
    },
    enabled: !!activeCompanyId && !!user,
    refetchInterval: 5000,
  });

  // Fetch allowed registered CRM groups for this company
  const { data: allowedCrmGroupJids = new Set<string>() } = useQuery({
    queryKey: ["chat-allowed-crm-groups", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return new Set<string>();

      // Fetch folder assignments
      const { data: gfa } = await supabase
        .from("group_folder_assignments" as any)
        .select("group_id")
        .eq("company_id", activeCompanyId);
      const folderGroupIds = new Set((gfa || []).map((a: any) => a.group_id));

      const { data: gcList } = await supabase
        .from("group_campaigns")
        .select("id, group_jid, config")
        .eq("company_id", activeCompanyId)
        .not("group_jid", "is", null);

      const jids = new Set<string>();
      (gcList || []).forEach((gc: any) => {
        const cfg = (gc.config as Record<string, any>) || {};
        const isExplicit = cfg.is_crm_group === true || cfg.registered_in_crm === true || folderGroupIds.has(gc.id);
        const showInChat = cfg.show_in_chat !== false;

        if (isExplicit && showInChat && gc.group_jid) {
          const raw = String(gc.group_jid).trim().toLowerCase();
          jids.add(raw);
          const digits = raw.replace("@g.us", "").replace("-group", "").replace(/\D/g, "");
          if (digits) {
            jids.add(digits);
            jids.add(`${digits}@g.us`);
            jids.add(`${digits}-group`);
          }
        }
      });

      return jids;
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 10000,
  });

  // Fetch folder to group JIDs mapping
  const { data: folderGroupJidsMap = new Map<string, Set<string>>() } = useQuery({
    queryKey: ["chat-folder-group-jids-map", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return new Map<string, Set<string>>();

      const { data: gfa } = await supabase
        .from("group_folder_assignments" as any)
        .select("folder_id, group_id")
        .eq("company_id", activeCompanyId);

      const { data: gcList } = await supabase
        .from("group_campaigns")
        .select("id, group_jid")
        .eq("company_id", activeCompanyId)
        .not("group_jid", "is", null);

      const idToJidMap = new Map<string, string>();
      (gcList || []).forEach((gc: any) => {
        if (gc.group_jid) idToJidMap.set(gc.id, gc.group_jid);
      });

      const map = new Map<string, Set<string>>();
      (gfa || []).forEach((a: any) => {
        if (!map.has(a.folder_id)) map.set(a.folder_id, new Set<string>());
        const set = map.get(a.folder_id)!;
        set.add(a.group_id);
        const resolvedJid = idToJidMap.get(a.group_id);
        if (resolvedJid) {
          const raw = resolvedJid.toLowerCase().trim();
          set.add(raw);
          const digits = raw.replace("@g.us", "").replace("-group", "").replace(/\D/g, "");
          if (digits) {
            set.add(digits);
            set.add(`${digits}@g.us`);
            set.add(`${digits}-group`);
          }
        }
      });

      return map;
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 10000,
  });

  // Fixadas aparecem sempre na visão padrão, mesmo antigas (fora das 30 primeiras) ou resolvidas.
  const showPinned = useMemo(() => {
    const f = (filters || {}) as AdvancedChatFilters;
    return hidesResolved(f) && !f.waitingOnly && getActiveCategoryCount(f) === 0;
  }, [filters]);
  const { data: pinnedConversationRows = [] } = useQuery({
    queryKey: ["chat-pinned-conversations", activeCompanyId, [...userPins].sort()],
    queryFn: async () => {
      if (!activeCompanyId || userPins.length === 0) return [];
      const { data, error } = await supabase
        .from("chat_conversations")
        .select(`
          id, company_id, lead_id, contact_phone, contact_name, instance_id, status, operator_id, unread_count,
          last_message_preview, last_message_at, tags, waiting_since, created_at, updated_at,
          is_archived, archived_at, archived_by,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .eq("company_id", activeCompanyId)
        .in("id", userPins);
      if (error) throw error;
      return (data || []) as unknown as ChatConversation[];
    },
    enabled: !!activeCompanyId && !!user && showPinned && userPins.length > 0,
    refetchInterval: 5000,
  });

  const rawConversations = useMemo(() => {
    const rows = conversationsData?.pages.flat() || [];
    if (!showPinned || pinnedConversationRows.length === 0) return rows;
    const loaded = new Set(rows.map((c) => c.id));
    return [...rows, ...pinnedConversationRows.filter((c) => userPins.includes(c.id) && !loaded.has(c.id))];
  }, [conversationsData, pinnedConversationRows, showPinned, userPins]);

  // Total de conversas não lidas da empresa (antes contava só as que já tinham sido carregadas).
  const { data: unreadRows } = useQuery({
    queryKey: ["chat-unread-total", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("chat_conversations")
        .select("id, lead_id, contact_phone, lead:leads(phone, custom_fields)")
        .eq("company_id", activeCompanyId)
        .gt("unread_count", 0)
        .neq("status", "resolved")
        .or("is_archived.is.null,is_archived.eq.false")
        .limit(1000);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!activeCompanyId && !!user,
    refetchInterval: 10000,
  });
  const unreadTotal = useMemo(() => {
    const keys = new Set<string>();
    (unreadRows || []).forEach((c) => {
      if (isGroupConversation(c)) {
        const phone = (c.lead?.phone || c.contact_phone || "").toLowerCase();
        const clean = phone.replace("@g.us", "").replace("-group", "").trim();
        if (allowedCrmGroupJids.has(phone) || allowedCrmGroupJids.has(clean)) keys.add(clean);
      } else {
        keys.add(c.lead_id || c.id);
      }
    });
    return keys.size;
  }, [unreadRows, allowedCrmGroupJids]);

  const pinnedSet = useMemo(() => new Set(userPins), [userPins]);
  const favoritesSet = useMemo(() => new Set(userFavorites), [userFavorites]);
  const mutedSet = useMemo(() => new Set(mutedConversationIds), [mutedConversationIds]);

  const conversations = useMemo(() => {
    const localArchivedSet = activeCompanyId ? new Set(getLocalArchived(activeCompanyId)) : new Set<string>();

    const mapped = rawConversations.map((c) => ({
      ...c,
      // O banco manda; o arquivo local só vale quando a coluna não existe (antes, arquivar neste
      // navegador escondia a conversa para sempre, mesmo depois de reaberta).
      is_archived: c.is_archived === undefined ? localArchivedSet.has(c.id) : c.is_archived,
      is_muted: mutedSet.has(c.id),
      is_pinned: pinnedSet.has(c.id),
      is_favorite: favoritesSet.has(c.id),
    }));

    const archiveMode = (filters as AdvancedChatFilters)?.archiveMode || "active_only";
    const convType = (filters as AdvancedChatFilters)?.conversationType || "all";
    const groupFolderId = (filters as AdvancedChatFilters)?.groupFolderId;

    const filtered = mapped.filter((c) => {
      if (archiveMode === "archived_only") {
        if (!c.is_archived) return false;
      } else if (archiveMode === "all") {
        // do not filter by is_archived
      } else {
        // default: active_only
        if (c.is_archived) return false;
      }

      const p = c.lead?.phone || c.contact_phone || "";
      const customF = (c.lead?.custom_fields as Record<string, any>) || {};
      const isGrp = p.length > 15 || p.includes("@g.us") || p.includes("-group") || customF.is_group === true;

      // STRICT RULE: If it's a WhatsApp group, it MUST be registered in CRM and have chat visibility enabled
      if (isGrp) {
        const cleanP = p.replace("@g.us", "").replace("-group", "").trim().toLowerCase();
        const isAllowed = allowedCrmGroupJids.has(p.toLowerCase()) || allowedCrmGroupJids.has(cleanP);
        if (!isAllowed) {
          return false;
        }

        // Folder filter: if a group folder is selected, filter strictly by groups belonging to that folder
        if (groupFolderId) {
          const folderJids = folderGroupJidsMap.get(groupFolderId);
          if (!folderJids) return false;
          const inFolder = folderJids.has(p.toLowerCase()) || folderJids.has(cleanP);
          if (!inFolder) return false;
        }
      } else if (groupFolderId) {
        // If a group folder filter is active, individual leads are not part of group folders
        return false;
      }

      if (convType !== "all") {
        if (convType === "group" && !isGrp) return false;
        if (convType === "individual" && isGrp) return false;
      }

      if (favoritesOnly && !c.is_favorite) return false;
      if ((filters as AdvancedChatFilters)?.waitingOnly && (isGrp || !c.waiting_since)) return false;
      if (hidesResolved(filters as AdvancedChatFilters) && c.status === "resolved" && !(showPinned && c.is_pinned)) return false;

      return true;
    });

    // Deduplicate conversations (especially groups) so the user never sees duplicate rows
    const seenGroupKeys = new Set<string>();
    const deduplicated = filtered.filter((c) => {
      const p = c.lead?.phone || c.contact_phone || "";
      const customF = (c.lead?.custom_fields as Record<string, any>) || {};
      const isGrp = p.length > 15 || p.includes("@g.us") || p.includes("-group") || customF.is_group === true;
      if (isGrp) {
        const cleanDigits = p.replace("@g.us", "").replace("-group", "").replace(/\D/g, "");
        const groupKey = cleanDigits || p.toLowerCase().trim();
        if (seenGroupKeys.has(groupKey)) {
          return false;
        }
        seenGroupKeys.add(groupKey);
      }
      return true;
    });

    return deduplicated.sort((a, b) => {
      if (a.is_pinned && !b.is_pinned) return -1;
      if (!a.is_pinned && b.is_pinned) return 1;
      return 0;
    });
  }, [rawConversations, pinnedSet, favoritesSet, mutedSet, activeCompanyId, filters, favoritesOnly, showPinned, allowedCrmGroupJids, folderGroupJidsMap]);

  // Auto-sync CRM groups into chat_conversations
  useQuery({
    queryKey: ["chat-auto-sync-crm-groups", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return { synced: 0 };
      try {
        // Fetch folder assignments
        const { data: gfa } = await supabase
          .from("group_folder_assignments" as any)
          .select("group_id")
          .eq("company_id", activeCompanyId);
        const folderGroupIds = new Set((gfa || []).map((a: any) => a.group_id));

        const { data: gcList } = await supabase
          .from("group_campaigns")
          .select("id, name, group_name, group_jid, instance_id, group_description, group_photo_url, config")
          .eq("company_id", activeCompanyId)
          .not("group_jid", "is", null);

        if (!gcList || gcList.length === 0) return { synced: 0 };

        const { data: existingConvs } = await supabase
          .from("chat_conversations")
          .select("id, contact_name, contact_phone, lead_id, instance_id, is_archived, archived_by")
          .eq("company_id", activeCompanyId);

        const convPhoneMap = new Map<string, any>();
        (existingConvs || []).forEach((c) => {
          if (c.contact_phone) {
            const digits = c.contact_phone.replace("@g.us", "").replace("-group", "").replace(/\D/g, "");
            convPhoneMap.set(c.contact_phone.toLowerCase(), c);
            if (digits) convPhoneMap.set(digits, c);
          }
        });

        let changesMade = false;

        for (const gc of gcList) {
          const rawJid = gc.group_jid;
          if (!rawJid) continue;
          let validJid = rawJid.trim();
          if (validJid.endsWith("-group")) validJid = validJid.replace(/-group$/, "@g.us");
          if (!validJid.includes("@g.us")) {
            const d = validJid.replace(/\D/g, "");
            if (d.startsWith("1203") || d.length >= 15) validJid = `${d}@g.us`;
          }
          if (!validJid.includes("@g.us")) continue;

          const cleanDigits = validJid.replace("@g.us", "").replace(/\D/g, "");
          const groupName = gc.group_name || gc.name || "Grupo WhatsApp";
          const targetInstanceId = gc.instance_id || null;
          const cfg = (gc.config as Record<string, any>) || {};

          const isExplicit = cfg.is_crm_group === true || cfg.registered_in_crm === true || folderGroupIds.has(gc.id);
          const showInChat = cfg.show_in_chat !== false;

          const existingConv = convPhoneMap.get(validJid.toLowerCase()) || convPhoneMap.get(cleanDigits);

          // If NOT an explicit CRM group or toggled off, ensure it is archived in chat_conversations
          if (!isExplicit || !showInChat) {
            if (existingConv && !existingConv.is_archived) {
              await supabase
                .from("chat_conversations")
                .update({ is_archived: true, updated_at: new Date().toISOString() })
                .eq("id", existingConv.id);
              changesMade = true;
            }
            continue;
          }

          if (!existingConv) {
            let leadId: string | null = null;
            const { data: exLead } = await supabase
              .from("leads")
              .select("id")
              .eq("company_id", activeCompanyId)
              .in("phone", [cleanDigits, validJid])
              .maybeSingle();

            if (exLead?.id) {
              leadId = exLead.id;
            } else {
              const { data: newLead } = await supabase
                .from("leads")
                .insert({
                  company_id: activeCompanyId,
                  name: groupName,
                  phone: cleanDigits,
                  status: "active",
                  custom_fields: {
                    is_group: true,
                    group_jid: validJid,
                    description: gc.group_description,
                    pictureUrl: gc.group_photo_url,
                  },
                })
                .select("id")
                .maybeSingle();
              if (newLead?.id) leadId = newLead.id;
            }

            await supabase.from("chat_conversations").insert({
              company_id: activeCompanyId,
              instance_id: targetInstanceId,
              lead_id: leadId,
              contact_phone: validJid,
              contact_name: groupName,
              status: "open",
              is_archived: false,
              unread_count: 0,
              last_message_preview: "Grupo sincronizado do CRM",
              last_message_at: new Date().toISOString(),
            });

            changesMade = true;
          } else {
            const updates: Record<string, any> = {};
            if (existingConv.contact_name === "Grupo" || !existingConv.contact_name) {
              updates.contact_name = groupName;
            }
            if (existingConv.is_archived && !existingConv.archived_by) {
              updates.is_archived = false;
            }
            if (!existingConv.instance_id && targetInstanceId) {
              updates.instance_id = targetInstanceId;
            }
            if (existingConv.contact_phone !== validJid) {
              updates.contact_phone = validJid;
            }
            if (!existingConv.lead_id) {
              const { data: exLead } = await supabase
                .from("leads")
                .select("id")
                .eq("company_id", activeCompanyId)
                .in("phone", [cleanDigits, validJid])
                .maybeSingle();

              if (exLead?.id) {
                updates.lead_id = exLead.id;
              } else {
                const { data: newLead } = await supabase
                  .from("leads")
                  .insert({
                    company_id: activeCompanyId,
                    name: groupName,
                    phone: cleanDigits,
                    status: "active",
                    custom_fields: {
                      is_group: true,
                      group_jid: validJid,
                      description: gc.group_description,
                      pictureUrl: gc.group_photo_url,
                    },
                  })
                  .select("id")
                  .maybeSingle();
                if (newLead?.id) updates.lead_id = newLead.id;
              }
            }

            if (Object.keys(updates).length > 0) {
              updates.updated_at = new Date().toISOString();
              await supabase
                .from("chat_conversations")
                .update(updates)
                .eq("id", existingConv.id);
              changesMade = true;
            }
          }
        }

        if (changesMade) {
          queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });
        }
        return { synced: gcList.length };
      } catch (err) {
        console.warn("[useChat] Error auto-syncing CRM groups:", err);
        return { synced: 0 };
      }
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 60000,
  });


  // 2. Fetch Pipeline Stages
  const {
    data: pipelineStages = [],
    isLoading: isStagesLoading,
  } = useQuery({
    queryKey: ["pipeline-stages", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];

      const { data, error } = await supabase
        .from("pipeline_stages")
        .select("*")
        .eq("company_id", activeCompanyId)
        .order("order_index", { ascending: true });

      if (error) throw error;
      return data as PipelineStage[];
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 300000, // 5 minutes stale time as pipeline stages change rarely
  });

  // 3. Fetch Quick Templates
  const {
    data: templates = [],
    isLoading: isTemplatesLoading,
  } = useQuery({
    queryKey: ["chat-templates", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];

      const { data, error } = await supabase
        .from("chat_templates")
        .select("*")
        .eq("company_id", activeCompanyId)
        .order("shortcut", { ascending: true });

      if (error) throw error;
      return data as ChatTemplate[];
    },
    enabled: !!activeCompanyId && !!user,
    staleTime: 300000, // 5 minutes stale time
  });

  // 4. Send Message Mutation
  const sendMessageMutation = useMutation({
    mutationFn: async (payload: {
      conversationId: string;
      body?: string;
      mediaUrl?: string;
      mediaType?: string;
      isInternal?: boolean;
    }) => {
      const { data, error } = await supabase.functions.invoke("chat-send-message", {
        body: payload,
      });

      if (error || !data.success) {
        throw new Error(error?.message || data?.error || "Erro ao enviar mensagem.");
      }

      return data.message as ChatMessage;
    },
    onSuccess: (message) => {
      if (!message?.conversation_id) return;

      // Inserir a mensagem imediatamente no cache
      queryClient.setQueryData(["chat-messages", message.conversation_id], (oldData: any) => {
        if (!oldData || !oldData.pages) return oldData;

        const exists = oldData.pages.some((page: any[]) =>
          page.some((m) =>
            m.id === message.id ||
            (message.message_id && m.message_id === message.message_id) ||
            (message.zaap_id && m.zaap_id === message.zaap_id)
          )
        );

        if (exists) return oldData;

        const newPages = [...oldData.pages];
        if (newPages.length === 0) {
          newPages.push([message]);
        } else {
          newPages[0] = [message, ...newPages[0]];
        }

        return { ...oldData, pages: newPages };
      });

      // Atualizar a Inbox imediatamente no cache
      queryClient.setQueriesData(
        { queryKey: ["chat-conversations", activeCompanyId] },
        (oldData: any) => {
          if (!oldData || !oldData.pages) return oldData;

          const newPages = oldData.pages.map((page: any[]) =>
            page.map((conv) => {
              if (conv.id !== message.conversation_id) return conv;

              return {
                ...conv,
                last_message_preview: message.is_internal
                  ? `[Nota Interna] ${message.body || "[Mídia]"}`
                  : message.body || "[Mídia]",
                last_message_at: message.created_at,
                updated_at: message.created_at,
              };
            })
          );

          return { ...oldData, pages: newPages };
        }
      );

      // Fallback leve para consistência
      queryClient.invalidateQueries({ queryKey: ["chat-messages", message.conversation_id], refetchType: "inactive" } as any);
      queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId], refetchType: "inactive" } as any);
    },
    onError: (error) => {
      toast({
        title: "Falha ao enviar",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Reflete a mudança na lista na hora e depois confirma com o banco.
  const patchConversation = (id: string, changes: Partial<ChatConversation>) => {
    queryClient.setQueriesData({ queryKey: ["chat-conversations", activeCompanyId] }, (old: any) =>
      old?.pages
        ? { ...old, pages: old.pages.map((page: any[]) => page.map((c) => (c.id === id ? { ...c, ...changes } : c))) }
        : old,
    );
    ["chat-conversations", "chat-pinned-conversations", "chat-conversation-direct", "chat-lead-conversations", "chat-unread-total"]
      .forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  };

  // 5. Update Conversation Status (e.g. resolve, mark waiting)
  const updateConversationStatusMutation = useMutation({
    mutationFn: async ({
      conversationId,
      status,
    }: {
      conversationId: string;
      status: ChatConversation["status"];
    }) => {
      const updates: Record<string, any> = { status };
      if (status === "resolved") {
        updates.waiting_since = null;
        updates.unread_count = 0;
      }
      const { data, error } = await supabase
        .from("chat_conversations")
        .update(updates)
        .eq("id", conversationId)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (updated) => {
      patchConversation(updated.id, {
        status: updated.status as ChatConversation["status"],
        unread_count: updated.unread_count,
        waiting_since: updated.waiting_since,
      });
    },
    onError: (error: Error) => {
      toast({ title: "Não foi possível mudar o status", description: error.message, variant: "destructive" });
    },
  });

  // 6. Assign Operator Mutation
  const assignOperatorMutation = useMutation({
    mutationFn: async ({
      conversationId,
      operatorId,
    }: {
      conversationId: string;
      operatorId: string | null;
    }) => {
      const { data, error } = await supabase
        .from("chat_conversations")
        .update({
          operator_id: operatorId,
          status: operatorId ? "in_progress" : "open",
        })
        .eq("id", conversationId)
        .select()
        .single();

      if (error) throw error;

      // Log to attribution history if assigned
      if (operatorId && user) {
        await supabase.from("chat_attribution_history").insert({
          conversation_id: conversationId,
          assigned_by: user.id,
          assigned_to: operatorId,
        });
      }

      return data;
    },
    onSuccess: (updated) => {
      patchConversation(updated.id, {
        operator_id: updated.operator_id,
        status: updated.status as ChatConversation["status"],
      });
    },
  });

  // 6.5. Update Conversation Instance Mutation (Select connection)
  const updateConversationInstanceMutation = useMutation({
    mutationFn: async ({
      conversationId,
      instanceId,
    }: {
      conversationId: string;
      instanceId: string | null;
    }) => {
      const { data, error } = await supabase
        .from("chat_conversations")
        .update({ instance_id: instanceId })
        .eq("id", conversationId)
        .select(`
          id,
          company_id,
          instance_id,
          status,
          operator_id,
          unread_count,
          last_message_preview,
          last_message_at,
          tags,
          waiting_since,
          created_at,
          updated_at,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (updatedConv) => {
      queryClient.setQueriesData({ queryKey: ["chat-conversations", activeCompanyId] }, (oldData: any) => {
        if (!oldData || !oldData.pages) return oldData;
        const newPages = oldData.pages.map((page: any[]) => {
          return page.map((conv) => (conv.id === updatedConv.id ? { ...conv, ...updatedConv } : conv));
        });
        return { ...oldData, pages: newPages };
      });
      queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });
      queryClient.invalidateQueries({ queryKey: ["chat-lead-conversations"] });
    },
    onError: (err: any) => {
      console.error("[useChat] Erro ao trocar conexão:", err);
    },
  });

  // 7. Update Lead Stage Mutation
  const updateLeadStageMutation = useMutation({
    mutationFn: async ({ leadId, stageId }: { leadId: string; stageId: string }) => {
      const { data, error } = await supabase
        .from("leads")
        .update({ pipeline_stage_id: stageId })
        .eq("id", leadId)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });
    },
  });

  // 8. Create Conversation
  const createConversationMutation = useMutation({
    mutationFn: async ({ leadId, instanceId, contactPhone, contactName }: {
      leadId: string;
      instanceId?: string;
      contactPhone?: string;
      contactName?: string;
    }) => {
      if (!activeCompanyId) throw new Error("Sem empresa ativa");
      
      let query = supabase
        .from("chat_conversations")
        .select(`
          id,
          company_id,
          instance_id,
          status,
          operator_id,
          unread_count,
          last_message_preview,
          last_message_at,
          tags,
          waiting_since,
          created_at,
          updated_at,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .eq("company_id", activeCompanyId)
        .eq("lead_id", leadId);

      if (instanceId) {
        query = query.eq("instance_id", instanceId);
      }

      const { data: existingList, error: queryErr } = await query
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1);

      if (queryErr) throw queryErr;

      if (existingList && existingList.length > 0) {
        return existingList[0] as unknown as ChatConversation;
      }

      const { data, error } = await supabase
        .from("chat_conversations")
        .insert({
          company_id: activeCompanyId,
          lead_id: leadId,
          instance_id: instanceId || null,
          status: "open",
          unread_count: 0,
          ...(contactPhone ? { contact_phone: contactPhone, contact_name: contactName || null } : {}),
        })
        .select(`
          id,
          company_id,
          instance_id,
          status,
          operator_id,
          unread_count,
          last_message_preview,
          last_message_at,
          tags,
          waiting_since,
          created_at,
          updated_at,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .single();

      if (error) throw error;
      return data as unknown as ChatConversation;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });
      queryClient.invalidateQueries({ queryKey: ["chat-lead-conversations"] });
    },
  });

  // 9. Create Chat Template
  const createTemplateMutation = useMutation({
    mutationFn: async (payload: { shortcut: string; title: string; body: string }) => {
      const { data, error } = await supabase
        .from("chat_templates")
        .insert({
          company_id: activeCompanyId,
          shortcut: payload.shortcut,
          title: payload.title,
          body: payload.body,
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat-templates", activeCompanyId] });
      toast({ title: "Template criado", description: "O atalho rápido já está disponível." });
    },
  });

  // 9. Realtime Subscription Setup for the Unified Inbox
  useEffect(() => {
    if (!activeCompanyId) return;

    console.log(`[Realtime] Subscribing to Chat channels for company ${activeCompanyId}`);

    const channel = supabase
      .channel("chat-realtime-changes")
      .on(
        "postgres_changes",
        {
          event: "update",
          schema: "public",
          table: "chat_conversations",
          filter: `company_id=eq.${activeCompanyId}`,
        },
        (payload) => {
          const updatedConv = payload.new as ChatConversation;
          queryClient.setQueriesData({ queryKey: ["chat-conversations", activeCompanyId] }, (oldData: any) => {
            if (!oldData || !oldData.pages) return oldData;
            const newPages = oldData.pages.map((page: any[]) => {
              return page.map((conv) => (conv.id === updatedConv.id ? { ...conv, ...updatedConv } : conv));
            });
            return { ...oldData, pages: newPages };
          });
          
          // Fallback robusto: se a mensagem não chegar pelo realtime de chat_messages (devido ao RLS complexo),
          // o update da conversa garante que vamos buscar a nova mensagem.
          if (activeConversationIdRef.current === updatedConv.id) {
            queryClient.invalidateQueries({ queryKey: ["chat-messages", updatedConv.id] });
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "insert",
          schema: "public",
          table: "chat_messages",
          filter: `company_id=eq.${activeCompanyId}`,
        },
        (payload) => {
          const newMsg = payload.new as ChatMessage;
          
          // Granular update for messages
          queryClient.setQueryData(["chat-messages", newMsg.conversation_id], (oldData: any) => {
            if (!oldData || !oldData.pages) return oldData;

            // Previne duplicação na tela caso cheguem dois webhooks
            const exists = oldData.pages.some((page: any[]) => 
              page.some((m) => m.id === newMsg.id || (m.message_id && m.message_id === newMsg.message_id))
            );
            if (exists) return oldData;

            const newPages = [...oldData.pages];
            if (newPages.length > 0) {
              newPages[0] = [newMsg, ...newPages[0]];
            }
            return { ...oldData, pages: newPages };
          });

          // Granular update for conversations
          // Note: we can't easily know all filter keys, so we invalidate as a fallback 
          // or we can invalidate after a delay. We will use a soft update for the current active filters.
          queryClient.setQueriesData({ queryKey: ["chat-conversations", activeCompanyId] }, (oldData: any) => {
            if (!oldData || !oldData.pages) return oldData;
            const newPages = oldData.pages.map((page: any[]) => {
              return page.map((conv) => {
                if (conv.id === newMsg.conversation_id) {
                  return {
                    ...conv,
                    last_message_preview: newMsg.is_internal ? `[Nota Interna] ${newMsg.body || '[Mídia]'}` : (newMsg.body || '[Mídia]'),
                    last_message_at: newMsg.created_at,
                    // Não soma aqui: o banco já soma (handle_chat_message_insert) e a atualização da
                    // conversa chega pelo realtime; somar nos dois lugares mostrava o número errado.
                    // Conversa aberta na tela: fica zerada.
                    unread_count: conv.id === activeConversationIdRef.current ? 0 : conv.unread_count
                  };
                }
                return conv;
              });
            });
            return { ...oldData, pages: newPages };
          });

          // Mensagem do contato na conversa que está aberta: já foi vista, zera as não lidas no banco.
          if (newMsg.sender_type === "lead" && newMsg.conversation_id === activeConversationIdRef.current) {
            supabase
              .from("chat_conversations")
              .update({ unread_count: 0 })
              .eq("id", newMsg.conversation_id)
              .then(({ error }) => {
                if (error) console.warn("[useChat] Falha ao zerar não lidas da conversa aberta:", error.message);
              });
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "update",
          schema: "public",
          table: "chat_messages",
          filter: `company_id=eq.${activeCompanyId}`,
        },
        (payload) => {
          const updatedMsg = payload.new as ChatMessage;

          // Atualiza status e dados da mensagem imediatamente no cache
          queryClient.setQueryData(["chat-messages", updatedMsg.conversation_id], (oldData: any) => {
            if (!oldData || !oldData.pages) return oldData;

            const newPages = oldData.pages.map((page: any[]) =>
              page.map((m) => {
                if (m.id === updatedMsg.id || (updatedMsg.message_id && m.message_id === updatedMsg.message_id)) {
                  return { ...m, ...updatedMsg };
                }
                return m;
              })
            );
            return { ...oldData, pages: newPages };
          });

          // Atualiza preview da conversa caso a mensagem tenha falhado ou seja a última
          queryClient.setQueriesData({ queryKey: ["chat-conversations", activeCompanyId] }, (oldData: any) => {
            if (!oldData || !oldData.pages) return oldData;
            const newPages = oldData.pages.map((page: any[]) => {
              return page.map((conv) => {
                if (conv.id === updatedMsg.conversation_id) {
                  const preview = updatedMsg.status === 'failed'
                    ? `⚠️ [Falha] ${updatedMsg.body || '[Mídia]'}`
                    : (updatedMsg.is_internal ? `[Nota Interna] ${updatedMsg.body || '[Mídia]'}` : (updatedMsg.body || '[Mídia]'));
                  return {
                    ...conv,
                    last_message_preview: preview,
                  };
                }
                return conv;
              });
            });
            return { ...oldData, pages: newPages };
          });
        }
      )
      .subscribe();

    return () => {
      console.log("[Realtime] Unsubscribing from Chat channels");
      supabase.removeChannel(channel);
    };
  }, [activeCompanyId, queryClient]);

  return {
    conversations,
    archivedCount,
    userPins,
    fetchNextConversations,
    hasNextConversations,
    isFetchingNextConversations,
    pipelineStages,
    templates,
    isConversationsLoading,
    isRefreshingConversations,
    unreadTotal,
    isStagesLoading,
    isTemplatesLoading,
    refetchConversations,
    sendMessage: sendMessageMutation.mutateAsync,
    isSending: sendMessageMutation.isPending,
    updateConversationStatus: updateConversationStatusMutation.mutateAsync,
    updateConversationInstance: updateConversationInstanceMutation.mutateAsync,
    assignOperator: assignOperatorMutation.mutateAsync,
    updateLeadStage: updateLeadStageMutation.mutateAsync,
    createTemplate: createTemplateMutation.mutateAsync,
    createConversation: createConversationMutation.mutateAsync,
  };
}

export function useChatMessages(conversationId?: string) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // Escuta Realtime dedicada e imediata para a conversa aberta
  useEffect(() => {
    if (!conversationId) return;

    const channel = supabase
      .channel(`chat-msg-thread-${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "chat_messages",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const newMsg = payload.new as ChatMessage;
            queryClient.setQueryData(["chat-messages", conversationId], (oldData: any) => {
              if (!oldData || !oldData.pages) return oldData;
              const exists = oldData.pages.some((page: any[]) =>
                page.some((m) => m.id === newMsg.id || (m.message_id && m.message_id === newMsg.message_id))
              );
              if (exists) return oldData;
              const newPages = [...oldData.pages];
              if (newPages.length > 0) {
                newPages[0] = [newMsg, ...newPages[0]];
              } else {
                newPages.push([newMsg]);
              }
              return { ...oldData, pages: newPages };
            });
          } else if (payload.eventType === "UPDATE") {
            const updatedMsg = payload.new as ChatMessage;
            queryClient.setQueryData(["chat-messages", conversationId], (oldData: any) => {
              if (!oldData || !oldData.pages) return oldData;
              const newPages = oldData.pages.map((page: any[]) =>
                page.map((m) => {
                  if (m.id === updatedMsg.id || (updatedMsg.message_id && m.message_id === updatedMsg.message_id)) {
                    return { ...m, ...updatedMsg };
                  }
                  return m;
                })
              );
              return { ...oldData, pages: newPages };
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, queryClient]);

  // Fetch Messages for Selected Thread
  const {
    data: messagesData,
    isLoading: isMessagesLoading,
    fetchNextPage: fetchNextMessages,
    hasNextPage: hasNextMessages,
    isFetchingNextPage: isFetchingNextMessages,
    refetch: refetchMessages,
  } = useInfiniteQuery({
    queryKey: ["chat-messages", conversationId],
    initialPageParam: null as { created_at: string; id: string } | null,
    queryFn: async ({ pageParam }) => {
      if (!conversationId) return [];

      let query = supabase
        .from("chat_messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });

      if (pageParam) {
        query = query.or(`created_at.lt.${pageParam.created_at},and(created_at.eq.${pageParam.created_at},id.lt.${pageParam.id})`);
      }

      query = query.limit(50);

      const { data, error } = await query;

      if (error) {
        console.error("Error fetching messages:", error);
        throw error;
      }

      return data as ChatMessage[];
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage || lastPage.length < 50) return undefined;
      const last = lastPage[lastPage.length - 1];
      return { created_at: last.created_at, id: last.id };
    },
    enabled: !!conversationId && !!user,
    refetchInterval: 3000, // Fallback garantido: atualiza mensagens do chat aberto a cada 3 segundos
    refetchIntervalInBackground: true, // Força a busca mesmo se a aba estiver sem foco (split screen)
  });

  const markConversationAsReadMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("chat_conversations")
        .update({ unread_count: 0 })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ["chat-unread-total"] });
    }
  });

  const messages = messagesData ? [...messagesData.pages.flat()].reverse() : [];

  return {
    messages,
    isMessagesLoading,
    fetchNextMessages,
    hasNextMessages,
    isFetchingNextMessages,
    refetchMessages,
    markAsRead: markConversationAsReadMutation.mutateAsync,
  };
}
