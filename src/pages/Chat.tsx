import { useState, useEffect, useMemo, useRef } from "react";
import { useSearchParams, useParams, useNavigate, useLocation } from "react-router-dom";
import { MessageSquarePlus, Loader2, ChevronLeft, CheckCircle2, Radio, Pin, Search, Users, UserRound, PanelRight, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { useChat, useChatMessages } from "@/hooks/useChat";
import { useInstances } from "@/hooks/useInstances";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

import { toast } from "sonner";
import InboxList from "@/components/chat/InboxList";
import { ChatCopilotView } from "@/components/chat/ChatCopilotView";
import MessageThread from "@/components/chat/MessageThread";
import ChatComposer from "@/components/chat/ChatComposer";
import ChatSidebar from "@/components/chat/ChatSidebar";
import ConversationSearch from "@/components/chat/ConversationSearch";
import NewConversationDialog from "@/components/chat/NewConversationDialog";
import ConversationActionsMenu from "@/components/chat/actions/ConversationActionsMenu";
import { ChatHeaderTags } from "@/components/chat/tags/ChatHeaderTags";
import type { ChatConversation } from "@/hooks/useChat";
import { formatContactName, formatPhone, isGroupConversation } from "@/lib/chat/chatHelpers";

import { AdvancedChatFilters, DEFAULT_ADVANCED_CHAT_FILTERS } from "@/types/chatFilterTypes";

const CARD_STORAGE_KEY = "qualify_chat_client_card";

export default function Chat() {
  const { activeCompanyId, companies, setActiveCompany } = useCompany();
  const [searchParams] = useSearchParams();
  const { conversationId: routeConversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const phoneParam = searchParams.get("phone");
  const leadIdParam = searchParams.get("leadId");
  const conversationIdParam = searchParams.get("conversationId");
  const companyIdParam = searchParams.get("companyId");
  const copilotParam = searchParams.get("copilot");
  const [selectedConvId, setSelectedConvId] = useState<string | null>(copilotParam === "true" ? "copilot-ia" : (routeConversationId || conversationIdParam || null));
  useEffect(() => {
    if (companyIdParam && companyIdParam !== activeCompanyId && companies.some((company) => company.id === companyIdParam)) {
      setActiveCompany(companyIdParam);
    }
  }, [companyIdParam, activeCompanyId, companies, setActiveCompany]);
  const isCopilotActive = selectedConvId === "copilot-ia" || copilotParam === "true";
  // Card do cliente na lateral: aberto por padrão e lembra a escolha ao trocar de conversa.
  const [isCardOpen, setIsCardOpen] = useState(() => {
    try {
      return localStorage.getItem(CARD_STORAGE_KEY) !== "closed";
    } catch {
      return true;
    }
  });
  const toggleCard = (open: boolean) => {
    setIsCardOpen(open);
    try {
      localStorage.setItem(CARD_STORAGE_KEY, open ? "open" : "closed");
    } catch {
      // sem armazenamento, a escolha vale só até recarregar
    }
  };

  // Sync selectedConvId whenever the route conversationId changes
  useEffect(() => {
    if (copilotParam === "true") {
      setSelectedConvId("copilot-ia");
    } else if (routeConversationId || conversationIdParam) {
      setSelectedConvId(routeConversationId || conversationIdParam);
    } else {
      setSelectedConvId(null);
    }
  }, [routeConversationId, conversationIdParam, copilotParam]);

  const [mobileLeadDetailsOpen, setMobileLeadDetailsOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [targetMessageId, setTargetMessageId] = useState<string | null>(null);
  const [newConversation, setNewConversation] = useState<{ open: boolean; phone: string }>({ open: false, phone: "" });
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Handle selection with URL sync and browser history integration
  const handleSelectConv = (id: string | null) => {
    setSelectedConvId(id);
    if (id === "copilot-ia") {
      navigate("/chat?copilot=true", { replace: false });
    } else if (id) {
      if (routeConversationId !== id) {
        navigate(`/chat/${id}`, { replace: false });
      }
    } else {
      if (location.pathname !== "/chat" || location.search) {
        navigate("/chat", { replace: false });
      }
    }
  };

  // Busca e janelas são da conversa que estava aberta
  useEffect(() => {
    setIsSearchOpen(false);
    setTargetMessageId(null);
    setDroppedFile(null);
    setMobileLeadDetailsOpen(false);
  }, [selectedConvId]);

  const [filters, setFilters] = useState<AdvancedChatFilters>({
    ...DEFAULT_ADVANCED_CHAT_FILTERS,
    search: phoneParam || "",
  });

  // Hook state logic
  const {
    conversations,
    archivedCount,
    fetchNextConversations,
    hasNextConversations,
    isFetchingNextConversations,
    pipelineStages,
    templates,
    isConversationsLoading,
    isRefreshingConversations,
    unreadTotal,
    refetchConversations,
    sendMessage,
    isSending,
    updateConversationStatus,
    updateConversationInstance,
    assignOperator,
    createConversation,
  } = useChat(filters, selectedConvId);

  const { instances = [] } = useInstances();


  // Load selected conversation messages
  const {
    messages,
    isMessagesLoading,
    fetchNextMessages,
    hasNextMessages,
    isFetchingNextMessages,
    markAsRead,
  } = useChatMessages(selectedConvId || undefined);

  // Mark as read when conversation is opened
  useEffect(() => {
    // "copilot-ia" não é conversa do banco (gerava update inválido)
    if (selectedConvId && selectedConvId !== "copilot-ia") {
      markAsRead(selectedConvId).catch(console.error);
    }
  }, [selectedConvId, markAsRead]);

  // Load operator/team profiles from company_members
  const { data: operators = [], isLoading: isOperatorsLoading } = useQuery({
    queryKey: ["company-members-profiles", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data: members, error: memErr } = await supabase
        .from("company_members")
        .select("user_id")
        .eq("company_id", activeCompanyId)
        .eq("is_active", true);

      if (memErr) throw memErr;
      if (!members || members.length === 0) return [];

      const userIds = members.map((m: any) => m.user_id);
      
      const { data: profiles, error: profErr } = await supabase
        .from("profiles")
        .select("id, full_name, email")
        .in("id", userIds);
        
      if (profErr) throw profErr;

      return (profiles || []).map((p: any) => ({ id: p.id, name: p.full_name || p.email }));
    },
    enabled: !!activeCompanyId,
    staleTime: 300000,
  });

  // Query specific conversation by ID if navigated via /chat/:conversationId directly
  const { data: directConv } = useQuery({
    queryKey: ["chat-conversation-direct", selectedConvId, activeCompanyId],
    queryFn: async () => {
      if (!selectedConvId || !activeCompanyId) return null;
      const { data, error } = await supabase
        .from("chat_conversations")
        .select(`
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
          is_archived,
          archived_at,
          archived_by,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .eq("id", selectedConvId)
        .eq("company_id", activeCompanyId)
        .maybeSingle();

      if (error) {
        console.warn("[Chat] Direct conversation fetch error:", error);
        throw error;
      }
      return data as unknown as ChatConversation;
    },
    enabled: !!selectedConvId && !!activeCompanyId && !conversations.some(c => c.id === selectedConvId),
    staleTime: 60000,
  });

  // Ao filtrar ou resolver, a conversa aberta pode sair da lista: a última versão conhecida segura a tela
  // até a busca direta responder (senão ela pisca e perde o áudio que estiver sendo gravado).
  const lastSelectedRef = useRef<ChatConversation | null>(null);
  const selectedConv = useMemo(() => {
    if (!selectedConvId) return null;
    const found =
      conversations.find((c) => c.id === selectedConvId) ||
      (directConv?.id === selectedConvId ? directConv : null);
    if (found) lastSelectedRef.current = found;
    // null = a busca respondeu que a conversa não existe mais (apagada ou de outra empresa).
    if (!found && directConv === null) return null;
    const last = lastSelectedRef.current;
    return found || (last?.id === selectedConvId && last.company_id === activeCompanyId ? last : null);
  }, [conversations, selectedConvId, directConv, activeCompanyId]);
  const isGroup = isGroupConversation(selectedConv);

  // Find all conversations belonging to the currently selected lead from local conversations
  const leadConversations = useMemo(() => {
    if (!selectedConv?.lead_id) return [];
    return conversations.filter((c) => c.lead_id === selectedConv.lead_id);
  }, [conversations, selectedConv?.lead_id]);

  // Also fetch all conversations for this lead from the database to cover all instances (even if not in loaded pages)
  const { data: leadDbConversations = [], refetch: refetchLeadConversations } = useQuery({
    queryKey: ["chat-lead-conversations", selectedConv?.lead_id, activeCompanyId],
    queryFn: async () => {
      if (!selectedConv?.lead_id || !activeCompanyId) return [];
      const { data, error } = await supabase
        .from("chat_conversations")
        .select(`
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
          is_archived,
          archived_at,
          archived_by,
          lead:leads(id, name, phone, email, tags, custom_fields),
          operator:profiles(id, full_name, email),
          instance:instances(id, name, phone, provider, status)
        `)
        .eq("company_id", activeCompanyId)
        .eq("lead_id", selectedConv.lead_id)
        .order("last_message_at", { ascending: false });

      if (error) {
        console.warn("[Chat] Error fetching lead conversations:", error);
        return [];
      }
      return (data || []) as unknown as ChatConversation[];
    },
    enabled: !!selectedConv?.lead_id && !!activeCompanyId,
    staleTime: 15000,
  });

  // Unified list of all conversations for this lead across all instances
  const allLeadConversations = useMemo(() => {
    const map = new Map<string, ChatConversation>();
    leadConversations.forEach((c) => map.set(c.id, c));
    leadDbConversations.forEach((c) => map.set(c.id, c));
    return Array.from(map.values());
  }, [leadConversations, leadDbConversations]);

  // A lista junta as conversas do mesmo contato em conexões diferentes numa linha só e soma as não
  // lidas; abrir a linha precisa zerar todas, não só a principal.
  const otherUnreadLeadConvIds = useMemo(
    () => allLeadConversations
      .filter((c) => c.id !== selectedConvId && (c.unread_count || 0) > 0)
      .map((c) => c.id)
      .join(","),
    [allLeadConversations, selectedConvId],
  );
  useEffect(() => {
    if (!selectedConvId || selectedConvId === "copilot-ia" || !otherUnreadLeadConvIds) return;
    otherUnreadLeadConvIds.split(",").forEach((id) => markAsRead(id).catch(console.error));
  }, [selectedConvId, otherUnreadLeadConvIds, markAsRead]);

  // Handle switching instance connection (canal)
  const handleSwitchInstance = async (val: string) => {
    if (!selectedConv) return;
    const targetInstanceId = val === "none" ? null : val;

    // If selecting the currently active instance, do nothing
    if (selectedConv.instance_id === targetInstanceId) return;

    try {
      if (targetInstanceId) {
        // 1. Check if a conversation on this instance already exists for this lead
        const existingTargetConv = allLeadConversations.find(
          (c) => c.instance_id === targetInstanceId
        );

        if (existingTargetConv) {
          // Channel already exists! Switch conversation directly to avoid unique constraint violation
          handleSelectConv(existingTargetConv.id);
          refetchConversations();
          const instName =
            instances.find((i) => i.id === targetInstanceId)?.name ||
            existingTargetConv.instance?.name ||
            "Canal selecionado";
          toast.success(`Canal alternado para ${instName}`);
          return;
        }

        // 2. If the current conversation does not have an instance attached yet, bind it
        if (!selectedConv.instance_id) {
          const updated = await updateConversationInstance({
            conversationId: selectedConv.id,
            instanceId: targetInstanceId,
          });
          if (updated?.id) {
            const instName =
              instances.find((i) => i.id === targetInstanceId)?.name || "Canal selecionado";
            toast.success(`Conexão vinculada a ${instName}`);
            refetchConversations();
            refetchLeadConversations();
          }
          return;
        }

        // 3. Current conversation is already on an instance, and target instance doesn't have a conversation yet:
        // Create a conversation for the new instance so both instances retain separate histories
        const newConv = await createConversation({
          leadId: selectedConv.lead_id,
          instanceId: targetInstanceId,
        });

        if (newConv?.id) {
          handleSelectConv(newConv.id);
          refetchConversations();
          refetchLeadConversations();
          const instName =
            instances.find((i) => i.id === targetInstanceId)?.name || "Canal selecionado";
          toast.success(`Novo canal aberto: ${instName}`);
        }
        return;
      }

      // If val === "none" (removing instance association)
      const updated = await updateConversationInstance({
        conversationId: selectedConv.id,
        instanceId: null,
      });
      if (updated?.id) {
        toast.success("Conexão desvinculada.");
        refetchConversations();
        refetchLeadConversations();
      }
    } catch (err: any) {
      toast.error(`Erro ao trocar conexão: ${err.message}`);
    }
  };

  const [isCreatingConv, setIsCreatingConv] = useState(false);

  // Auto-select conversation if conversationIdParam, leadIdParam or phoneParam is present
  useEffect(() => {
    if (!selectedConvId && !isConversationsLoading && !isCreatingConv) {
      if (conversationIdParam) {
        handleSelectConv(conversationIdParam);
      } else if (leadIdParam) {
        const match = conversations.find(c => c.lead?.id === leadIdParam);
        if (match) {
          handleSelectConv(match.id);
        } else {
          setIsCreatingConv(true);
          createConversation({ leadId: leadIdParam })
            .then((newConv) => {
              handleSelectConv(newConv.id);
            })
            .catch((err) => {
              console.error("Erro ao criar conversa:", err);
              if (phoneParam) {
                const phoneMatch = conversations.find(c => c.lead?.phone?.includes(phoneParam));
                if (phoneMatch) handleSelectConv(phoneMatch.id);
              }
            })
            .finally(() => setIsCreatingConv(false));
        }
      } else if (phoneParam) {
        const match = conversations.find(c => {
          const p = c.lead?.phone || "";
          return p.includes(phoneParam) || phoneParam.includes(p);
        });
        if (match) {
          handleSelectConv(match.id);
        }
      }
    }
  }, [conversationIdParam, leadIdParam, phoneParam, selectedConvId, isConversationsLoading, conversations, createConversation, isCreatingConv]);

  // Send message coordinator
  const handleSendMessage = async (text: string, isInternal: boolean, mediaUrl?: string, mediaType?: string) => {
    if (!selectedConvId) return;
    // Conversa que vai receber o envio (pode mudar abaixo, se a atual não tiver conexão).
    let targetConvId = selectedConvId;
    
    if (selectedConv && !selectedConv.operator_id) {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        await assignOperator({ conversationId: selectedConvId, operatorId: user.id });
      }
    }

    if (selectedConv && !selectedConv.instance_id && !isInternal) {
      const connectedInst = instances.find(i => i.status === "connected") || instances[0];
      if (connectedInst) {
        const existingForInst = allLeadConversations.find(c => c.instance_id === connectedInst.id);
        if (existingForInst) {
          // Antes trocava a tela mas mandava para a conversa antiga, sem conexão (erro 400).
          handleSelectConv(existingForInst.id);
          targetConvId = existingForInst.id;
        } else {
          await updateConversationInstance({ conversationId: selectedConvId, instanceId: connectedInst.id });
        }
      } else {
        toast.error("Selecione uma conexão para enviar a mensagem");
        return;
      }
    }

    return sendMessage({
      conversationId: targetConvId,
      body: text,
      mediaUrl,
      mediaType,
      isInternal,
    });
  };

  const handleBackToInbox = () => handleSelectConv(null);

  // A lista mostra o contato uma vez só, mesmo com conversa em mais de uma conexão; resolver vale para todas.
  const handleResolve = async () => {
    if (!selectedConv) return;
    const related = [selectedConv, ...allLeadConversations.filter((c) => c.id !== selectedConv.id && !isGroup)]
      .filter((c) => c.status !== "resolved");
    const isSameContact = (c: ChatConversation) =>
      c.id === selectedConv.id || (!!selectedConv.lead_id && c.lead_id === selectedConv.lead_id);
    const index = conversations.findIndex((c) => c.id === selectedConv.id);
    const next = index < 0
      ? undefined
      : conversations.slice(index + 1).find((c) => !isSameContact(c)) ||
        conversations.slice(0, index).reverse().find((c) => !isSameContact(c));

    try {
      await Promise.all(related.map((c) => updateConversationStatus({ conversationId: c.id, status: "resolved" })));
    } catch {
      return; // useChat já avisa a falha
    }

    // No celular volta para a lista; no computador segue para a próxima.
    const isDesktop = window.matchMedia("(min-width: 768px)").matches;
    handleSelectConv(isDesktop && next ? next.id : null);
    toast.success("Conversa resolvida", {
      action: {
        label: "Desfazer",
        onClick: () => {
          Promise.all(related.map((c) => updateConversationStatus({ conversationId: c.id, status: c.status })))
            .then(() => handleSelectConv(selectedConv.id))
            .catch(console.error);
        },
      },
    });
  };

  const handleAssign = async (value: string) => {
    if (!selectedConv) return;
    const operatorId = value === "none" ? null : value;
    try {
      await assignOperator({ conversationId: selectedConv.id, operatorId });
      const name = operators.find((o) => o.id === operatorId)?.name;
      toast.success(name ? `Conversa com ${name}` : "Conversa sem atendente");
    } catch (err: any) {
      toast.error(`Não foi possível transferir: ${err.message}`);
    }
  };

  const openCard = () => {
    if (window.matchMedia("(min-width: 1024px)").matches) toggleCard(!isCardOpen);
    else setMobileLeadDetailsOpen(true);
  };

  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");

  return (
    <div className="flex h-full w-full overflow-hidden bg-background/30 backdrop-blur-md border-0 md:border border-border/10 rounded-none md:rounded-2xl shadow-xl">
      {/* 1. Unified Inbox Column (Left) */}
      <div className={cn(
        "shrink-0 border-r border-border/40 h-full transition-all duration-300",
        "w-full md:w-[320px] lg:w-[360px]",
        selectedConvId ? "hidden md:block" : "block"
      )}>
        {isConversationsLoading || isOperatorsLoading ? (
          <div className="h-full min-w-0 flex items-center justify-center bg-card/5">
            <div className="text-center space-y-2">
              <Loader2 className="h-6 w-6 animate-spin text-primary mx-auto" />
              <p className="text-xs text-muted-foreground font-semibold">Carregando Inbox...</p>
            </div>
          </div>
        ) : (
          <InboxList
            conversations={conversations}
            archivedCount={archivedCount}
            selectedId={selectedConvId}
            onSelect={handleSelectConv}
            operators={operators}
            instances={instances}
            filters={filters}
            setFilters={setFilters}
            fetchNextPage={fetchNextConversations}
            hasNextPage={hasNextConversations}
            isFetchingNextPage={isFetchingNextConversations}
            unreadTotal={unreadTotal}
            isRefreshing={isRefreshingConversations}
            onNewConversation={(phone = "") => setNewConversation({ open: true, phone })}
          />
        )}
      </div>

      {/* 2. Chat Stream Column (Middle) */}
      <div
        className={cn(
          "flex-1 flex flex-col h-full min-h-0 bg-card/5 overflow-hidden relative min-w-0",
          !selectedConvId ? "hidden md:flex" : "flex"
        )}
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          if (selectedConv && !isCopilotActive) setIsDraggingFile(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDraggingFile(false);
        }}
        onDrop={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setIsDraggingFile(false);
          if (selectedConv && !isCopilotActive) setDroppedFile(e.dataTransfer.files[0] || null);
        }}
      >
        {isDraggingFile && (
          <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/90 text-primary">
            <Upload className="h-8 w-8" />
            <p className="text-sm font-semibold">Solte para anexar</p>
          </div>
        )}
        {isCopilotActive ? (
          <ChatCopilotView onBack={handleBackToInbox} />
        ) : selectedConv ? (
          <>
            {/* Header info */}
            <div className="min-w-0 p-2.5 md:p-3.5 md:px-4 border-b border-border/40 bg-card/10 flex justify-between items-center shrink-0">
              <div className="flex items-center gap-2 md:gap-3 min-w-0 flex-1">
                {/* Mobile back button ← */}
                <button 
                  onClick={handleBackToInbox}
                  className="md:hidden p-1.5 -ml-1 rounded-xl text-muted-foreground hover:bg-muted transition-colors flex items-center gap-1 font-bold text-xs shrink-0"
                  aria-label="Voltar para a caixa de entrada"
                >
                  <ChevronLeft className="h-5 w-5 text-primary" />
                </button>

                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {selectedConv.is_pinned && (
                      <Pin className="h-3.5 w-3.5 text-amber-500 shrink-0 fill-amber-500/20" title="Conversa Fixada" />
                    )}
                    <button
                      type="button"
                      onClick={openCard}
                      title={isGroup ? "Ver dados do grupo" : "Ver dados do cliente"}
                      className="flex items-center gap-1.5 min-w-0 group text-left"
                    >
                      {isGroup && <Users className="h-4 w-4 shrink-0 text-muted-foreground" />}
                      <h3 className="font-bold text-sm text-card-foreground leading-snug truncate group-hover:text-primary transition-colors">
                        {formatContactName(
                          selectedConv.lead?.name ||
                          (selectedConv.contact_name && selectedConv.contact_name !== "Grupo" ? selectedConv.contact_name : (isGroup ? "Grupo WhatsApp" : "Contato sem nome"))
                        )}
                      </h3>
                    </button>
                    {selectedConv.status === "resolved" && (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" /> Resolvida
                      </span>
                    )}
                    {selectedConv.is_archived && (
                      <span className="text-[10px] font-bold text-purple-600 bg-purple-500/10 px-1.5 py-0.2 rounded border border-purple-500/20 shrink-0">
                        Arquivada
                      </span>
                    )}
                  </div>

                  {/* Below Name: Phone + Connection/Instance Selector */}
                  <div className="flex items-center gap-2 flex-wrap">
                    {(() => {
                      const groupJid =
                        (selectedConv.lead?.custom_fields as any)?.group_jid ||
                        (selectedConv.contact_phone?.includes("@g.us") ? selectedConv.contact_phone : null) ||
                        (selectedConv.contact_phone?.includes("-group") ? selectedConv.contact_phone.replace("-group", "@g.us") : null);
                      const isGroup =
                        !!groupJid ||
                        selectedConv.contact_phone?.includes("@g.us") ||
                        selectedConv.contact_phone?.includes("-group") ||
                        (selectedConv.contact_phone && selectedConv.contact_phone.replace(/\D/g, "").length >= 15);
                      const displayId = isGroup
                        ? (groupJid || selectedConv.contact_phone || selectedConv.lead?.phone)
                        : (selectedConv.lead?.phone || selectedConv.contact_phone);

                      if (!displayId) return null;

                      return (
                        <>
                          <span
                            className={cn(
                              "max-w-full truncate text-[11px] font-mono leading-none transition-colors",
                              isGroup
                                ? "text-purple-600 dark:text-purple-400 font-semibold cursor-pointer hover:underline hover:text-purple-700 dark:hover:text-purple-300"
                                : "text-muted-foreground"
                            )}
                            onClick={() => {
                              if (displayId) {
                                navigator.clipboard.writeText(displayId);
                                toast.success(isGroup ? "ID do grupo copiado!" : "Telefone copiado!");
                              }
                            }}
                            title={isGroup ? "Clique para copiar o ID do grupo" : "Clique para copiar o telefone"}
                          >
                            {isGroup ? displayId : formatPhone(displayId)}
                          </span>
                          <span className="text-muted-foreground/30 text-[10px] hidden sm:inline">•</span>
                        </>
                      );
                    })()}

                    {/* Instance Connection Selector */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Select
                        value={selectedConv.instance_id || "none"}
                        onValueChange={handleSwitchInstance}
                      >
                        <SelectTrigger className="h-6 px-2 py-0.5 text-[11px] font-medium bg-background/60 hover:bg-background border-border/50 rounded-lg shadow-none focus:ring-0 gap-1.5 min-w-0 w-auto">
                          <div className="flex items-center gap-1.5 truncate">
                            {selectedConv.instance_id ? (
                              <>
                                <span className={cn(
                                  "h-2 w-2 rounded-full shrink-0",
                                  selectedConv.instance?.status === "connected" || instances.find(i => i.id === selectedConv.instance_id)?.status === "connected"
                                    ? "bg-emerald-500 animate-pulse"
                                    : "bg-amber-500"
                                )} />
                                <span className="font-semibold text-card-foreground truncate max-w-[120px] sm:max-w-[170px]">
                                  {selectedConv.instance?.name || instances.find(i => i.id === selectedConv.instance_id)?.name || "Instância Conectada"}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0 animate-ping" />
                                <span className="text-amber-600 dark:text-amber-400 font-semibold flex items-center gap-1">
                                  <Radio className="h-3 w-3" />
                                  Selecionar Conexão
                                </span>
                              </>
                            )}
                          </div>
                        </SelectTrigger>
                        <SelectContent className="z-[9999]">
                          <SelectItem value="none" className="text-xs text-muted-foreground">
                            Nenhuma Conexão
                          </SelectItem>
                          {instances.map((inst) => {
                            const hasHistory = allLeadConversations.some(c => c.instance_id === inst.id);
                            return (
                              <SelectItem key={inst.id} value={inst.id} className="text-xs">
                                <div className="flex items-center justify-between gap-3 w-full">
                                  <div className="flex items-center gap-2">
                                    <span className={cn(
                                      "h-2 w-2 rounded-full shrink-0",
                                      inst.status === "connected" ? "bg-emerald-500" : "bg-muted-foreground/40"
                                    )} />
                                    <span className="font-medium">{inst.name}</span>
                                    {inst.phoneNumber && (
                                      <span className="text-[10px] text-muted-foreground font-mono">
                                        ({inst.phoneNumber})
                                      </span>
                                    )}
                                  </div>
                                  {hasHistory && (
                                    <span className="text-[9px] bg-primary/10 text-primary px-1.5 py-0.2 rounded font-bold">
                                      Histórico
                                    </span>
                                  )}
                                </div>
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Quem está atendendo / transferir */}
                    <Select value={selectedConv.operator_id || "none"} onValueChange={handleAssign}>
                      <SelectTrigger
                        aria-label="Atendente"
                        title="Atendente responsável"
                        className="h-6 w-auto min-w-0 gap-1.5 rounded-lg border-border/50 bg-background/60 px-2 py-0.5 text-[11px] font-medium shadow-none focus:ring-0"
                      >
                        <div className="flex items-center gap-1 truncate">
                          <UserRound className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <span className="max-w-[120px] truncate">
                            {selectedConv.operator_id
                              ? operators.find((o) => o.id === selectedConv.operator_id)?.name || selectedConv.operator?.full_name || "Atendente"
                              : "Sem atendente"}
                          </span>
                        </div>
                      </SelectTrigger>
                      <SelectContent className="z-[9999]">
                        <SelectItem value="none" className="text-xs text-muted-foreground">Sem atendente</SelectItem>
                        {operators.map((o) => (
                          <SelectItem key={o.id} value={o.id} className="text-xs">{o.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Permanent Tags Row (Option 2) */}
                  {(selectedConv.lead?.id || selectedConv.lead_id) && (
                    <ChatHeaderTags
                      leadId={selectedConv.lead?.id || selectedConv.lead_id}
                      tags={selectedConv.lead?.tags || []}
                    />
                  )}
                </div>
              </div>

              {/* Status toggles & Conversation Actions Menu */}
              <div className="flex items-center gap-1 md:gap-1.5 shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setIsSearchOpen((open) => !open)}
                  aria-label="Buscar nesta conversa"
                  title="Buscar nesta conversa"
                  className={cn("h-8 w-8 rounded-lg text-muted-foreground", isSearchOpen && "bg-primary/10 text-primary")}
                >
                  <Search className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={openCard}
                  aria-label={isGroup ? "Dados do grupo" : "Dados do cliente"}
                  title={isGroup ? "Dados do grupo" : "Dados do cliente"}
                  className={cn("h-8 w-8 rounded-lg text-muted-foreground", isCardOpen && "lg:bg-primary/10 lg:text-primary")}
                >
                  <PanelRight className="h-4 w-4" />
                </Button>
                {selectedConv.status !== "resolved" ? (
                  <button
                    onClick={handleResolve}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap"
                  >
                    Resolver
                  </button>
                ) : (
                  <button
                    onClick={() => updateConversationStatus({ conversationId: selectedConv.id, status: "open" }).catch(console.error)}
                    className="px-2.5 py-1 rounded-full text-[11px] md:text-xs font-bold bg-blue-500/10 hover:bg-blue-500/20 text-blue-500 border border-blue-500/20 transition-all duration-300 cursor-pointer shadow-sm shadow-blue-500/5 whitespace-nowrap"
                  >
                    Reabrir
                  </button>
                )}

                <ConversationActionsMenu
                  conversation={selectedConv}
                  className="h-8 w-8 rounded-xl border border-border/40 bg-background/60 hover:bg-background"
                />
              </div>
            </div>

            {isSearchOpen && (
              <ConversationSearch
                key={selectedConv.id}
                conversationId={selectedConv.id}
                onSelectMessage={setTargetMessageId}
                onClose={() => setIsSearchOpen(false)}
              />
            )}

            {/* Bubble Messages stream */}
            <MessageThread
              operators={operators}
              onResend={(msg) => handleSendMessage(msg.body || "", false, msg.media_url || undefined, msg.media_type || undefined)}
              targetMessageId={targetMessageId}
              onTargetReached={() => setTargetMessageId(null)}
              conversation={selectedConv}
              messages={messages}
              isLoading={isMessagesLoading}
              fetchNextMessages={fetchNextMessages}
              hasNextMessages={hasNextMessages}
              isFetchingNextMessages={isFetchingNextMessages}
              onSelectConversation={(targetId) => {
                setFilters((prev) => ({ ...prev, conversationType: "all" }));
                handleSelectConv(targetId);
              }}
            />

            {/* Message composer */}
            <ChatComposer
              key={selectedConv.id}
              onSend={handleSendMessage}
              isSending={isSending}
              templates={templates}
              leadId={selectedConv?.lead?.id || selectedConv?.lead_id}
              conversation={selectedConv}
              droppedFile={droppedFile}
              onDroppedFileHandled={() => setDroppedFile(null)}
            />
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8 text-center">
            {selectedConvId && directConv === null ? (
              <p className="text-sm text-muted-foreground">Esta conversa não existe mais. Escolha outra na lista.</p>
            ) : selectedConvId ? (
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            ) : (
              <>
                <p className="text-sm text-muted-foreground">Escolha uma conversa na lista ou comece uma nova.</p>
                <Button onClick={() => setNewConversation({ open: true, phone: "" })} className="gap-2 rounded-xl">
                  <MessageSquarePlus className="h-4 w-4" />
                  Nova conversa
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {/* 3. Desktop Chat Sidebar Column (Right) */}
      {selectedConv && !isCopilotActive && isCardOpen && (
        <div className="hidden lg:block h-full w-[340px] shrink-0 overflow-hidden">
          <ChatSidebar
            conversation={selectedConv}
            stages={pipelineStages}
            onClose={() => toggleCard(false)}
            onSelectConversation={handleSelectConv}
          />
        </div>
      )}

      <NewConversationDialog
        open={newConversation.open}
        onOpenChange={(open) => setNewConversation((current) => ({ ...current, open }))}
        initialPhone={newConversation.phone}
        instances={instances}
        createConversation={createConversation}
        onCreated={handleSelectConv}
      />

      {/* Mobile Details Sheet */}
      <Sheet open={mobileLeadDetailsOpen} onOpenChange={setMobileLeadDetailsOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md p-0 bg-background border-l border-border/40 z-[9999] overflow-y-auto">
          <SheetTitle className="sr-only">{isGroup ? "Dados do grupo" : "Dados do cliente"}</SheetTitle>
          {selectedConv && (
            <ChatSidebar
              conversation={selectedConv}
              stages={pipelineStages}
              onClose={() => setMobileLeadDetailsOpen(false)}
              onSelectConversation={handleSelectConv}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
