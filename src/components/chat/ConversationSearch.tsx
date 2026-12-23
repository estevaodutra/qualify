import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatDayLabel } from "@/lib/chat/chatHelpers";

interface ConversationSearchProps {
  conversationId: string;
  onSelectMessage: (messageId: string) => void;
  onClose: () => void;
}

/** Busca no histórico inteiro da conversa, não só no que já está carregado na tela. */
export default function ConversationSearch({ conversationId, onSelectMessage, onClose }: ConversationSearchProps) {
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(term.trim()), 350);
    return () => clearTimeout(timer);
  }, [term]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["chat-message-search", conversationId, query],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("chat_messages")
        .select("id, body, created_at, sender_type")
        .eq("conversation_id", conversationId)
        .ilike("body", `%${query.replace(/[\\%_]/g, "\\$&")}%`)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: query.length >= 2,
  });

  return (
    <div className="shrink-0 border-b border-border/40 bg-background" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="flex items-center gap-2 p-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            aria-label="Buscar nesta conversa"
            placeholder="Buscar nesta conversa"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="h-9 rounded-xl pl-9 text-sm"
          />
        </div>
        {isFetching && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
        <button type="button" onClick={onClose} aria-label="Fechar busca" className="rounded-lg p-2 text-muted-foreground hover:bg-muted">
          <X className="h-4 w-4" />
        </button>
      </div>
      {query.length >= 2 && !isFetching && (
        <div className="max-h-56 overflow-y-auto border-t border-border/30">
          {results.length === 0 ? (
            <p className="p-3 text-center text-xs text-muted-foreground">Nenhuma mensagem com "{query}"</p>
          ) : (
            results.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectMessage(m.id)}
                className="flex w-full items-baseline gap-3 px-4 py-2 text-left hover:bg-muted/50"
              >
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                  {m.sender_type === "operator" && <span className="text-muted-foreground">Você: </span>}
                  {m.body}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{formatDayLabel(m.created_at)}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
