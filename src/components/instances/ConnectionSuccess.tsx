import { CheckCircle2 } from "lucide-react";

export function ConnectionSuccess({ name }: { name?: string }) {
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-3 py-10 text-center">
      <CheckCircle2 className="h-20 w-20 text-green-500 animate-in zoom-in duration-300" />
      <p className="text-lg font-semibold">Conectado com sucesso!</p>
      <p className="text-sm text-muted-foreground">{name ? `${name} já está pronta para uso.` : "A instância já está pronta para uso."}</p>
    </div>
  );
}
