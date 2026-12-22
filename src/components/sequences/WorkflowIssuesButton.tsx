import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { WorkflowIssue } from "@/lib/workflows/validateWorkflow";

interface WorkflowIssuesButtonProps {
  issues: WorkflowIssue[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenNode: (nodeId: string) => void;
}

/** Botão do topo: quantos problemas o fluxo tem, e a lista que leva ao bloco de cada um. */
export function WorkflowIssuesButton({ issues, open, onOpenChange, onOpenNode }: WorkflowIssuesButtonProps) {
  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  const Icon = errors.length > 0 ? XCircle : warnings.length > 0 ? AlertTriangle : CheckCircle2;
  const label = errors.length > 0
    ? `${errors.length} ${errors.length === 1 ? "erro" : "erros"}`
    : warnings.length > 0
      ? `${warnings.length} ${warnings.length === 1 ? "aviso" : "avisos"}`
      : "Sem erros";

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          title="Problemas encontrados no fluxo"
          className={cn(
            "rounded-xl gap-2 h-9 px-3 font-semibold",
            errors.length > 0
              ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 hover:text-rose-700"
              : warnings.length > 0
                ? "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 hover:text-amber-700"
                : "border-slate-200 text-emerald-600 hover:bg-slate-50 hover:text-emerald-600"
          )}
        >
          <Icon className="h-4 w-4" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[380px] p-0 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <p className="text-sm font-semibold text-slate-800">Problemas do fluxo</p>
          <p className="text-xs text-slate-500 mt-0.5">
            {errors.length > 0
              ? "Os erros impedem ativar. Clique para abrir o bloco."
              : warnings.length > 0
                ? "Dá para ativar, mas confira os avisos."
                : "Nenhum problema de configuração encontrado."}
          </p>
        </div>
        {issues.length > 0 && (
          <ul className="max-h-[360px] overflow-y-auto divide-y divide-slate-100">
            {[...errors, ...warnings].map((issue, index) => (
              <li key={`${issue.nodeId || "fluxo"}-${index}`}>
                <button
                  type="button"
                  disabled={!issue.nodeId}
                  onClick={() => issue.nodeId && onOpenNode(issue.nodeId)}
                  className="w-full flex items-start gap-2.5 px-4 py-2.5 text-left enabled:hover:bg-slate-50"
                >
                  {issue.severity === "error"
                    ? <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-500" aria-label="Erro" />
                    : <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-500" aria-label="Aviso" />}
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-700">{issue.label}</span>
                    <span className="block text-xs text-slate-500">{issue.message}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
