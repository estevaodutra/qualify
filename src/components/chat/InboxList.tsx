import { Fragment, useState, useMemo, useEffect, useRef } from "react";
import {
  Search,
  Filter,
  MessageSquare,
  Clock,
  Loader2,
  Settings,
  CheckCircle2,
  CheckSquare,
  Zap,
  Pin,
  PinOff,
  Archive,
  Sparkles,
  ChevronDown,
  Star,
  MoreVertical,
  MessageSquarePlus,
  Trash2,
  UserRound,
} from "lucide-react";
import QuickRepliesManagerModal from "@/components/chat/quick-replies/QuickRepliesManagerModal";
import { Input } from "@/components/ui/input";

import { Checkbox } from "@/components/ui/checkbox";
import { ChatConversation, ChatFilters } from "@/hooks/useChat";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  applyPill,
  formatContactName,
  formatListTime,
  formatPhone,
  formatPreview,
  formatWait,
  getActivePill,
  InboxPill,
  isGroupConversation,
  normalizePhoneInput,
} from "@/lib/chat/chatHelpers";
import {
  clearCopilotSession,
  COPILOT_CONVERSATION_ID,
  setCopilotPinned,
  useCopilotSession,
} from "@/lib/chat/copilotSession";

import { AdvancedChatFilters, getActiveCategoryCount } from "@/types/chatFilterTypes";
import ChatFilterDrawer from "./filters/ChatFilterDrawer";
import ActiveFilterChips from "./filters/ActiveFilterChips";
import ConversationActionsMenu from "./actions/ConversationActionsMenu";
import BatchWorkflowDispatchDialog from "./batch/BatchWorkflowDispatchDialog";
import { Button } from "@/components/ui/button";
import { useCompany } from "@/contexts/CompanyContext";
import { useGroupFolders } from "@/hooks/useGroupFolders";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// Aparece ao passar o mouse; em tela de toque fica sempre visível, senão não há como abrir.
const ROW_MENU_CLASS =
  "h-6 w-6 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted transition-opacity md:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";
const MENU_ITEM_CLASS = "text-xs font-medium py-2 rounded-lg cursor-pointer flex items-center gap-2";

const pillClass = (active: boolean) =>
  cn(
    "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors",
    active ? "bg-primary text-primary-foreground" : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
  );

const EMPTY_TEXT: Record<InboxPill | "search" | "archived", string> = {
  all: "Nenhuma conversa por aqui.",
  unread: "Tudo lido por aqui.",
  waiting: "Nenhum cliente esperando resposta.",
  favorites: "Nenhuma favorita. Marque pelo menu de três pontos da conversa.",
  groups: "Nenhum grupo encontrado.",
  resolved: "Nenhuma conversa resolvida.",
  archived: "Nenhuma conversa arquivada.",
  search: "Nada encontrado para essa busca.",
};

interface InboxListProps {
  conversations: ChatConversation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  operators: { id: string; name: string }[];
  instances?: Array<{ id: string; name: string; phoneNumber?: string; status: string }>;
  filters: AdvancedChatFilters | ChatFilters;
  setFilters: (filters: AdvancedChatFilters | ChatFilters) => void;
  fetchNextPage: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  archivedCount?: number;
  /** Total de não lidas da empresa inteira, não só das carregadas. */
  unreadTotal?: number;
  /** Buscando uma lista nova; a anterior continua na tela. */
  isRefreshing?: boolean;
  onNewConversation: (phone?: string) => void;
}

