import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, FileText, Lock, MapPin, Check, CheckCheck, User, Play, Pause, Clock, AlertCircle, Volume2, VolumeX, UserPlus, UserMinus, MessageCircle, Info, Copy, RotateCcw } from "lucide-react";
import { ChatMessage, ChatConversation } from "@/hooks/useChat";
import { useCompany } from "@/contexts/CompanyContext";
import { useAuth } from "@/contexts/AuthContext";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatDayLabel, isGroupConversation } from "@/lib/chat/chatHelpers";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

interface MessageThreadProps {
  conversation: ChatConversation;
  messages: ChatMessage[];
  isLoading: boolean;
  fetchNextMessages?: () => void;
  hasNextMessages?: boolean;
  isFetchingNextMessages?: boolean;
  onSelectConversation?: (id: string) => void;
  /** Reenvia uma mensagem que falhou. */
  onResend?: (message: ChatMessage) => Promise<unknown>;
  operators?: Array<{ id: string; name: string }>;
  /** Mensagem escolhida na busca: rola até ela, carregando o histórico se precisar. */
  targetMessageId?: string | null;
  onTargetReached?: () => void;
}

function formatPhoneNumber(phone: string): string {
  if (!phone) return phone;
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    const ddd = digits.slice(2, 4);
    const rest = digits.slice(4);
    if (rest.length === 9) {
      return `+55 (${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`;
    } else {
      return `+55 (${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
    }
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return phone;
}

function parseInlineFormatting(text: string): React.ReactNode[] {
  if (!text) return [];

  const pattern = /(https?:\/\/[^\s]+)|(\*[^\*\n]+\*)|(_[^_\n]+_)|(~[^~\n]+~)|(`[^`\n]+`)/g;

  const elements: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      elements.push(text.substring(lastIndex, match.index));
    }

    const matchedStr = match[0];

    if (match[1]) {
      elements.push(
        <a
          key={match.index}
          href={matchedStr}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:opacity-80 text-blue-500 dark:text-blue-400 break-all"
          onClick={(e) => e.stopPropagation()}
        >
          {matchedStr}
        </a>
      );
    } else if (match[2]) {
      const inner = matchedStr.slice(1, -1);
      elements.push(
        <strong key={match.index} className="font-bold">
          {parseInlineFormatting(inner)}
        </strong>
      );
    } else if (match[3]) {
      const inner = matchedStr.slice(1, -1);
      elements.push(
        <em key={match.index} className="italic">
          {parseInlineFormatting(inner)}
        </em>
      );
    } else if (match[4]) {
      const inner = matchedStr.slice(1, -1);
      elements.push(
        <del key={match.index} className="line-through opacity-80">
          {parseInlineFormatting(inner)}
        </del>
      );
    } else if (match[5]) {
      elements.push(
        <code key={match.index} className="bg-black/10 dark:bg-white/10 px-1 py-0.5 rounded text-xs font-mono">
          {matchedStr.slice(1, -1)}
        </code>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    elements.push(text.substring(lastIndex));
  }

  return elements;
}

function FormattedChatMessageText({ content, className }: { content: string; className?: string }) {
  if (!content) return null;

  const lines = content.split("\n");

  return (
    <div className={cn("whitespace-pre-wrap break-words leading-relaxed text-sm", className)}>
      {lines.map((line, lineIndex) => {
        const isLastLine = lineIndex === lines.length - 1;

        const isQuote = line.startsWith("> ") || (line.startsWith(">") && line.length > 1 && line[1] !== " ");
        const cleanQuoteLine = isQuote ? line.replace(/^>\s?/, "") : line;

        const isBullet = !isQuote && /^[\-\*]\s+/.test(cleanQuoteLine);
        const cleanLine = isBullet ? cleanQuoteLine.replace(/^[\-\*]\s+/, "") : cleanQuoteLine;

        const inlineContent = parseInlineFormatting(cleanLine);

        let lineNode: React.ReactNode = inlineContent;

        if (isBullet) {
          lineNode = (
            <span className="flex items-start gap-1.5 my-0.5">
              <span className="select-none font-bold opacity-75">•</span>
              <span className="flex-1">{inlineContent}</span>
            </span>
          );
        }

        if (isQuote) {
          lineNode = (
            <blockquote className="border-l-4 border-primary/70 pl-2.5 py-1 my-1 bg-black/5 dark:bg-white/10 rounded-r text-sm italic">
              {lineNode}
            </blockquote>
          );
        }

        return (
          <span key={lineIndex} className="block min-h-[1.2em]">
            {lineNode}
            {!isLastLine && !isQuote && line === "" && <br />}
          </span>
        );
      })}
    </div>
  );
}


function CustomAudioPlayer({ 
  src, 
  isOperator, 
  isInternal, 
  timeString,
  status,
  errorMessage,
}: { 
  src: string; 
  isOperator: boolean; 
  isInternal: boolean; 
  timeString: string;
  status?: string;
  errorMessage?: string | null;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(!src);

  useEffect(() => setFailed(!src), [src]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      return;
    }
    // Um áudio por vez, como no WhatsApp.
    document.querySelectorAll("audio").forEach((other) => other !== audio && other.pause());
    audio.play().catch((err) => {
      if (err?.name !== "AbortError") setFailed(true);
    });
  };

  // Áudio gravado no navegador não informa a duração; ir até o fim faz o navegador calcular.
  const handleMetadata = (audio: HTMLAudioElement) => {
    if (Number.isFinite(audio.duration)) {
      setDuration(audio.duration);
      return;
    }
    audio.addEventListener("durationchange", function onChange() {
      if (!Number.isFinite(audio.duration)) return;
      audio.removeEventListener("durationchange", onChange);
      setDuration(audio.duration);
      audio.currentTime = 0;
    });
    audio.currentTime = 1e7;
  };

  const toggleSpeed = () => {
    const nextSpeed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(nextSpeed);
    if (audioRef.current) audioRef.current.playbackRate = nextSpeed;
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      const p = (audioRef.current.currentTime / (audioRef.current.duration || 1)) * 100;
      setProgress(p || 0);
    }
  };

  const formatTime = (seconds: number) => {
    if (!seconds || !Number.isFinite(seconds)) return "0:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className={cn(
      "flex flex-col gap-1 p-2 rounded-2xl min-w-[220px] shadow-sm relative overflow-hidden",
      !isOperator && "bg-card border border-border/40 text-card-foreground rounded-tl-none",
      isOperator && !isInternal && "bg-gradient-to-r from-primary to-primary/80 text-primary-foreground rounded-tr-none",
      isOperator && isInternal && "bg-yellow-500/10 border border-yellow-500/20 text-yellow-700 dark:text-yellow-400 rounded-tr-none"
    )}>
      {isInternal && (
        <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider mb-1 opacity-85 px-1">
          <Lock className="h-3 w-3 shrink-0" />
          Nota Interna
        </div>
      )}
      
      <div className="flex items-center gap-2">
        <button onClick={togglePlay} disabled={failed} aria-label={isPlaying ? "Pausar áudio" : "Ouvir áudio"} className={cn(
          "h-10 w-10 flex items-center justify-center rounded-full shrink-0 transition-colors shadow-sm disabled:opacity-40",
          isOperator && !isInternal ? "bg-primary-foreground text-primary hover:bg-primary-foreground/90" : "bg-primary text-primary-foreground hover:bg-primary/90"
        )}>
          {isPlaying ? <Pause className="h-5 w-5" fill="currentColor" /> : <Play className="h-5 w-5 ml-1" fill="currentColor" />}
        </button>
        
        <div className="flex flex-col flex-1 mx-1 gap-1">
          <div className="flex justify-between items-center text-[11px] font-medium px-0.5">
            {failed ? (
              src
                ? <a href={src} target="_blank" rel="noopener noreferrer" className="underline">Áudio não abriu aqui. Baixar</a>
                : <span>Áudio indisponível</span>
            ) : (
              <>
                <span>{formatTime(audioRef.current?.currentTime || 0)}</span>
                <span>{duration ? formatTime(duration) : "carregando"}</span>
              </>
            )}
          </div>
          {/* Fake Progress */}
          <div className="h-1.5 bg-foreground/20 rounded-full overflow-hidden relative cursor-pointer group" onClick={(e) => {
             if(audioRef.current && audioRef.current.duration) {
                const rect = e.currentTarget.getBoundingClientRect();
                const pos = (e.clientX - rect.left) / rect.width;
                audioRef.current.currentTime = pos * audioRef.current.duration;
             }
          }}>
            <div className={cn(
              "h-full absolute top-0 left-0 transition-all duration-75",
              isOperator && !isInternal ? "bg-primary-foreground" : "bg-primary"
            )} style={{ width: `${progress}%` }} />
          </div>
        </div>

        <button onClick={toggleSpeed} className={cn(
          "text-xs font-bold px-1.5 py-1 rounded-md shrink-0 w-8 text-center transition-colors",
          isOperator && !isInternal ? "hover:bg-primary-foreground/20" : "hover:bg-foreground/10"
        )}>
          {speed}x
        </button>
      </div>
      
      {/* Time string and Status in corner */}
      <div className={cn(
        "text-[11px] flex items-center justify-end gap-1 px-1 opacity-80",
        isOperator && !isInternal ? "text-primary-foreground/90" : "text-muted-foreground"
      )}>
        {timeString}
        {isOperator && (
          <span className="ml-0.5 inline-flex items-center">
            {(status === "pending" || status === "sending") ? (
              <Clock className="h-3 w-3 opacity-80 animate-pulse" />
            ) : status === "sent" ? (
              <Check className="h-3 w-3" />
            ) : status === "delivered" ? (
              <CheckCheck className="h-3 w-3 opacity-80" />
            ) : status === "read" ? (
              <CheckCheck aria-label="Lida" className={cn("h-3.5 w-3.5", isInternal ? "text-blue-500" : "text-sky-300")} />
            ) : (status === "failed" || status === "error") ? (
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-help inline-flex items-center">
                      <AlertCircle className="h-3.5 w-3.5 text-red-500 hover:text-red-400 transition-colors animate-pulse" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="bg-destructive text-destructive-foreground text-xs max-w-xs p-2.5 rounded-xl shadow-xl border border-destructive-foreground/20 z-[9999]">
                    <p className="font-bold flex items-center gap-1 text-[11px] mb-0.5">
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      Falha no envio
                    </p>
                    <p className="text-[10px] opacity-95 break-words font-normal leading-relaxed">
                      {errorMessage || "Erro no envio pelo WhatsApp"}
                    </p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <Check className="h-3 w-3 opacity-80" />
            )}
          </span>
        )}
      </div>

      <audio
        ref={audioRef}
        src={src || undefined}
        preload="metadata"
        onTimeUpdate={handleTimeUpdate}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onLoadedMetadata={(e) => handleMetadata(e.currentTarget)}
        onError={() => setFailed(true)}
        className="hidden"
      />
    </div>
  );
}



