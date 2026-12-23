import { useEffect, useState } from "react";
import { Loader2, MessageSquarePlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCompany } from "@/contexts/CompanyContext";
import { formatPhone, normalizePhoneInput, phoneVariants } from "@/lib/chat/chatHelpers";

interface NewConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPhone?: string;
  instances: Array<{ id: string; name: string; status: string }>;
  createConversation: (input: {
    leadId: string;
    instanceId?: string;
    contactPhone?: string;
    contactName?: string;
  }) => Promise<{ id: string }>;
  onCreated: (conversationId: string) => void;
}

export default function NewConversationDialog({
  open,
  onOpenChange,
  initialPhone = "",
  instances,
  createConversation,
  onCreated,
}: NewConversationDialogProps) {
  const { user } = useAuth();
  const { activeCompanyId } = useCompany();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [instanceId, setInstanceId] = useState("");
  const [isCreating, setIsCreating] = useState(false);

  const connected = instances.filter((i) => i.status === "connected");
  const selectedInstanceId = instanceId || connected[0]?.id || "";
  const normalized = normalizePhoneInput(phone);

  useEffect(() => {
    if (!open) return;
    setPhone(initialPhone);
    setName("");
    setInstanceId("");
  }, [open, initialPhone]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalized || !selectedInstanceId || !activeCompanyId || !user) return;

    setIsCreating(true);
    try {
      const { data: found, error: findError } = await supabase
        .from("leads")
        .select("id, name, phone")
        .eq("company_id", activeCompanyId)
        .in("phone", phoneVariants(normalized))
        .limit(1);
      if (findError) throw findError;

      let lead = found?.[0];
      if (!lead) {
        const { data: created, error: createError } = await supabase
          .from("leads")
          .insert({
            user_id: user.id,
            company_id: activeCompanyId,
            name: name.trim() || formatPhone(normalized),
            phone: normalized,
            status: "active",
          })
          .select("id, name, phone")
          .single();
        if (createError) throw createError;
        lead = created;
      }

      const conversation = await createConversation({
        leadId: lead.id,
        instanceId: selectedInstanceId,
        contactPhone: lead.phone,
        contactName: lead.name || undefined,
      });
      onOpenChange(false);
      onCreated(conversation.id);
    } catch (err: any) {
      toast.error(`Não foi possível abrir a conversa: ${err.message}`);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <MessageSquarePlus className="h-5 w-5 text-primary" />
              Nova conversa
            </DialogTitle>
            <DialogDescription>Se o número já tiver conversa nessa conexão, ela é aberta.</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="new-conversation-phone">WhatsApp</Label>
            <Input
              id="new-conversation-phone"
              autoFocus
              inputMode="tel"
              placeholder="(21) 99999-9999"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {normalized
                ? `Vai abrir com ${formatPhone(normalized)}`
                : phone.trim()
                  ? "Número incompleto. Informe o DDD e o telefone."
                  : "Com DDD. Para outro país, comece com +."}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-conversation-name">Nome (opcional)</Label>
            <Input id="new-conversation-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label>Enviar por</Label>
            {connected.length > 0 ? (
              <Select value={selectedInstanceId} onValueChange={setInstanceId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent className="z-[10000]">
                  {connected.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm text-destructive">Nenhuma conexão do WhatsApp está conectada.</p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button type="submit" disabled={!normalized || !selectedInstanceId || isCreating} className="gap-2">
              {isCreating && <Loader2 className="h-4 w-4 animate-spin" />}
              Abrir conversa
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
