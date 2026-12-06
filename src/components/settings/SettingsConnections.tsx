import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Instagram, MessageCircle } from "lucide-react";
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
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [channelPickerOpen, setChannelPickerOpen] = useState(false);
  const [whatsappOpen, setWhatsappOpen] = useState(false);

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
            <span>{account.connection_status === "CONNECTED" ? "Conectada" : "Desconectada"}</span>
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
    </Tabs>
  );
}