const SENDER_COLORS = [
  "text-emerald-500 dark:text-emerald-400",
  "text-sky-500 dark:text-sky-400",
  "text-violet-500 dark:text-violet-400",
  "text-pink-500 dark:text-pink-400",
  "text-amber-500 dark:text-amber-400",
  "text-teal-500 dark:text-teal-400",
  "text-indigo-400 dark:text-indigo-300",
  "text-orange-500 dark:text-orange-400",
  "text-cyan-500 dark:text-cyan-400",
];

function getSenderColor(identifier: string) {
  let hash = 0;
  for (let i = 0; i < identifier.length; i++) {
    hash = identifier.charCodeAt(i) + ((hash << 5) - hash);
  }
  return SENDER_COLORS[Math.abs(hash) % SENDER_COLORS.length];
}

export default function MessageThread({ 
  conversation, 
  messages, 
  isLoading,
  fetchNextMessages,
  hasNextMessages,
  isFetchingNextMessages,
  onSelectConversation,
  onResend,
  operators = [],
  targetMessageId,
  onTargetReached,
}: MessageThreadProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { activeCompanyId } = useCompany();
  const queryClient = useQueryClient();
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);

  const handleStartPrivateChat = async (rawPhone: string, messageId: string) => {
    const cleanPhone = rawPhone.replace(/\D/g, "");
    if (!cleanPhone) {
      toast.error("Número de telefone inválido.");
      return;
    }
    if (!activeCompanyId) {
      toast.error("Nenhuma empresa selecionada.");
      return;
    }

    try {
      setOpeningChatId(messageId);

      // 1. Tentar localizar o Lead existente
      const suffix = cleanPhone.slice(-8);
      let { data: lead } = await supabase
        .from("leads")
        .select("id, name, phone")
        .eq("company_id", activeCompanyId)
        .or(`phone.eq.${cleanPhone},phone.ilike.%${suffix}`)
        .limit(1)
        .maybeSingle();

      // Se não existir, criar novo Lead garantindo o user_id
      if (!lead) {
        let currentUserId = user?.id;
        if (!currentUserId) {
          const { data: authData } = await supabase.auth.getUser();
          currentUserId = authData.user?.id;
        }
        if (!currentUserId && conversation.operator_id) {
          currentUserId = conversation.operator_id;
        }

        const formatted = formatPhoneNumber(cleanPhone);
        const { data: newLead, error: leadErr } = await supabase
          .from("leads")
          .insert({
            user_id: currentUserId,
            company_id: activeCompanyId,
            name: formatted,
            phone: cleanPhone,
            status: "active",
          })
          .select("id, name, phone")
          .single();

        if (leadErr) throw leadErr;
        lead = newLead;
      }

      if (!lead?.id) throw new Error("Não foi possível identificar ou criar o lead.");

      // 2. Verificar se já existe conversa individual aberta para este Lead
      let { data: existingConv } = await supabase
        .from("chat_conversations")
        .select("id")
        .eq("company_id", activeCompanyId)
        .eq("lead_id", lead.id)
        .limit(1)
        .maybeSingle();

      if (!existingConv) {
        const { data: convByPhone } = await supabase
          .from("chat_conversations")
          .select("id")
          .eq("company_id", activeCompanyId)
          .or(`contact_phone.eq.${cleanPhone},contact_phone.ilike.%${suffix}`)
          .not("contact_phone", "ilike", "%@g.us%")
          .not("contact_phone", "ilike", "%-group%")
          .limit(1)
          .maybeSingle();
        if (convByPhone) existingConv = convByPhone;
      }

      let targetConvId = existingConv?.id;

      if (!targetConvId) {
        const { data: newConv, error: convErr } = await supabase
          .from("chat_conversations")
          .insert({
            company_id: activeCompanyId,
            lead_id: lead.id,
            contact_name: lead.name || formatPhoneNumber(cleanPhone),
            contact_phone: cleanPhone,
            instance_id: conversation.instance_id || null,
            status: "open",
            unread_count: 0,
            last_message_at: new Date().toISOString(),
          })
          .select("id")
          .single();

        if (convErr) throw convErr;
        targetConvId = newConv.id;
      }

      queryClient.invalidateQueries({ queryKey: ["chat-conversations", activeCompanyId] });

      if (onSelectConversation) {
        onSelectConversation(targetConvId);
      }
      navigate(`/chat/${targetConvId}`);
      toast.success(`Conversa privada aberta com ${lead.name || formatPhoneNumber(cleanPhone)}`);
    } catch (err: any) {
      console.error("Erro ao abrir conversa privada:", err);
      toast.error(err.message || "Erro ao abrir conversa privada.");
    } finally {
      setOpeningChatId(null);
    }
  };

  const bottomRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const [hasInitialScrolled, setHasInitialScrolled] = useState(false);
  const [showNewMessageButton, setShowNewMessageButton] = useState(false);
  const lastMessageId = messages[messages.length - 1]?.id;
  const prevLastMessageIdRef = useRef(lastMessageId);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const firstMessageId = messages[0]?.id;
  const lastSender = messages[messages.length - 1]?.sender_type;

  // Histórico mais antigo entra em cima: mantém na tela o que a pessoa estava lendo.
  const viewRef = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const previous = viewRef.current;
    const prepended = previous.first && previous.first !== firstMessageId && previous.last === lastMessageId;
    if (prepended) container.scrollTop += container.scrollHeight - previous.height;
    viewRef.current = { first: firstMessageId, last: lastMessageId, height: container.scrollHeight };
  });

  useEffect(() => {
    if (!targetMessageId || isLoading) return;
    const element = containerRef.current?.querySelector(`[data-message-id="${targetMessageId}"]`);
    if (element) {
      element.scrollIntoView({ block: "center" });
      setHighlightedId(targetMessageId);
      onTargetReached?.();
    } else if (hasNextMessages) {
      if (!isFetchingNextMessages) fetchNextMessages?.();
    } else {
      onTargetReached?.();
    }
  }, [targetMessageId, isLoading, messages.length, hasNextMessages, isFetchingNextMessages]);

  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), 2500);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Mensagem copiada");
    } catch {
      toast.error("O navegador não permitiu copiar.");
    }
  };

  const handleResend = async (msg: ChatMessage) => {
    if (!onResend || resendingId) return;
    setResendingId(msg.id);
    try {
      await onResend(msg);
    } catch (err) {
      console.error("Erro ao reenviar mensagem:", err);
    } finally {
      setResendingId(null);
    }
  };

  // Auto-scroll to bottom of conversation initially or when receiving new message
  useEffect(() => {
    if (isLoading || messages.length === 0) return;
    
    if (!hasInitialScrolled) {
      bottomRef.current?.scrollIntoView();
      setHasInitialScrolled(true);
      prevLastMessageIdRef.current = lastMessageId;
    } else if (lastMessageId && prevLastMessageIdRef.current !== lastMessageId) {
      // Chegou nova mensagem no final
      prevLastMessageIdRef.current = lastMessageId;
      
      const container = containerRef.current;
      if (container) {
        const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 150;
        // Mensagem que eu mandei: sempre desce até ela.
        if (isNearBottom || lastSender === "operator") {
          bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
        } else {
          setShowNewMessageButton(true);
        }
      }
    }
  }, [lastMessageId, isLoading, hasInitialScrolled, messages.length]);

  // If conversation changes, reset scroll flags
  useEffect(() => {
    setHasInitialScrolled(false);
    setShowNewMessageButton(false);
  }, [conversation.id]);

  // Intersection Observer for top of list (load older messages)
  useEffect(() => {
    if (isFetchingNextMessages || !hasNextMessages || !fetchNextMessages) return;

    if (observerRef.current) observerRef.current.disconnect();

    observerRef.current = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        // Save scroll position relative to bottom so we can preserve it
        const container = containerRef.current;
        if (container) {
           // We might need a small timeout if React hasn't rendered it yet, 
           // but normally the react-query handles cache update seamlessly
           fetchNextMessages();
        }
      }
    }, { root: containerRef.current, threshold: 0.1 });

    if (topRef.current) {
      observerRef.current.observe(topRef.current);
    }

    return () => observerRef.current?.disconnect();
  }, [hasNextMessages, isFetchingNextMessages, fetchNextMessages]);


  // Group messages by date helper
  const groupedMessages = messages.reduce<Record<string, ChatMessage[]>>((groups, msg) => {
    const date = new Date(msg.created_at).toLocaleDateString("pt-BR", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    if (!groups[date]) groups[date] = [];
    groups[date].push(msg);
    return groups;
  }, {});

  // Format time of message
  const formatTime = (isoString: string) => {
    return new Date(isoString).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  if (isLoading && !isFetchingNextMessages && messages.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-background/30 backdrop-blur-sm">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-xs text-muted-foreground mt-2 font-medium">Carregando mensagens...</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (showNewMessageButton && el.scrollHeight - el.scrollTop - el.clientHeight < 80) setShowNewMessageButton(false);
      }}
      className="flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] p-4 space-y-6 bg-background/20 scrollbar-thin"
    >
      
      {/* Top intersection target for loading older messages */}
      <div ref={topRef} className="w-full flex justify-center py-2 h-10">
        {isFetchingNextMessages && (
          <Loader2 className="h-5 w-5 animate-spin text-primary opacity-50" />
        )}
      </div>

      {Object.entries(groupedMessages).map(([date, msgs]) => (
        <div key={date} className="space-y-4">
          {/* Date separator */}
          <div className="flex justify-center">
            <span className="text-[11px] font-medium text-muted-foreground bg-muted/60 px-2.5 py-0.5 rounded-full">
              {formatDayLabel(msgs[0].created_at)}
            </span>
          </div>

          {/* Messages */}
          {msgs.map((msg) => {
            const isOperator = msg.sender_type === "operator";
            const isSystem = msg.sender_type === "system";
            const isInternal = msg.is_internal;

            const isGroupConv = isGroupConversation(conversation);
            const isFailed = isOperator && !isInternal && (msg.status as string === "failed" || msg.status as string === "error");

            if (isSystem) {
              if (!msg.body || !msg.body.trim()) return null;

              const isJoin = msg.body.toLowerCase().includes("entrou");
              const isLeave = msg.body.toLowerCase().includes("saiu");
              const isGroupEvent = isJoin || isLeave;

              const phoneMatch = msg.body.match(/(\+?\d[\d\s\(\)\-]{8,}\d)/);
              const extractedPhone = msg.error_message || (phoneMatch ? phoneMatch[0].replace(/\D/g, "") : null);

              return (
                <div key={msg.id} data-message-id={msg.id} className="flex justify-center my-2 animate-in fade-in zoom-in-95 duration-200">
                  <div className={cn(
                    "flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium shadow-xs border max-w-[90%] transition-colors",
                    isJoin && "bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-300",
                    isLeave && "bg-rose-500/10 border-rose-500/25 text-rose-800 dark:text-rose-300",
                    !isGroupEvent && "bg-muted/60 border-border/40 text-muted-foreground"
                  )}>
                    {isJoin && <UserPlus className="h-3.5 w-3.5 text-emerald-500 shrink-0" />}
                    {isLeave && <UserMinus className="h-3.5 w-3.5 text-rose-500 shrink-0" />}
                    {!isGroupEvent && <Info className="h-3.5 w-3.5 shrink-0" />}

                    {(() => {
                      if (!isGroupConv || !extractedPhone) {
                        return <span className="leading-snug">{msg.body}</span>;
                      }

                      if (phoneMatch && phoneMatch.index !== undefined) {
                        const prefix = msg.body.substring(0, phoneMatch.index);
                        const phoneText = phoneMatch[0];
                        const suffix = msg.body.substring(phoneMatch.index + phoneText.length);

                        return (
                          <span className="leading-snug flex items-center flex-wrap gap-1">
                            {prefix && <span>{prefix}</span>}
                            <TooltipProvider delayDuration={100}>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleStartPrivateChat(extractedPhone, msg.id);
                                    }}
                                    disabled={openingChatId === msg.id}
                                    className={cn(
                                      "font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid hover:underline hover:text-primary transition-all cursor-pointer inline-flex items-center gap-1 bg-transparent border-none p-0 text-inherit",
                                      openingChatId === msg.id && "opacity-60 cursor-wait"
                                    )}
                                  >
                                    {openingChatId === msg.id && (
                                      <Loader2 className="h-3 w-3 animate-spin inline-block text-primary" />
                                    )}
                                    <span>{phoneText}</span>
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="text-[11px] font-medium flex items-center gap-1.5 py-1 px-2.5 shadow-md">
                                  <MessageCircle className="h-3 w-3 text-primary" />
                                  <span>Chamar no privado</span>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                            {suffix && <span>{suffix}</span>}
                          </span>
                        );
                      }

                      // Fallback: se regex não encontrou no body mas temos extractedPhone
                      return (
                        <TooltipProvider delayDuration={100}>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleStartPrivateChat(extractedPhone, msg.id);
                                }}
                                disabled={openingChatId === msg.id}
                                className={cn(
                                  "font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid hover:underline hover:text-primary transition-all cursor-pointer inline-flex items-center gap-1 bg-transparent border-none p-0 text-inherit",
                                  openingChatId === msg.id && "opacity-60 cursor-wait"
                                )}
                              >
                                {openingChatId === msg.id && (
                                  <Loader2 className="h-3 w-3 animate-spin inline-block text-primary" />
                                )}
                                <span>{msg.body}</span>
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="text-[11px] font-medium flex items-center gap-1.5 py-1 px-2.5 shadow-md">
                              <MessageCircle className="h-3 w-3 text-primary" />
                              <span>Chamar no privado</span>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      );
                    })()}
                  </div>
                </div>
              );
            }

            // Hide completely empty ghost messages
            if (!msg.body?.trim() && !msg.media_url && msg.message_type !== "location" && msg.message_type !== "contact") {
              return null;
            }

            const msgMeta = (msg.metadata as Record<string, any>) || {};
            const rawSender = msgMeta.sender_name || msgMeta.from_name || msgMeta.sender_phone || msgMeta.from_phone || msgMeta.participant || "";

            return (
              <div
                key={msg.id}
                data-message-id={msg.id}
                className={cn(
                  "flex flex-col max-w-[85%] md:max-w-[70%] gap-1 rounded-2xl transition-shadow",
                  isOperator ? "ml-auto items-end" : "mr-auto items-start",
                  highlightedId === msg.id && "ring-2 ring-amber-400 ring-offset-2 ring-offset-background"
                )}
              >
                <div className={cn("group/msg relative max-w-full", msg.reaction && "mb-3")}>
                  {(msg.message_type === "audio" || msg.message_type === "voice") ? (
                  <CustomAudioPlayer 
                    src={msg.media_url || ""} 
                    isOperator={isOperator} 
                    isInternal={isInternal} 
                    timeString={formatTime(msg.created_at)} 
                    status={msg.status}
                    errorMessage={msg.error_message}
                  />

                ) : (
                  <div
                    className={cn(
                      "p-3 rounded-2xl shadow-sm text-sm",
                      // Lead messages (received)
                      !isOperator && "bg-card border border-border/40 text-card-foreground rounded-tl-none",
                      // Operator public messages (sent)
                      isOperator && !isInternal && "bg-primary text-primary-foreground rounded-tr-none [&_a]:text-inherit [&_svg]:text-current",
                      // Operator internal notes
                      isOperator && isInternal && "bg-yellow-500/10 border border-yellow-500/20 text-yellow-600 dark:text-yellow-400 rounded-tr-none"
                    )}
                  >
                  {/* Internal note header */}
                  {isInternal && (
                    <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider mb-1 opacity-85">
                      <Lock className="h-3 w-3 shrink-0" />
                      Nota Interna
                    </div>
                  )}

                  {/* Group Sender Header */}
                  {isGroupConv && !isOperator && !isInternal && rawSender && (
                    <div className="flex items-center gap-1.5 mb-1 select-none">
                      <span className={cn("text-[11px] font-bold truncate", getSenderColor(rawSender))}>
                        {rawSender}
                      </span>
                    </div>
                  )}

                  {/* Render content by type with fallback for media_url presence */}
                  {(() => {
                    const isImg = msg.message_type === "image" || 
                      Boolean(msg.media_url && (msg.media_type === "image" || /\.(jpeg|jpg|gif|png|webp|svg)($|\?)/i.test(msg.media_url)));

                    const isVid = (msg.message_type === "video" || msg.message_type === "ptv" || msg.message_type === "video-note" || msg.message_type === "video_note") ||
                      Boolean(msg.media_url && !isImg && (msg.media_type === "video" || /\.(mp4|webm|mov|mkv)($|\?)/i.test(msg.media_url)));

                    const isSticker = msg.message_type === "sticker";
                    const isDoc = msg.message_type === "document" || Boolean(msg.media_url && !isImg && !isVid && msg.media_type === "document");
                    const isLoc = msg.message_type === "location";

                    const isPlaceholder = Boolean(msg.body && /^\s*\[(imagem|image|mídia|midia|foto|documento|áudio|audio|vídeo|video|mensagem|mensagem do whatsapp)\]\s*$/i.test(msg.body));

                    if (isImg) {
                      return (
                        <div className="space-y-1">
                          <Dialog>
                            <DialogTrigger asChild>
                              <div className="block overflow-hidden rounded-lg border border-border/20 max-w-[240px] cursor-pointer">
                                <img src={msg.media_url || ""} alt="Anexo" className="w-full h-auto object-cover max-h-60 hover:scale-105 transition-transform duration-300" />
                              </div>
                            </DialogTrigger>
                            <DialogContent className="max-w-4xl w-full h-auto max-h-[90vh] p-1 border-none bg-transparent shadow-none flex justify-center items-center">
                              <img src={msg.media_url || ""} alt="Anexo Ampliado" className="max-w-full max-h-[85vh] object-contain rounded-md" />
                            </DialogContent>
                          </Dialog>
                          {msg.body && !isPlaceholder && <FormattedChatMessageText content={msg.body} className="mt-1.5" />}
                        </div>
                      );
                    }

                    if (isSticker) {
                      return (
                        <div className="space-y-1">
                          <div className="block overflow-hidden rounded-lg max-w-[160px]">
                            <img src={msg.media_url || ""} alt="Figurinha" className="w-full h-auto object-contain max-h-40" />
                          </div>
                        </div>
                      );
                    }

                    if (isVid) {
                      return (
                        <div className="space-y-1">
                          {msg.media_url ? (
                            <video 
                              src={msg.media_url} 
                              controls 
                              preload="metadata" 
                              className={cn(
                                "max-w-[240px] rounded-lg border border-border/20 max-h-60 bg-black/5",
                                (msg.message_type === "video-note" || msg.message_type === "video_note" || msg.message_type === "ptv") && "rounded-full w-44 h-44 object-cover border-2 border-primary/30"
                              )} 
                            />
                          ) : (
                            <div className="max-w-[240px] h-32 bg-muted/50 rounded-lg border border-border/20 flex flex-col items-center justify-center text-muted-foreground p-4 text-center">
                              <AlertCircle className="h-6 w-6 mb-2 opacity-50" />
                              <span className="text-xs font-semibold">Mídia não carregada</span>
                              <span className="text-[10px] mt-1 opacity-60">URL não encontrada no payload</span>
                            </div>
                          )}
                          {msg.body && !isPlaceholder && <FormattedChatMessageText content={msg.body} className="mt-1.5" />}
                        </div>
                      );
                    }

                    if (isDoc) {
                      return (
                        <div className="flex items-center gap-3 bg-background/20 p-2.5 rounded-lg border border-border/10 max-w-[240px]">
                          <FileText className="h-8 w-8 text-primary shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold truncate">
                              {msg.body || "Documento"}
                            </p>
                            <a
                              href={msg.media_url || "#"}
                              target="_blank"
                              rel="noreferrer"
                              className="text-xs font-semibold text-primary underline"
                            >
                              Visualizar / Baixar
                            </a>
                          </div>
                        </div>
                      );
                    }

                    if (isLoc) {
                      return (
                        <div className="flex flex-col gap-1 max-w-[240px]">
                          <div className="flex items-center gap-1.5">
                            <MapPin className="h-4 w-4 text-red-500" />
                            <span className="font-semibold text-xs">Localização</span>
                          </div>
                          <p className="text-xs opacity-80 truncate">{msg.body || "Localização compartilhada"}</p>
                          {msg.media_url && (
                            <a
                              href={msg.media_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-xs font-semibold text-primary underline pt-0.5"
                            >
                              Ver no Google Maps
                            </a>
                          )}
                        </div>
                      );
                    }

                    return <FormattedChatMessageText content={msg.body || (msg.message_type === "contact" ? "👤 Contato compartilhado" : "📎 Arquivo")} />;
                  })()}

                  {/* Bubble Footer (Time & Status check) */}
                  <div
                    className={cn(
                      "text-[11px] flex items-center justify-end gap-1 mt-1 opacity-80",
                      isOperator && !isInternal ? "text-primary-foreground/90" : "text-muted-foreground"
                    )}
                  >
                    {formatTime(msg.created_at)}
                    {isOperator && (
                      <span className="ml-0.5 inline-flex items-center">
                        {(msg.status === "pending" || msg.status === "sending") ? <Clock className="h-3 w-3 opacity-80 animate-pulse" /> :
                         msg.status === "sent" ? <Check className="h-3 w-3" /> :
                         msg.status === "delivered" ? <CheckCheck className="h-3 w-3 opacity-80" /> :
                         msg.status === "read" ? <CheckCheck aria-label="Lida" className={cn("h-3.5 w-3.5", isInternal ? "text-blue-500" : "!text-sky-300")} /> :
                         (msg.status === "failed" || msg.status === "error") ? (
                           <TooltipProvider delayDuration={100}>
                             <Tooltip>
                               <TooltipTrigger asChild>
                                 <span className="cursor-help inline-flex items-center">
                                   <AlertCircle aria-label="Falha no envio" className="h-3.5 w-3.5 !text-red-300" />
                                 </span>
                               </TooltipTrigger>
                               <TooltipContent side="top" className="bg-destructive text-destructive-foreground text-xs max-w-xs p-2.5 rounded-xl shadow-xl border border-destructive-foreground/20 z-[9999]">
                                 <p className="font-bold flex items-center gap-1 text-[11px] mb-0.5">
                                   <AlertCircle className="h-3 w-3 shrink-0" />
                                   Falha no envio
                                 </p>
                                 <p className="text-[10px] opacity-95 break-words font-normal leading-relaxed">
                                   {msg.error_message || "Erro no envio pelo WhatsApp"}
                                 </p>
                               </TooltipContent>
                             </Tooltip>
                           </TooltipProvider>
                         ) :
                         <Check className="h-3 w-3 opacity-80" />}
                      </span>
                    )}
                  </div>

                </div>
                )}

                  {/* Reação e ações ficam fora do balão, para não serem cortadas */}
                  {msg.reaction && (
                    <div
                      className={cn(
                        "absolute -bottom-3 z-10 px-1.5 py-0.5 rounded-full text-xs shadow-md border bg-background border-border/80",
                        isOperator ? "left-2" : "right-2"
                      )}
                    >
                      <span className="leading-none">{msg.reaction}</span>
                    </div>
                  )}
                  {msg.body?.trim() && (
                    <button
                      type="button"
                      onClick={() => handleCopy(msg.body || "")}
                      aria-label="Copiar mensagem"
                      title="Copiar mensagem"
                      className={cn(
                        "absolute top-1 rounded-lg p-1.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover/msg:opacity-100 focus-visible:opacity-100",
                        isOperator ? "right-full mr-1" : "left-full ml-1"
                      )}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {isFailed && (
                  <div className="flex items-center gap-2 text-xs text-destructive">
                    <span>Não enviada</span>
                    {onResend && (
                      <button
                        type="button"
                        disabled={resendingId === msg.id}
                        onClick={() => handleResend(msg)}
                        className="flex items-center gap-1 font-semibold underline underline-offset-2 disabled:opacity-50"
                      >
                        <RotateCcw className={cn("h-3 w-3", resendingId === msg.id && "animate-spin")} />
                        Enviar de novo
                      </button>
                    )}
                  </div>
                )}

                {/* Operator signature (for notes or multiple operator identification) */}
                {isOperator && isInternal && (
                  <span className="text-[11px] text-muted-foreground flex items-center gap-1 pr-1">
                    <User className="h-3 w-3" /> Nota de {operators.find((o) => o.id === msg.sender_id)?.name || "atendente"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <div ref={bottomRef} />
      
      {showNewMessageButton && (
        <div className="sticky bottom-4 left-0 right-0 flex justify-center z-10">
          <button 
            onClick={() => {
              setShowNewMessageButton(false);
              bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="bg-primary text-primary-foreground shadow-lg px-4 py-2 rounded-full text-sm font-semibold flex items-center gap-2 hover:bg-primary/90 transition-colors"
          >
            Novas mensagens <span className="text-lg leading-none">↓</span>
          </button>
        </div>
      )}
    </div>
  );
}