// Generate pastel monogram initials and color
function getAvatarInfo(name: string, isGroup: boolean) {
  const clean = name.replace(/[^\w\sÀ-ú]/gi, "").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  let initials = "";
  if (parts.length >= 2) {
    initials = (parts[0][0] + parts[1][0]).toUpperCase();
  } else if (parts.length === 1 && parts[0].length >= 2) {
    initials = parts[0].substring(0, 2).toUpperCase();
  } else if (parts.length === 1) {
    initials = parts[0].substring(0, 1).toUpperCase();
  } else {
    initials = isGroup ? "GP" : "CT";
  }

  // Consistent pleasant pastel hues
  const colors = [
    "bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300",
    "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
    "bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300",
    "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/60 dark:text-fuchsia-300",
    "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  ];

  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const colorClass = colors[Math.abs(hash) % colors.length];

  return { initials, colorClass };
}

export default function InboxList({
  conversations,
  selectedId,
  onSelect,
  operators,
  instances = [],
  filters,
  setFilters,
  fetchNextPage,
  hasNextPage,
  isFetchingNextPage,
  archivedCount = 0,
  unreadTotal = 0,
  isRefreshing = false,
  onNewConversation,
}: InboxListProps) {
  const { user } = useAuth();
  const { activeCompanyId } = useCompany();
  const copilot = useCopilotSession(activeCompanyId, user?.id);

  // Search & Filter State
  const [localSearch, setLocalSearch] = useState((filters as AdvancedChatFilters).search || "");

  const [isManagerOpen, setIsManagerOpen] = useState(false);
  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState(false);
  const { folders: groupFolders = [] } = useGroupFolders();

  // O botão marcado vem dos filtros: antes tinha estado próprio e ficava diferente do painel de filtros.
  const activePill = getActivePill(filters as AdvancedChatFilters);

  // Bulk Selection State
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedConvIds, setSelectedConvIds] = useState<Set<string>>(new Set());
  const [isBatchDialogOpen, setIsBatchDialogOpen] = useState(false);

  const activeCategoryCount = getActiveCategoryCount(filters as AdvancedChatFilters);

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      if (filters.search !== localSearch) {
        setFilters({ ...filters, search: localSearch });
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [localSearch, filters, setFilters]);

  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isFetchingNextPage || !hasNextPage) return;

    if (observerRef.current) observerRef.current.disconnect();

    observerRef.current = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        fetchNextPage();
      }
    });

    if (loadMoreRef.current) {
      observerRef.current.observe(loadMoreRef.current);
    }

    return () => observerRef.current?.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);


  // Group conversations by lead_id so each lead appears ONLY ONCE in the Inbox list.
  const sortedConversations = useMemo(() => {
    const map = new Map<string, {
      primary: ChatConversation;
      all: ChatConversation[];
      totalUnread: number;
    }>();

    conversations.forEach((conv) => {
      const p = conv.lead?.phone || conv.contact_phone || "";
      const c = (conv.lead?.custom_fields as Record<string, any>) || {};
      const isGrp = p.length > 15 || p.includes("@g.us") || p.includes("-group") || c.is_group === true;

      const key = isGrp
        ? (p.includes("@g.us") || p.includes("-group") || p.startsWith("1203") ? p.toLowerCase() : conv.id)
        : (conv.lead_id || conv.lead?.phone || conv.id);

      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          primary: conv,
          all: [conv],
          totalUnread: conv.unread_count || 0,
        });
      } else {
        existing.all.push(conv);
        existing.totalUnread += (conv.unread_count || 0);

        // Keep the conversation with the latest last_message_at as primary
        if (new Date(conv.last_message_at).getTime() > new Date(existing.primary.last_message_at).getTime()) {
          existing.primary = conv;
        }
      }
    });

    const list = Array.from(map.values()).map((item) => {
      const instanceCount = new Set(item.all.map((c) => c.instance_id).filter(Boolean)).size;
      return {
        ...item.primary,
        unread_count: item.totalUnread,
        allLeadConversations: item.all,
        instanceCount,
      };
    });

    const time = (value?: string | null) => (value ? new Date(value).getTime() : 0);
    const name = (c: ChatConversation) => c.lead?.name || c.contact_name || c.contact_phone || "";
    const { waitingOnly, sortBy } = filters as AdvancedChatFilters;

    return list.sort((a, b) => {
      if (waitingOnly) return time(a.waiting_since) - time(b.waiting_since);
      switch (sortBy) {
        case "last_message_asc": return time(a.last_message_at) - time(b.last_message_at);
        case "created_desc": return time(b.created_at) - time(a.created_at);
        case "created_asc": return time(a.created_at) - time(b.created_at);
        case "name_asc": return name(a).localeCompare(name(b), "pt-BR");
        case "name_desc": return name(b).localeCompare(name(a), "pt-BR");
        default: return time(b.last_message_at) - time(a.last_message_at);
      }
    });
  }, [conversations, filters]);

  // Bulk Selection Helpers & Memos
  const toggleSelectConversation = (id: string) => {
    setSelectedConvIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (selectedConvIds.size === sortedConversations.length) {
      setSelectedConvIds(new Set());
    } else {
      setSelectedConvIds(new Set(sortedConversations.map((c) => c.id)));
    }
  };

  const handleCancelSelection = () => {
    setIsSelectionMode(false);
    setSelectedConvIds(new Set());
  };

  const selectedConversations = useMemo(() => {
    return sortedConversations.filter((c) => selectedConvIds.has(c.id));
  }, [sortedConversations, selectedConvIds]);

  const handlePillSelect = (pill: InboxPill) => {
    setFilters({ ...applyPill(filters as AdvancedChatFilters, pill), search: localSearch });
  };

  // Separate pinned conversations vs normal conversations
  const { pinnedConversations, normalConversations } = useMemo(() => {
    const pinned: typeof sortedConversations = [];
    const normal: typeof sortedConversations = [];

    sortedConversations.forEach((c) => {
      if (c.is_pinned) pinned.push(c);
      else normal.push(c);
    });

    return { pinnedConversations: pinned, normalConversations: normal };
  }, [sortedConversations]);

  const isArchivedActive = (filters as AdvancedChatFilters).archiveMode === "archived_only";

  // Copiloto: conversa comum. Entra na lista quando tem conversa nas últimas 24h ou quando foi fixado.
  const isDefaultView = activePill === "all" && activeCategoryCount === 0 && !localSearch.trim() && !isSelectionMode;
  const copilotLast = copilot.session?.messages[copilot.session.messages.length - 1];
  const showCopilot = isDefaultView && (copilot.pinned || !!copilotLast);
  const copilotIndex = normalConversations.findIndex(
    (c) => new Date(c.last_message_at).getTime() < (copilot.session?.updatedAt || 0),
  );

  const renderCopilotItem = () => {
    if (!activeCompanyId || !user) return null;
    return (
      <div
        key={COPILOT_CONVERSATION_ID}
        onClick={() => onSelect(COPILOT_CONVERSATION_ID)}
        className={cn(
          "px-3.5 py-2.5 flex items-center gap-3 cursor-pointer select-none group border-b border-border/30 border-l-[3px]",
          selectedId === COPILOT_CONVERSATION_ID ? "bg-primary/10 border-l-primary" : "border-l-transparent hover:bg-muted/40"
        )}
      >
        <div className="h-10 w-10 shrink-0 rounded-full bg-purple-600 text-white flex items-center justify-center">
          <Sparkles className="h-[18px] w-[18px]" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-foreground">Copiloto IA</span>
            <div className="flex shrink-0 items-center gap-1">
              {copilot.session && (
                <span className="text-[11px] text-muted-foreground">
                  {formatListTime(new Date(copilot.session.updatedAt).toISOString())}
                </span>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                  <Button variant="ghost" size="icon" aria-label="Opções do Copiloto" className={ROW_MENU_CLASS}>
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48 rounded-xl p-1 z-[10000]" onClick={(e) => e.stopPropagation()}>
                  <DropdownMenuItem className={MENU_ITEM_CLASS} onClick={() => setCopilotPinned(activeCompanyId, user.id, !copilot.pinned)}>
                    {copilot.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                    {copilot.pinned ? "Desafixar" : "Fixar"}
                  </DropdownMenuItem>
                  {copilot.session && (
                    <DropdownMenuItem className={MENU_ITEM_CLASS} onClick={() => clearCopilotSession(activeCompanyId, user.id)}>
                      <Trash2 className="h-4 w-4" />
                      Limpar conversa
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-xs text-muted-foreground">
              {copilotLast ? String(copilotLast.text || "").replace(/[*_#`>]/g, "") : "Pergunte algo ao assistente"}
            </p>
            {copilot.pinned && <Pin className="h-3 w-3 shrink-0 text-muted-foreground" />}
          </div>
        </div>
      </div>
    );
  };

  // Render a single conversation row card
  const renderConversationItem = (conv: typeof sortedConversations[0]) => {
    const isSelected = !isSelectionMode && (conv.id === selectedId || (conv.allLeadConversations && conv.allLeadConversations.some((c: any) => c.id === selectedId)));
    const isChecked = selectedConvIds.has(conv.id);
    const phone = conv.lead?.phone || conv.contact_phone || "";
    const customF = (conv.lead?.custom_fields as Record<string, any>) || {};
    const isGrp = isGroupConversation(conv);
    const waitTime = isGrp ? null : formatWait(conv.waiting_since);
    const isConnected = conv.instance?.status === "connected";
    const operatorName = conv.operator_id ? operators.find((o) => o.id === conv.operator_id)?.name : null;

    const displayName = formatContactName(
      conv.lead?.name?.trim() ||
      (conv.contact_name && conv.contact_name !== "Grupo" ? conv.contact_name.trim() : null) ||
      (isGrp ? "Grupo WhatsApp" : phone || "Contato sem nome")
    );

    const avatarUrl =
      (conv as any).group_photo_url ||
      customF.profile_picture_url ||
      customF.pictureUrl ||
      customF.group_photo_url ||
      null;

    const { initials, colorClass } = getAvatarInfo(displayName, isGrp);

    return (
      <div
        key={conv.id}
        onClick={() => {
          if (isSelectionMode) {
            toggleSelectConversation(conv.id);
          } else {
            onSelect(conv.id);
          }
        }}
        className={cn(
          "px-3.5 py-2.5 flex items-center gap-3 cursor-pointer select-none group border-b border-border/30 border-l-[3px]",
          isSelected || (isSelectionMode && isChecked)
            ? "bg-primary/10 border-l-primary"
            : "border-l-transparent hover:bg-muted/40"
        )}
      >
        {/* Selection Checkbox */}
        {isSelectionMode && (
          <div
            className="shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              toggleSelectConversation(conv.id);
            }}
          >
            <Checkbox
              checked={isChecked}
              onCheckedChange={() => toggleSelectConversation(conv.id)}
              className="data-[state=checked]:bg-primary h-4 w-4 rounded-sm border-border/80"
            />
          </div>
        )}

        {/* Avatar */}
        <div className="shrink-0 relative">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={displayName}
              className="h-10 w-10 rounded-full object-cover border border-border/40"
            />
          ) : (
            <div
              className={cn(
                "h-10 w-10 rounded-full flex items-center justify-center font-bold text-[13px]",
                colorClass
              )}
            >
              {/^\+?\d/.test(displayName) ? <UserRound className="h-[18px] w-[18px]" /> : initials}
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-0.5">
          {/* Nome e horário da última mensagem */}
          <div className="flex items-center justify-between gap-2">
            <span className={cn("truncate text-[13px] text-foreground", conv.unread_count > 0 ? "font-bold" : "font-semibold")}>
              {displayName}
            </span>
            <div className="shrink-0 flex items-center gap-1">
              <span className={cn("text-[11px]", conv.unread_count > 0 ? "font-semibold text-primary" : "text-muted-foreground")}>
                {formatListTime(conv.last_message_at)}
              </span>
              {!isSelectionMode && (
                <div onClick={(e) => e.stopPropagation()}>
                  <ConversationActionsMenu conversation={conv} className={ROW_MENU_CLASS} />
                </div>
              )}
            </div>
          </div>

          {/* Última mensagem e não lidas */}
          <div className="flex items-center justify-between gap-2">
            <p className={cn("truncate text-xs", conv.unread_count > 0 ? "text-foreground" : "text-muted-foreground")}>
              {formatPreview(conv.last_message_preview)}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              {conv.is_favorite && <Star aria-label="Favorita" className="h-3 w-3 fill-amber-400 text-amber-400" />}
              {conv.is_pinned && <Pin aria-label="Fixada" className="h-3 w-3 text-muted-foreground" />}
              {conv.unread_count > 0 && (
                <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground">
                  {conv.unread_count > 99 ? "99+" : conv.unread_count}
                </span>
              )}
            </div>
          </div>

          {/* Conexão, atendente e o que pede atenção */}
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {conv.instance?.name && (
              <span
                className="flex min-w-0 items-center gap-1"
                title={isConnected ? `${conv.instance.name}: conectada` : `${conv.instance.name}: desconectada`}
              >
                <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", isConnected ? "bg-emerald-500" : "bg-rose-500")} />
                <span className="truncate">{conv.instance.name}</span>
              </span>
            )}
            {operatorName && (
              <span className="flex min-w-0 items-center gap-0.5" title={`Atendente: ${operatorName}`}>
                <UserRound className="h-3 w-3 shrink-0" />
                <span className="truncate">{operatorName.split(/[\s@]/)[0]}</span>
              </span>
            )}
            <span className="flex-1" />
            {conv.status === "resolved" && (
              <span className="flex shrink-0 items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3 w-3" /> Resolvida
              </span>
            )}
            {waitTime && conv.status !== "resolved" && (
              <span
                className="flex shrink-0 items-center gap-0.5 font-medium text-rose-600 dark:text-rose-400"
                title="Tempo que o cliente espera resposta"
              >
                <Clock className="h-3 w-3" /> {waitTime}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  };

  const searchedPhone = normalizePhoneInput(localSearch);

  return (
    <div className="w-full h-full flex flex-col overflow-hidden bg-card/20 border-r border-border/40 select-none">
      {/* 1. Header Toolbar */}
      <div className="p-4 pb-3 border-b border-border/30 space-y-3 shrink-0 bg-background/50 backdrop-blur-xs">
        {/* Title Row: Caixa de Entrada + Top Actions */}
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight text-foreground">Conversas</h2>

          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onNewConversation()}
              className="h-8 w-8 rounded-lg text-primary hover:bg-primary/10"
              aria-label="Nova conversa"
              title="Nova conversa"
            >
              <MessageSquarePlus className="h-4 w-4" />
            </Button>

            {/* Filter Drawer Toggle */}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsFilterDrawerOpen(true)}
              className={cn(
                "h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer",
                activeCategoryCount > 0 && "text-primary bg-primary/10"
              )}
              title="Filtros avançados"
            >
              <Filter className="h-4 w-4" />
            </Button>


            {/* Options Menu (Settings / Quick Replies) */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Mais opções"
                  className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60 rounded-xl p-1 z-[10000]">
                <DropdownMenuItem
                  onClick={() => (isSelectionMode ? handleCancelSelection() : setIsSelectionMode(true))}
                  className={MENU_ITEM_CLASS}
                >
                  <CheckSquare className="h-4 w-4 text-muted-foreground" />
                  <span>{isSelectionMode ? "Cancelar seleção" : "Selecionar e disparar fluxo"}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setIsManagerOpen(true)} className={MENU_ITEM_CLASS}>
                  <Settings className="h-4 w-4 text-muted-foreground" />
                  <span>Gerenciar respostas rápidas</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Search Bar */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/70" />
          <Input
            placeholder="Buscar nome, telefone, mensagem"
            aria-label="Buscar conversas"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            className="pl-10 pr-9 h-9 text-[13px] rounded-xl border-border/50 bg-muted/40 focus:bg-background"
          />
          {isRefreshing && (
            <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-primary" />
          )}
        </div>

        {/* Quick Filter Pills Row: Tudo | Não lidas | Favoritas | Grupos */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => handlePillSelect("all")} className={pillClass(activePill === "all")}>
            Tudo
          </button>
          <button type="button" onClick={() => handlePillSelect("unread")} className={pillClass(activePill === "unread")}>
            Não lidas
            {unreadTotal > 0 && <span className="font-bold">{unreadTotal > 999 ? "999+" : unreadTotal}</span>}
          </button>
          <button
            type="button"
            onClick={() => handlePillSelect("waiting")}
            title="Clientes esperando resposta, quem espera há mais tempo primeiro"
            className={pillClass(activePill === "waiting")}
          >
            Aguardando
          </button>
          <button type="button" onClick={() => handlePillSelect("favorites")} className={pillClass(activePill === "favorites")}>
            Favoritas
          </button>

          {/* Grupos */}
          <DropdownMenu>
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => handlePillSelect("groups")}
                className={cn(pillClass(activePill === "groups"), groupFolders.length > 0 && "rounded-r-none pr-1.5")}
              >
                Grupos
              </button>

              {groupFolders.length > 0 && (
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={cn(pillClass(activePill === "groups"), "rounded-l-none px-1.5 py-1.5")}
                    aria-label="Filtrar por pasta de grupos"
                    title="Filtrar por pasta de grupos"
                  >
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenuTrigger>
              )}
            </div>

            {groupFolders.length > 0 && (
              <DropdownMenuContent align="end" className="w-48 rounded-xl p-1 z-[10000]">
                <DropdownMenuItem
                  onClick={() => setFilters({ ...applyPill(filters as AdvancedChatFilters, "groups"), groupFolderId: null })}
                  className="text-xs font-semibold py-1.5 rounded-lg cursor-pointer"
                >
                  Todas as pastas
                </DropdownMenuItem>
                {groupFolders.map((f) => (
                  <DropdownMenuItem
                    key={f.id}
                    onClick={() => setFilters({ ...applyPill(filters as AdvancedChatFilters, "groups"), groupFolderId: f.id })}
                    className="text-xs font-semibold py-1.5 rounded-lg cursor-pointer flex items-center gap-2"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: f.color || "#a855f7" }}
                    />
                    <span className="truncate">{f.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            )}
          </DropdownMenu>
        </div>

        {/* O que já saiu da caixa de entrada */}
        <div className="flex items-center gap-4 text-xs">
          <button
            type="button"
            aria-pressed={activePill === "resolved"}
            onClick={() => handlePillSelect(activePill === "resolved" ? "all" : "resolved")}
            className={cn("flex items-center gap-1.5 py-0.5", activePill === "resolved" ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground")}
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Resolvidas
          </button>
          <button
            type="button"
            aria-pressed={isArchivedActive}
            onClick={() => setFilters({
              ...applyPill(filters as AdvancedChatFilters, "all"),
              archiveMode: isArchivedActive ? "active_only" : "archived_only",
            })}
            className={cn("flex items-center gap-1.5 py-0.5", isArchivedActive ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground")}
          >
            <Archive className="h-3.5 w-3.5" /> Arquivadas ({archivedCount})
          </button>
        </div>

        {/* Bulk Selection Bar */}
        {isSelectionMode && (
          <div className="p-2.5 bg-primary/10 rounded-xl border border-primary/20 flex items-center justify-between gap-2 shrink-0 animate-in fade-in duration-200">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-bold text-primary whitespace-nowrap">
                {selectedConvIds.size} selecionada{selectedConvIds.size !== 1 ? "s" : ""}
              </span>
              <span className="text-muted-foreground/40">•</span>
              <button
                type="button"
                onClick={handleToggleSelectAll}
                className="text-[11px] text-muted-foreground hover:text-primary underline cursor-pointer truncate"
              >
                {selectedConvIds.size === sortedConversations.length ? "Desmarcar todas" : "Selecionar todas"}
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                size="sm"
                variant="ghost"
                onClick={handleCancelSelection}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                disabled={selectedConvIds.size === 0}
                onClick={() => setIsBatchDialogOpen(true)}
                className="h-7 px-3 text-xs font-bold gap-1.5 shadow-xs cursor-pointer"
              >
                <Zap className="h-3.5 w-3.5 fill-current" />
                <span>Disparar Fluxo</span>
              </Button>
            </div>
          </div>
        )}

        {/* Active Filter Chips */}
        <ActiveFilterChips
          filters={filters as AdvancedChatFilters}
          onUpdateFilters={(next) => setFilters(next)}
          operators={operators}
          instances={instances}
          groupFolders={groupFolders}
        />
      </div>

      {/* Filter Drawer */}
      <ChatFilterDrawer
        open={isFilterDrawerOpen}
        onOpenChange={setIsFilterDrawerOpen}
        appliedFilters={filters as AdvancedChatFilters}
        onApplyFilters={(next) => setFilters(next)}
        operators={operators}
        instances={instances}
      />

      {/* 2. Conversations List Scroll Area */}
      <div className="flex-1 overflow-y-auto divide-y divide-border/20">
        {(pinnedConversations.length > 0 || (showCopilot && copilot.pinned)) && (
          <div>
            <div className="px-4 pt-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">Fixadas</div>
            {showCopilot && copilot.pinned && renderCopilotItem()}
            {pinnedConversations.map(renderConversationItem)}
            {normalConversations.length > 0 && (
              <div className="px-4 pt-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">Recentes</div>
            )}
          </div>
        )}

        <div>
          {normalConversations.map((conv, index) => (
            <Fragment key={conv.id}>
              {showCopilot && !copilot.pinned && index === copilotIndex && renderCopilotItem()}
              {renderConversationItem(conv)}
            </Fragment>
          ))}
          {showCopilot && !copilot.pinned && copilotIndex === -1 && renderCopilotItem()}

          {normalConversations.length === 0 && pinnedConversations.length === 0 && !showCopilot && !isRefreshing && (
            <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
              <p className="text-[13px] text-muted-foreground">{EMPTY_TEXT[isArchivedActive ? "archived" : localSearch.trim() ? "search" : activePill]}</p>
              {localSearch.trim() && searchedPhone && (
                <Button size="sm" className="gap-2" onClick={() => onNewConversation(localSearch)}>
                  <MessageSquarePlus className="h-4 w-4" />
                  Conversar com {formatPhone(searchedPhone)}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Loading Indicator */}
        <div ref={loadMoreRef} className="p-4 flex justify-center">
          {isFetchingNextPage ? (
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          ) : hasNextPage ? (
            <div className="h-5" />
          ) : sortedConversations.length >= 30 ? (
            <span className="text-xs text-muted-foreground/50">Você chegou ao fim</span>
          ) : null}
        </div>
      </div>

      {/* Batch Workflow Dispatch Dialog */}
      <BatchWorkflowDispatchDialog
        open={isBatchDialogOpen}
        onOpenChange={setIsBatchDialogOpen}
        conversations={selectedConversations}
        instances={instances}
        onComplete={() => {
          handleCancelSelection();
        }}
      />

      <QuickRepliesManagerModal
        open={isManagerOpen}
        onOpenChange={setIsManagerOpen}
      />
    </div>
  );
}
