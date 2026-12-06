import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CriafyInstagramAccount } from "@/types/criafy";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Instagram, MessageCircle, MoreHorizontal } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { AddAccountModal } from "@/components/criafy/AddAccountModal";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCompany } from "@/contexts/CompanyContext";
import { criafyService } from "@/services/criafy/criafyService";
import Instances from "@/pages/Instances";

export function SettingsConnections() {
  const { activeCompanyId } = useCompany();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [channelPickerOpen, setChannelPickerOpen] = useState(false);
  const [whatsappOpen, setWhatsappOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    action: "disconnect" | "delete"; account: CriafyInstagramAccount;
  } | null>(null);
  const [savingAction, setSavingAction] = useState(false);

  const chooseChannel = (value: "whatsapp" | "instagram") => {
    setChannelPickerOpen(false);
    setParams({ channel: value }, { replace: true });
    if (value === "instagram") setOpen(true);
    else setWhatsappOpen(true);
  };
  const channel = params.get("channel") === "instagram" ? "instagram" : "whatsapp";
  const accounts = useQuery({
    queryKey: ["instagram-connections", activeCompanyId],
    enabled: Boolean(activeCompanyId) && channel === "instagram",
    queryFn: () => criafyService.getAccounts(activeCompanyId!),
  });

  const confirmAccountAction = async () => {
    if (!pendingAction || pendingAction.account.company_id !== activeCompanyId || savingAction) return;
    const { action, account } = pendingAction;
    setSavingAction(true);
    try {
      if (action === "delete") await criafyService.deleteAccount(account.id);
      else await criafyService.disconnectAccountToken(account.id);
      const { data, error } = await accounts.refetch();
      if (error) throw error;
      const updated = data?.find((item) => item.id === account.id);
      if (action === "delete" ? updated : updated?.connection_status !== "DISCONNECTED") {
        throw new Error("A Qualify não confirmou a alteração da conta.");
      }
      await queryClient.invalidateQueries({ queryKey: ["instagram-trigger-accounts", account.company_id] });
      setPendingAction(null);
      toast.success(action === "delete" ? "Conta do Instagram excluída." : "Conta do Instagram desconectada.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível alterar a conta do Instagram.");
    } finally {
      setSavingAction(false);
    }
  };

  return (
    <Tabs value={channel} onValueChange={(value) => setParams({ channel: value }, { replace: true })}>
      <TabsList>
        <TabsTrigger value="whatsapp">WhatsApp</TabsTrigger>
        <TabsTrigger value="instagram">Instagram</TabsTrigger>
      </TabsList>
      <TabsContent value="whatsapp">
        <Instances
          onRequestConnection={() => setChannelPickerOpen(true)}
          addDialogOpen={whatsappOpen}
          onAddDialogOpenChange={setWhatsappOpen}
        />
      </TabsContent>
      <TabsContent value="instagram" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Conexões do Instagram</h1>
          <Button disabled={!activeCompanyId} onClick={() => setChannelPickerOpen(true)}>
            Nova conexão
          </Button>
        </div>
        {!activeCompanyId && <p>Selecione uma empresa para gerenciar as conexões.</p>}
        {accounts.isLoading && <p>Carregando contas…</p>}
        {accounts.isError && <p role="alert">Não foi possível carregar as contas do Instagram.</p>}
        {accounts.data?.length === 0 && <p>Nenhuma conta do Instagram neste workspace.</p>}
        {accounts.data?.map((account) => (
          <div key={account.id} className="flex items-center justify-between rounded-lg border p-4">
            <div className="space-y-1">
              <span>@{account.username}</span>
              {account.connection_status === "CONNECTED" && (
                <p className="text-xs text-muted-foreground">
                  {account.metadata?.comments_webhook?.subscribed === true
                    ? "Comentários inscritos na Meta"
                    : account.metadata?.comments_webhook
                      ? `A Meta não confirmou a inscrição de comentários (${account.metadata.comments_webhook.status}).`
                      : "Reconecte o Instagram para inscrever os eventos de comentário."}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span>{account.connection_status === "CONNECTED" ? "Conectada" : "Desconectada"}</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Opções de @${account.username}`}>
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setOpen(true)}>Reconectar</DropdownMenuItem>
                  <DropdownMenuItem disabled={account.connection_status === "DISCONNECTED"}
                    onSelect={() => setPendingAction({ action: "disconnect", account })}>
                    Desconectar
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-destructive focus:text-destructive"
                    onSelect={() => setPendingAction({ action: "delete", account })}>
                    Excluir
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        ))}
        <AddAccountModal open={open} onOpenChange={setOpen} instagramOnly />
      </TabsContent>
      <Dialog open={channelPickerOpen} onOpenChange={setChannelPickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nova conexão</DialogTitle>
            <DialogDescription>Qual canal você quer conectar?</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" variant="outline" onClick={() => chooseChannel("whatsapp")}>
              <MessageCircle className="mr-2 h-4 w-4" /> WhatsApp
            </Button>
            <Button type="button" variant="outline" disabled={!activeCompanyId} onClick={() => chooseChannel("instagram")}>
              <Instagram className="mr-2 h-4 w-4" /> Instagram
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={Boolean(pendingAction)} onOpenChange={(isOpen) => {
        if (!isOpen && !savingAction) setPendingAction(null);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingAction?.action === "delete" ? "Excluir" : "Desconectar"} @{pendingAction?.account.username}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAction?.action === "delete"
                ? "Isso remove o cadastro da Qualify e pode excluir regras de fila, briefings e registros de publicação vinculados. O perfil continua no Instagram."
                : "A Qualify vai remover o token e preservar o cadastro. Você pode autorizar a conta novamente depois."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={savingAction}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={savingAction} onClick={(event) => {
              event.preventDefault();
              void confirmAccountAction();
            }}>
              {savingAction ? "Processando…" : pendingAction?.action === "delete" ? "Excluir conta" : "Desconectar conta"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  );
}
