import { useQuery } from "@tanstack/react-query";
import { Code, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";

const labels = {
  received: "Recebido",
  ignored: "Ignorado",
  matched: "Workflow encontrado",
  duplicate: "Duplicado",
  sent: "DM enviada",
  error: "Erro",
} as const;

interface CommentLog {
  account_id: string;
  comment_id: string;
  media_id: string;
  received_at: string;
  status: keyof typeof labels;
  detail: string | null;
  payload: Record<string, unknown> | null;
}

const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium",
});

export function InstagramCommentLogs() {
  const { activeCompanyId } = useCompany();
  const logs = useQuery({
    queryKey: ["instagram-comment-logs", activeCompanyId],
    enabled: Boolean(activeCompanyId),
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("instagram_comment_logs")
        .select("account_id, comment_id, media_id, received_at, status, detail, payload")
        .eq("company_id", activeCompanyId).order("received_at", { ascending: false }).limit(100);
      if (error) throw error;
      return (data ?? []) as CommentLog[];
    },
  });
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Eventos de comentários</h2>
          <p className="text-sm text-muted-foreground">Últimos 100 eventos recebidos para as contas deste workspace.</p>
        </div>
        <Button variant="outline" disabled={!activeCompanyId || logs.isFetching} onClick={() => void logs.refetch()}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Atualizar
        </Button>
      </div>
      {!activeCompanyId && <p>Selecione um workspace.</p>}
      {logs.isLoading && <p role="status">Carregando eventos…</p>}
      {logs.isError && <p role="alert">Não foi possível carregar o histórico de comentários.</p>}
      {logs.data?.length === 0 && <p>Nenhum comentário recebido para este workspace desde a ativação do histórico.</p>}
      {!!logs.data?.length && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50">
              <tr>
                {["Recebido em", "Conta", "Publicação", "Comentário", "Status", "Detalhe", "Payload"].map((title) => (
                  <th className="p-3" scope="col" key={title}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {logs.data.map((event) => (
                <tr className="border-t" key={`${event.account_id}:${event.comment_id}`}>
                  <td className="whitespace-nowrap p-3">{dateFormat.format(new Date(event.received_at))}</td>
                  <td className="p-3 font-mono text-xs">{event.account_id}</td>
                  <td className="p-3 font-mono text-xs">{event.media_id}</td>
                  <td className="p-3 font-mono text-xs">{event.comment_id}</td>
                  <td className="p-3">
                    <Badge variant={event.status === "error" ? "destructive" : "secondary"}>{labels[event.status]}</Badge>
                  </td>
                  <td className="p-3 text-muted-foreground">{event.detail || "—"}</td>
                  <td className="p-3">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button type="button" size="icon" variant="ghost" title="Ver payload"
                          aria-label={`Ver payload do comentário ${event.comment_id}`}>
                          <Code className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" aria-label="Payload do comentário"
                        className="w-[min(26rem,calc(100vw-2rem))] space-y-2">
                        <p className="text-sm font-semibold">Payload do comentário</p>
                        {!event.payload && (
                          <p className="text-xs text-muted-foreground">
                            Neste evento antigo, só os identificadores foram registrados.
                          </p>
                        )}
                        <pre tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                          {JSON.stringify(event.payload ?? {
                            account_id: event.account_id,
                            media_id: event.media_id,
                            comment_id: event.comment_id,
                          }, null, 2)}
                        </pre>
                      </PopoverContent>
                    </Popover>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
