import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

const LOCAL_PINS_KEY = (companyId: string, userId: string) => `qualify_pins_${companyId}_${userId}`;
const LOCAL_ARCHIVED_KEY = (companyId: string) => `qualify_archived_${companyId}`;
const LOCAL_FAVORITES_KEY = (companyId: string, userId: string) => `qualify_favorites_${companyId}_${userId}`;

export function getLocalFavorites(companyId: string, userId: string): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_FAVORITES_KEY(companyId, userId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveLocalFavorite(companyId: string, userId: string, convId: string) {
  const current = getLocalFavorites(companyId, userId);
  if (!current.includes(convId)) {
    localStorage.setItem(LOCAL_FAVORITES_KEY(companyId, userId), JSON.stringify([...current, convId]));
  }
}

export function removeLocalFavorite(companyId: string, userId: string, convId: string) {
  const current = getLocalFavorites(companyId, userId);
  localStorage.setItem(LOCAL_FAVORITES_KEY(companyId, userId), JSON.stringify(current.filter(id => id !== convId)));
}

export function getLocalPins(companyId: string, userId: string): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_PINS_KEY(companyId, userId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveLocalPin(companyId: string, userId: string, convId: string) {
  const current = getLocalPins(companyId, userId);
  if (!current.includes(convId)) {
    localStorage.setItem(LOCAL_PINS_KEY(companyId, userId), JSON.stringify([...current, convId]));
  }
}

export function removeLocalPin(companyId: string, userId: string, convId: string) {
  const current = getLocalPins(companyId, userId);
  localStorage.setItem(LOCAL_PINS_KEY(companyId, userId), JSON.stringify(current.filter(id => id !== convId)));
}

export function getLocalArchived(companyId: string): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_ARCHIVED_KEY(companyId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveLocalArchived(companyId: string, convId: string) {
  const current = getLocalArchived(companyId);
  if (!current.includes(convId)) {
    localStorage.setItem(LOCAL_ARCHIVED_KEY(companyId), JSON.stringify([...current, convId]));
  }
}

export function removeLocalArchived(companyId: string, convId: string) {
  const current = getLocalArchived(companyId);
  localStorage.setItem(LOCAL_ARCHIVED_KEY(companyId), JSON.stringify(current.filter(id => id !== convId)));
}

export function useConversationActions() {
  const { activeCompanyId } = useCompany();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const invalidateChatQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["chat-conversations"] });
    queryClient.invalidateQueries({ queryKey: ["chat-archived-count"] });
    queryClient.invalidateQueries({ queryKey: ["chat-pins"] });
    queryClient.invalidateQueries({ queryKey: ["chat-pinned-conversations"] });
    queryClient.invalidateQueries({ queryKey: ["chat-unread-total"] });
    queryClient.invalidateQueries({ queryKey: ["chat-conversation-direct"] });
    queryClient.invalidateQueries({ queryKey: ["chat-favorites"] });
    queryClient.invalidateQueries({ queryKey: ["chat-muted-conversations"] });
  };

  const muteMutation = useMutation({
    mutationFn: async ({ conversationId, isMuted }: { conversationId: string; isMuted: boolean }) => {
      if (!activeCompanyId || !user) throw new Error("Usuário ou empresa não selecionada");
      const { error } = await supabase.from("chat_notification_preferences" as any).upsert({
        company_id: activeCompanyId,
        conversation_id: conversationId,
        user_id: user.id,
        is_muted: isMuted,
        updated_at: new Date().toISOString(),
      }, { onConflict: "conversation_id,user_id" });
      if (error) throw error;
    },
    onSuccess: (_, { isMuted }) => {
      toast.success(isMuted ? "Notificações da conversa silenciadas." : "Notificações da conversa ativadas.");
      invalidateChatQueries();
    },
    onError: (error: Error) => toast.error(`Erro ao alterar notificações: ${error.message}`),
  });

  // 1. Pin Conversation
  const pinMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      if (!activeCompanyId || !user) throw new Error("Usuário ou empresa não selecionada");

      saveLocalPin(activeCompanyId, user.id, conversationId);

      try {
        const { error } = await supabase
          .from("chat_conversation_pins" as any)
          .upsert(
            {
              company_id: activeCompanyId,
              conversation_id: conversationId,
              user_id: user.id,
              created_at: new Date().toISOString(),
            },
            { onConflict: "conversation_id,user_id" }
          );
        if (error) console.warn("DB pin error, fallback to local state:", error);
      } catch (err) {
        console.warn("DB pin exception, fallback to local state:", err);
      }
    },
    onSuccess: () => {
      toast.success("Conversa fixada no topo!");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error pinning conversation:", err);
      toast.error(`Erro ao fixar conversa: ${err.message}`);
    },
  });

  // 2. Unpin Conversation
  const unpinMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      if (!activeCompanyId || !user) throw new Error("Usuário ou empresa não selecionada");

      removeLocalPin(activeCompanyId, user.id, conversationId);

      try {
        const { error } = await supabase
          .from("chat_conversation_pins" as any)
          .delete()
          .eq("conversation_id", conversationId)
          .eq("user_id", user.id);
        if (error) console.warn("DB unpin error, fallback to local state:", error);
      } catch (err) {
        console.warn("DB unpin exception, fallback to local state:", err);
      }
    },
    onSuccess: () => {
      toast.success("Conversa desafixada.");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error unpinning conversation:", err);
      toast.error(`Erro ao desafixar conversa: ${err.message}`);
    },
  });

  // 3. Mark as Unread
  const markUnreadMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      const { error } = await supabase
        .from("chat_conversations")
        .update({ unread_count: 1 })
        .eq("id", conversationId);

      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Conversa marcada como não lida.");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error marking unread:", err);
      toast.error("Erro ao marcar conversa como não lida.");
    },
  });

  // 4. Mark as Read
  const markReadMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      const { error } = await supabase
        .from("chat_conversations")
        .update({ unread_count: 0 })
        .eq("id", conversationId);

      if (error) throw error;
    },
    onSuccess: () => {
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error marking read:", err);
    },
  });

  // 5. Archive Conversation (with multi-tier schema fallback)
  const archiveMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      if (!user || !activeCompanyId) throw new Error("Usuário ou empresa não selecionada");

      // Save to local storage state for instant resilience
      saveLocalArchived(activeCompanyId, conversationId);

      // Tier 1: Try updating with all columns
      const res = await supabase
        .from("chat_conversations")
        .update({
          is_archived: true,
          archived_at: new Date().toISOString(),
          archived_by: user.id,
        } as any)
        .eq("id", conversationId)
        .select("id");

      if (res.error || !res.data?.length) {
        // Tier 2: Try minimal update (is_archived only)
        const res2 = await supabase
          .from("chat_conversations")
          .update({ is_archived: true } as any)
          .eq("id", conversationId)
          .select("id");

        if (res2.error || !res2.data?.length) {
          removeLocalArchived(activeCompanyId, conversationId);
          throw res2.error || new Error("Conversa não encontrada ou sem permissão para arquivar.");
        }
      }
    },
    onSuccess: () => {
      toast.success("Conversa arquivada.");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error archiving conversation:", err);
      toast.error(`Erro ao arquivar conversa: ${err.message}`);
    },
  });

  // 6. Unarchive Conversation (with multi-tier schema fallback)
  const unarchiveMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      if (!activeCompanyId) return;

      removeLocalArchived(activeCompanyId, conversationId);

      // Tier 1: Try full update
      const res = await supabase
        .from("chat_conversations")
        .update({
          is_archived: false,
          archived_at: null,
          archived_by: null,
        } as any)
        .eq("id", conversationId)
        .select("id");

      if (res.error || !res.data?.length) {
        // Tier 2: Try minimal update
        const res2 = await supabase
          .from("chat_conversations")
          .update({ is_archived: false } as any)
          .eq("id", conversationId)
          .select("id");

        if (res2.error || !res2.data?.length) {
          saveLocalArchived(activeCompanyId, conversationId);
          throw res2.error || new Error("Conversa não encontrada ou sem permissão para desarquivar.");
        }
      }
    },
    onSuccess: () => {
      toast.success("Conversa desarquivada.");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      console.error("Error unarchiving conversation:", err);
      toast.error(`Erro ao desarquivar conversa: ${err.message}`);
    },
  });

  // 7. Create Lead from Conversation (Manual creation when lead is not in CRM)
  const createLeadMutation = useMutation({
    mutationFn: async ({ conversationId, phone, name }: { conversationId: string; phone: string; name?: string | null }) => {
      if (!activeCompanyId || !user) throw new Error("Usuário ou empresa não selecionada");
      if (!phone) throw new Error("Telefone do contato é obrigatório");

      const cleanPhone = phone.trim();
      const digitsOnly = cleanPhone.replace(/\D/g, "");
      const cleanName = (name && name !== cleanPhone && name !== digitsOnly) ? name.trim() : (cleanPhone || "Novo Lead");

      // 1. Check if lead already exists in CRM (by exact phone, digits, or ending digits)
      const last8 = digitsOnly.length >= 8 ? digitsOnly.slice(-8) : digitsOnly;
      let existingLeadQuery = supabase
        .from("leads")
        .select("id, company_id, name, user_id")
        .order("created_at", { ascending: false })
        .limit(1);

      if (digitsOnly) {
        existingLeadQuery = existingLeadQuery.or(`phone.eq.${digitsOnly},phone.eq.${cleanPhone},phone.ilike.%${last8}`);
      } else {
        existingLeadQuery = existingLeadQuery.eq("phone", cleanPhone);
      }

      const { data: existingLeads } = await existingLeadQuery;
      const existingLead = existingLeads?.[0];

      let leadId = existingLead?.id;

      if (existingLead) {
        // If lead already exists, update its company_id and name if needed
        const updates: Record<string, any> = {};
        if (!existingLead.company_id && activeCompanyId) updates.company_id = activeCompanyId;
        if ((!existingLead.name || existingLead.name === existingLead.phone) && cleanName) updates.name = cleanName;
        
        if (Object.keys(updates).length > 0) {
          await supabase.from("leads").update(updates).eq("id", existingLead.id);
        }
      } else {
        // Insert new lead into CRM with upsert fallback
        const { data: newLead, error: insertError } = await supabase
          .from("leads")
          .upsert(
            {
              company_id: activeCompanyId,
              user_id: user.id,
              phone: digitsOnly || cleanPhone,
              name: cleanName,
              status: "active",
            },
            { onConflict: "company_id, phone" }
          )
          .select("id")
          .single();

        if (insertError) {
          // If conflict occurred despite check, try to fetch the conflicting lead
          const { data: fallbackLead } = await supabase
            .from("leads")
            .select("id")
            .eq("company_id", activeCompanyId)
            .eq("phone", digitsOnly || cleanPhone)
            .maybeSingle();

          if (fallbackLead?.id) {
            leadId = fallbackLead.id;
          } else {
            throw insertError;
          }
        } else if (newLead) {
          leadId = newLead.id;
        }
      }

      if (!leadId) throw new Error("Não foi possível obter o ID do Lead");

      // 2. Link conversation with the created lead_id
      const { error: updateConvError } = await supabase
        .from("chat_conversations")
        .update({ 
          lead_id: leadId,
          contact_name: cleanName || undefined
        })
        .eq("id", conversationId);

      if (updateConvError) throw updateConvError;

      return leadId;
    },
    onSuccess: () => {
      toast.success("Lead cadastrado com sucesso no CRM!");
      invalidateChatQueries();
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      queryClient.invalidateQueries({ queryKey: ["leads-stats"] });
    },
    onError: (err: any) => {
      console.error("Error creating lead from conversation:", err);
      toast.error(`Erro ao cadastrar lead: ${err.message}`);
    },
  });

  // 8. Delete Conversation (Permanently removes conversation and message history)
  const deleteMutation = useMutation({
    mutationFn: async (conversationId: string) => {
      if (!activeCompanyId) throw new Error("Sem empresa selecionada");

      if (user) removeLocalPin(activeCompanyId, user.id, conversationId);
      removeLocalArchived(activeCompanyId, conversationId);

      try {
        await supabase
          .from("chat_conversation_pins" as any)
          .delete()
          .eq("conversation_id", conversationId);
      } catch (e) {
        // ignore pin delete error if table doesn't have it
      }

      try {
        await supabase
          .from("chat_messages")
          .delete()
          .eq("conversation_id", conversationId);
      } catch (e) {
        // ignore if handled by cascade
      }

      const { error } = await supabase
        .from("chat_conversations")
        .delete()
        .eq("id", conversationId)
        .eq("company_id", activeCompanyId);

      if (error) throw error;
      return conversationId;
    },
    onSuccess: (deletedId) => {
      toast.success("Conversa apagada com sucesso!");
      invalidateChatQueries();
      queryClient.removeQueries({ queryKey: ["chat-messages", deletedId] });
    },
    onError: (err: any) => {
      console.error("Error deleting conversation:", err);
      toast.error(`Erro ao apagar conversa: ${err.message}`);
    },
  });

  // Favorite / Unfavorite Conversation
  const favoriteMutation = useMutation({
    mutationFn: async ({ conversationId, isFavorite }: { conversationId: string; isFavorite: boolean }) => {
      if (!activeCompanyId || !user) throw new Error("Usuário ou empresa não selecionada");
      const table = supabase.from("chat_conversation_favorites" as any);
      const { error } = isFavorite
        ? await table.upsert(
            { company_id: activeCompanyId, conversation_id: conversationId, user_id: user.id },
            { onConflict: "conversation_id,user_id" },
          )
        : await table.delete().eq("conversation_id", conversationId).eq("user_id", user.id);

      // Banco indisponível: guarda no navegador; a próxima leitura das favoritas envia para o banco.
      if (error && isFavorite) saveLocalFavorite(activeCompanyId, user.id, conversationId);
      if (!isFavorite) removeLocalFavorite(activeCompanyId, user.id, conversationId);
      if (error) console.warn("[useConversationActions] Favorita não gravada no banco:", error.message);
    },
    onSuccess: (_, { isFavorite }) => {
      toast.success(isFavorite ? "Conversa adicionada aos favoritos!" : "Conversa removida dos favoritos.");
      invalidateChatQueries();
    },
    onError: (err: any) => {
      toast.error(`Erro ao atualizar favoritos: ${err.message}`);
    },
  });

  return {
    pinConversation: pinMutation.mutateAsync,
    unpinConversation: unpinMutation.mutateAsync,
    markConversationUnread: markUnreadMutation.mutateAsync,
    markConversationRead: markReadMutation.mutateAsync,
    archiveConversation: archiveMutation.mutateAsync,
    unarchiveConversation: unarchiveMutation.mutateAsync,
    setConversationMuted: muteMutation.mutateAsync,
    toggleFavoriteConversation: favoriteMutation.mutateAsync,
    createLeadFromConversation: createLeadMutation.mutateAsync,
    deleteConversation: deleteMutation.mutateAsync,
    isDeleting: deleteMutation.isPending,
    isCreatingLead: createLeadMutation.isPending,
    isPending:
      pinMutation.isPending ||
      unpinMutation.isPending ||
      markUnreadMutation.isPending ||
      markReadMutation.isPending ||
      archiveMutation.isPending ||
      unarchiveMutation.isPending ||
      muteMutation.isPending ||
      favoriteMutation.isPending ||
      createLeadMutation.isPending ||
      deleteMutation.isPending,
  };
}
