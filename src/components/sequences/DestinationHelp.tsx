import { hasVariable, nodeCustomDestination, parseMessageDestination } from "../../../supabase/functions/_shared/workflow-rules.ts";

const Example = ({ children }: { children: string }) => (
  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-700">{children}</code>
);

/** Formatos aceitos no Destino da Mensagem e, para valor fixo, o que o envio vai entender dele. */
export function DestinationHelp({ value }: { value: string }) {
  const destination = nodeCustomDestination({ customDestination: value });
  const fixed = destination && !hasVariable(destination) ? parseMessageDestination(destination) : null;

  return (
    <div className="space-y-1.5 text-[11px] leading-snug text-muted-foreground">
      {fixed && (
        <p role="status" className={fixed.ok === false ? "font-medium text-destructive" : "font-medium text-emerald-700"}>
          {fixed.ok === false
            ? `Não dá para enviar: ${fixed.reason}.`
            : `Vai para o ${fixed.isGroup ? "grupo" : "contato"} ${fixed.jid.split("@")[0]}.`}
        </p>
      )}
      <p>O valor, digitado ou vindo da variável, precisa ser:</p>
      <ul className="list-disc space-y-1 pl-4">
        <li>Grupo: só o número do ID, como <Example>120363012345678901</Example>. O <Example>@g.us</Example> no final é opcional.</li>
        <li>Contato: telefone com DDI e DDD, como <Example>5511999998888</Example>.</li>
      </ul>
      <p>Não use nome nem link do grupo. Se a variável chegar vazia, o bloco dá erro e nada é enviado.</p>
    </div>
  );
}
