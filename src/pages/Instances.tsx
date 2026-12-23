import { cn } from "@/lib/utils";
import { useState, useEffect, useRef, useCallback } from "react";
import { PageHeader, StatusBadge, HealthBar, AlertBanner } from "@/components/dispatch";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MessageSquare, Settings, RefreshCw, CheckCircle, XCircle, Plus, Loader2, Trash2, Radio, Shield, Eye, GitBranch, Pencil, QrCode, Phone, ArrowLeft, Copy, Clock, AlertTriangle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/i18n";
import { useConnectionWatcher } from "@/hooks/useConnectionWatcher";
import { ConnectionSuccess } from "@/components/instances/ConnectionSuccess";
import { useInstances, Instance, InstanceFunction, mapFrontendStatusToDb } from "@/hooks/useInstances";
import { useWebhookConfigs, getWebhookUrlForCategory } from "@/hooks/useWebhookConfigs";
import { buildInstancePayload } from "@/lib/webhook-utils";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useCompany } from "@/contexts/CompanyContext";
import { InstanceProfileConfig, ProfileConfigData, defaultProfileConfig } from "@/components/instances/InstanceProfileConfig";
import { InstanceQueueConfig } from "@/components/instances/InstanceQueueConfig";

// Função para formatar número de telefone brasileiro
const formatPhoneNumber = (value: string): string => {
  const numbers = value.replace(/\D/g, "");
  const limited = numbers.slice(0, 13);
  if (limited.length === 0) return "";
  if (limited.length <= 2) return `+${limited}`;
  if (limited.length <= 4) return `+${limited.slice(0, 2)} (${limited.slice(2)}`;
  if (limited.length <= 9) return `+${limited.slice(0, 2)} (${limited.slice(2, 4)}) ${limited.slice(4)}`;
  return `+${limited.slice(0, 2)} (${limited.slice(2, 4)}) ${limited.slice(4, 9)}-${limited.slice(9)}`;
};

// Helper to parse QR code format and return a renderable image URL
const getQrImageUrl = (val: string | null | undefined): string => {
  if (!val || typeof val !== 'string') return "";
  
  // Remove potential incorrect prefix prepended by n8n
  let clean = val;
  if (val.startsWith("data:image/png;base64,")) {
    clean = val.replace("data:image/png;base64,", "");
  }
  
  // Detect if it is a raw WhatsApp pairing code string (starts with "2@" or contains "@" and ",")
  if (clean.startsWith("2@") || (clean.includes("@") && clean.includes(","))) {
    return `https://api.qrserver.com/v1/create-qr-code/?size=256x256&data=${encodeURIComponent(clean)}`;
  }
  
  // If it's a data URI or HTTP link, return it as-is
  if (clean.startsWith("data:image") || clean.startsWith("http")) {
    return clean;
  }
  
  // Otherwise assume it is raw base64 of the image and append prefix
  return `data:image/png;base64,${clean.replace(/\s/g, "")}`;
};

// Timer Display Component - defined OUTSIDE the main component to avoid React hooks issues
const TimerDisplay = ({ timeLeft, isExpired }: { timeLeft: number; isExpired: boolean }) => {
  const percentage = (timeLeft / 20) * 100;
  const circumference = 2 * Math.PI * 18;
  const strokeDashoffset = circumference - (percentage / 100) * circumference;
  
  return (
    <div className="flex flex-col items-center gap-2 mt-4">
      <div className="relative w-12 h-12">
        <svg className="w-12 h-12 transform -rotate-90">
          <circle
            cx="24"
            cy="24"
            r="18"
            stroke="currentColor"
            strokeWidth="3"
            fill="none"
            className="text-muted"
          />
          <circle
            cx="24"
            cy="24"
            r="18"
            stroke="currentColor"
            strokeWidth="3"
            fill="none"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            className={`transition-all duration-1000 ${
              isExpired ? "text-destructive" : timeLeft <= 5 ? "text-warning" : "text-primary"
            }`}
          />
        </svg>
        <span className={`absolute inset-0 flex items-center justify-center text-sm font-bold ${
          isExpired ? "text-destructive" : timeLeft <= 5 ? "text-warning" : ""
        }`}>
          {isExpired ? "!" : timeLeft}
        </span>
      </div>
      <span className={`text-xs ${isExpired ? "text-destructive" : "text-muted-foreground"}`}>
        {isExpired ? "Expirado" : `${timeLeft}s restantes`}
      </span>
    </div>
  );
};
// Payment status badge component
const PaymentStatusBadge = ({ status }: { status?: string }) => {
  if (!status) return null;
  const upper = status.toUpperCase();
  const config: Record<string, { className: string; label: string }> = {
    TRIAL: { className: "bg-warning/15 text-warning", label: "Trial" },
    ACTIVE: { className: "bg-success/15 text-success", label: "Ativo" },
    EXPIRED: { className: "bg-destructive/15 text-destructive", label: "Expirado" },
    SUSPENDED: { className: "bg-destructive/15 text-destructive", label: "Suspenso" },
  };
  const c = config[upper] || { className: "bg-muted text-muted-foreground", label: status };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${c.className}`}>
      {c.label}
    </span>
  );
};

// Expiration countdown component
const ExpirationCountdown = ({ expirationDate }: { expirationDate: string }) => {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const expMs = new Date(expirationDate).getTime();
  const diffMs = expMs - now;

  if (diffMs <= 0) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-destructive font-medium">
        <AlertTriangle className="h-3.5 w-3.5" />
        Expirado
      </div>
    );
  }

  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;

  let label: string;
  let colorClass: string;

  if (days > 0) {
    label = `${days}d ${remainingHours}h restantes`;
    colorClass = "text-success";
  } else if (hours >= 1) {
    label = `${hours}h ${minutes}m restantes`;
    colorClass = hours > 1 ? "text-success" : "text-warning";
  } else {
    label = `${minutes}m restantes`;
    colorClass = "text-destructive";
  }

  return (
    <div className={`flex items-center gap-1.5 text-xs font-medium ${colorClass}`}>
      <Clock className="h-3.5 w-3.5" />
      {label}
    </div>
  );
};

interface InstancesProps {
  onRequestConnection?: () => void;
  addDialogOpen?: boolean;
  onAddDialogOpenChange?: (open: boolean) => void;
}

export default function Instances({
  onRequestConnection,
  addDialogOpen,
  onAddDialogOpenChange,
}: InstancesProps = {}) {
  const { t } = useLanguage();
  const { activeCompanyId } = useCompany();
  const { toast } = useToast();
  const { configs } = useWebhookConfigs();
  const { 
    instances, 
    isLoading, 
    refetch, 
    createInstance, 
    updateInstance, 
    deleteInstance,
    isCreating,
    isUpdating,
    isDeleting 
  } = useInstances();
  const [showConfigDialog, setShowConfigDialog] = useState(false);
  const [localAddDialogOpen, setLocalAddDialogOpen] = useState(false);
  const showAddDialog = addDialogOpen ?? localAddDialogOpen;
  const setShowAddDialog = onAddDialogOpenChange ?? setLocalAddDialogOpen;
  const requestConnection = onRequestConnection ?? (() => setShowAddDialog(true));
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showDisconnectDialog, setShowDisconnectDialog] = useState(false);
  const [selectedInstance, setSelectedInstance] = useState<Instance | null>(null);
  const [instanceToDelete, setInstanceToDelete] = useState<Instance | null>(null);
  const [instanceToDisconnect, setInstanceToDisconnect] = useState<Instance | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshingInstanceId, setRefreshingInstanceId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [showDisconnectedAlert, setShowDisconnectedAlert] = useState(true);
  const [profileConfig, setProfileConfig] = useState<ProfileConfigData>(defaultProfileConfig);

  const handleDisconnectClick = (instance: Instance) => {
    setInstanceToDisconnect(instance);
    setShowDisconnectDialog(true);
  };

  const handleDisconnectInstance = async () => {
    if (instanceToDisconnect) {
      setIsSaving(true);
      try {
        const { error: disconnectError } = await supabase.functions.invoke("connect-instance", {
          body: { instanceId: instanceToDisconnect.id, method: "disconnect" }
        });
        if (disconnectError) throw new Error("O WhatsApp não confirmou a desconexão. Tente de novo em alguns instantes.");

        await updateInstance({
          id: instanceToDisconnect.id,
          updates: {
            status: "disconnected"
          }
        });

        setShowDisconnectDialog(false);
        toast({
          title: "Instância desvinculada",
          description: `A instância ${instanceToDisconnect.name} foi desconectada e desvinculada com sucesso.`
        });
        
        await refetch();
      } catch (error: any) {
        console.error("Error disconnecting instance:", error);
        toast({
          title: "Erro",
          description: error.message || "Falha ao desvincular instância.",
          variant: "destructive"
        });
      } finally {
        setIsSaving(false);
        setInstanceToDisconnect(null);
      }
    }
  };

  const [configForm, setConfigForm] = useState({
    apiKey: "",
    webhookUrl: "",
    instanceId: ""
  });
  const [newInstance, setNewInstance] = useState({
    name: "",
    provider: "WAHA" as Instance["provider"],
    function: "dispatcher" as InstanceFunction,
    phoneNumber: ""
  });
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editInstance, setEditInstance] = useState<{
    id: string;
    name: string;
    provider: Instance["provider"];
    function: InstanceFunction;
    phoneNumber: string;
  } | null>(null);
  const [connectionStep, setConnectionStep] = useState<"select" | "qr" | "phone" | "code" | "success">("select");
  const [phoneForConnection, setPhoneForConnection] = useState("");
  const [isConnecting, setIsConnecting] = useState(false);
  const [webhookResponse, setWebhookResponse] = useState<{
    value?: string; // Base64 do QR Code (formato antigo)
    qrcode_image?: string; // Base64 do QR Code (formato atualizado)
    qrCode?: string;
    qrCodeUrl?: string;
    sessionId?: string;
    expiresAt?: string;
    message?: string;
    code?: string; // Código de conexão via telefone
    id_instance?: string; // ID da instância no provedor
    token_instance?: string; // Token de autenticação
  } | null>(null);
  const [qrTimeLeft, setQrTimeLeft] = useState(20);
  const [isQrExpired, setIsQrExpired] = useState(false);

  const connectedHandledRef = useRef(false);
  /** Mostra "Conectado com sucesso" (uma vez por tentativa); a janela fecha sozinha em seguida. */
  const showConnected = () => {
    if (connectedHandledRef.current) return;
    connectedHandledRef.current = true;
    setConnectionStep("success");
    toast({
      title: "Conectado com sucesso!",
      description: `A instância ${selectedInstance?.name || ""} foi conectada com sucesso.`,
    });
    refetch();
  };

  useConnectionWatcher(
    selectedInstance?.id,
    showConfigDialog && !isConnecting && selectedInstance?.status !== "connected" && (connectionStep === "qr" || connectionStep === "code"),
    showConnected,
  );

  useEffect(() => {
    if (connectionStep !== "success") return;
    const timer = setTimeout(() => {
      setShowConfigDialog(false);
      setConnectionStep("select");
      setPhoneForConnection("");
      setWebhookResponse(null);
    }, 3000);
    return () => clearTimeout(timer);
  }, [connectionStep]);

  const triggerConnectionWebhook = async (method: "qr" | "phone", renew = false) => {
    if (!selectedInstance) return;
    // Usar URL dinâmica do webhook
    const webhookUrl = getWebhookUrlForCategory("instance", configs);
    setIsConnecting(true);
    setWebhookResponse(null);
    try {
      const payload = buildInstancePayload({
        action: "instance.connect",
        instance: {
          id: selectedInstance.id,
          name: selectedInstance.name,
          phone: method === "phone" && selectedInstance.phoneNumber ? selectedInstance.phoneNumber.replace(/\D/g, '') : "",
          provider: selectedInstance.provider,
          externalId: selectedInstance.idInstance || "",
          externalToken: selectedInstance.tokenInstance || "",
        },
        connection: {
          method: method,
          origin: window.location.origin,
        },
      });
      
      if (!webhookUrl) throw new Error("URL de webhook não configurada para instâncias.");

      const { data, error } = await supabase.functions.invoke("connect-instance", {
        body: { instanceId: selectedInstance.id, method, phone: selectedInstance.phoneNumber, renew }
      });
      if (error) throw error;

      console.log("Connect instance response:", data);

      // Normalizar resposta - pode ser array ou objeto
      let normalizedData = data;
      if (Array.isArray(data) && data.length > 0) {
        normalizedData = data[0];
      }
      // Extrair connection.code para o nível raiz para exibição do código de pareamento
      if (normalizedData?.connection?.code) {
        normalizedData = { ...normalizedData, code: normalizedData.connection.code };
      }

      // Detectar se algum campo "code" é na verdade uma imagem base64
      const isImageData = (val: string | undefined | null): boolean => {
        if (!val || typeof val !== 'string') return false;
        if (val.startsWith('data:image')) return true;
        // Base64 cru: string longa sem espaços, apenas chars base64
        if (val.length > 100 && /^[A-Za-z0-9+/=\s]+$/.test(val.replace(/\s/g, ''))) return true;
        return false;
      };

      const ensureDataUri = (val: string): string => {
        if (val.startsWith('data:image')) return val;
        return `data:image/png;base64,${val.replace(/\s/g, '')}`;
      };

      // Se "code" é na verdade imagem, mover para qrcode_image
      if (isImageData(normalizedData?.code)) {
        normalizedData = {
          ...normalizedData,
          qrcode_image: ensureDataUri(normalizedData.code),
          code: undefined,
        };
      }

      // Garantir prefixo data URI em campos de QR existentes
      for (const field of ['qrcode_image', 'value', 'qrCode', 'qrCodeUrl', 'base64', 'dataUrl'] as const) {
        if (normalizedData?.[field] && typeof normalizedData[field] === 'string' && isImageData(normalizedData[field]) && !normalizedData[field].startsWith('data:image') && !normalizedData[field].startsWith('http')) {
          normalizedData = { ...normalizedData, [field]: ensureDataUri(normalizedData[field]) };
        }
      }

      setWebhookResponse(normalizedData);

      // Salvar credenciais se presentes na resposta (novo formato com instance.id/token)
      const instanceData = normalizedData.instance || normalizedData;
      const instanceId = instanceData.id || normalizedData.id_instance || normalizedData.instance_id;
      const instanceToken = instanceData.token || normalizedData.token_instance || normalizedData.instance_token;
      const paymentStatus = instanceData.paymentStatus;
      const expirationDate = instanceData.expirationDate;

      if (instanceId) {
        const updates: Record<string, string> = {
          external_instance_id: instanceId,
        };
        if (instanceToken) {
           updates.external_instance_token = instanceToken;
        }
        if (paymentStatus) updates.payment_status = paymentStatus;
        if (expirationDate) updates.expiration_date = new Date(expirationDate).toISOString();

        await updateInstance({
          id: selectedInstance.id,
          updates,
        });
        
        toast({
          title: "Credenciais recebidas",
          description: "ID e Token da instância foram salvos."
        });
      }

      if (normalizedData?.connected) showConnected();
      return normalizedData;
    } catch (error) {
      console.error("Error triggering webhook:", error);
      toast({
        title: t("common.error"),
        description: "Falha ao conectar com o servidor. Tente novamente.",
        variant: "destructive"
      });
      throw error;
    } finally {
      setIsConnecting(false);
    }
  };

  // Timer countdown for QR/Code validity - fixed to avoid state updates during render
  useEffect(() => {
    const hasQrOrCode = webhookResponse?.qrcode_image || webhookResponse?.value || webhookResponse?.qrCode || webhookResponse?.qrCodeUrl || webhookResponse?.code || webhookResponse?.base64 || webhookResponse?.dataUrl;
    
    if ((connectionStep === "qr" || connectionStep === "code") && hasQrOrCode && !isConnecting) {
      setQrTimeLeft(20);
      setIsQrExpired(false);
      
      const interval = setInterval(() => {
        setQrTimeLeft((prev) => {
          if (prev <= 1) {
            clearInterval(interval);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      
      return () => clearInterval(interval);
    }
  }, [connectionStep, webhookResponse, isConnecting]);

  // Separate effect to handle expiration state
  useEffect(() => {
    if (qrTimeLeft === 0 && !isQrExpired) {
      setIsQrExpired(true);
    }
  }, [qrTimeLeft, isQrExpired]);

  const { user } = useAuth();

  // Realtime subscription for instance status updates
  useEffect(() => {
    if (!user) return;

    const channel = supabase
      .channel("instances-status-changes")
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "instances",
        },
        async (payload) => {
          const updatedInstance = payload.new;
          console.log("Realtime update for instance:", updatedInstance);

          // If the status changed to connected, and this was the selected instance being configured
          if (
            selectedInstance &&
            updatedInstance.id === selectedInstance.id &&
            updatedInstance.status === "connected" &&
            selectedInstance.status !== "connected"
          ) {
            showConnected();
          }

          // Trigger data refetch to update UI automatically
          await refetch();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, selectedInstance, refetch]);

  // No longer need localStorage - data persists in database
  const getFunctionIcon = (fn: InstanceFunction) => {
    switch (fn) {
      case "dispatcher":
        return <Radio className="h-3.5 w-3.5" />;
      case "admin":
        return <Shield className="h-3.5 w-3.5" />;
      case "spy":
        return <Eye className="h-3.5 w-3.5" />;
      case "funnel":
        return <GitBranch className="h-3.5 w-3.5" />;
    }
  };
  const getFunctionLabel = (fn: InstanceFunction) => {
    switch (fn) {
      case "dispatcher":
        return t("instances.functionDispatcher");
      case "admin":
        return t("instances.functionAdmin");
      case "spy":
        return t("instances.functionSpy");
      case "funnel":
        return t("instances.functionFunnel");
    }
  };
  const handleRefreshStatus = async () => {
    setIsRefreshing(true);
    try {
      const instancesPayload = instances
        .filter(i => i.idInstance && (i.provider === "WAHA" || i.tokenInstance))
        .map(i => ({
          id: i.id,
          name: i.name,
          external_instance_id: i.idInstance,
          external_instance_token: i.tokenInstance,
          current_status: mapFrontendStatusToDb(i.status),
        }));

      if (instancesPayload.length > 0) {
        const { error: refreshError } = await supabase.functions.invoke("refresh-instance-status", {
          body: { instances: instancesPayload }
        });
        if (refreshError) {
          console.error("Refresh status error:", refreshError);
        }
      }

      await refetch();
      toast({
        title: t("instances.statusRefreshed"),
        description: t("instances.statusRefreshed"),
      });
    } catch (err) {
      console.error("Failed to refresh statuses:", err);
      toast({
        title: "Erro",
        description: "Falha ao atualizar status das instâncias.",
        variant: "destructive",
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSingleInstanceStatus = async (instance: Instance) => {
    if (!instance.idInstance) {
      toast({
        title: "Instância sem ID",
        description: "Esta instância não possui ID de sessão configurado.",
        variant: "destructive",
      });
      return;
    }

    setRefreshingInstanceId(instance.id);
    try {
      const { error: refreshError } = await supabase.functions.invoke("refresh-instance-status", {
        body: {
          instances: [
            {
              id: instance.id,
              name: instance.name,
              external_instance_id: instance.idInstance,
              external_instance_token: instance.tokenInstance,
              current_status: mapFrontendStatusToDb(instance.status),
            },
          ],
        },
      });

      if (refreshError) throw refreshError;

      await refetch();
      toast({
        title: "Status verificado",
        description: `Status da instância "${instance.name}" verificado com sucesso.`,
      });
    } catch (err: any) {
      console.error("Failed to check instance status:", err);
      toast({
        title: "Erro ao verificar status",
        description: err.message || "Falha ao verificar status da instância.",
        variant: "destructive",
      });
    } finally {
      setRefreshingInstanceId(null);
    }
  };
  const handleConfigure = (instance: Instance) => {
    setSelectedInstance(instance);
    setConfigForm({
      apiKey: "",
      webhookUrl: "",
      instanceId: ""
    });
    setProfileConfig((instance.profile_config as unknown as ProfileConfigData) || defaultProfileConfig);
    setShowConfigDialog(true);
  };
  const handleConnect = async (instance: Instance) => {
    // Update status to waitingConnection when user clicks Connect
    await updateInstance({
      id: instance.id,
      updates: { status: "waiting connection" }
    });
    connectedHandledRef.current = false;
    setSelectedInstance({ ...instance, status: "waitingConnection" });
    setConnectionStep("select");
    setPhoneForConnection("");
    setShowConfigDialog(true);
  };
  const handleCloseConnectionDialog = () => {
    setShowConfigDialog(false);
    setConnectionStep("select");
    setPhoneForConnection("");
    setWebhookResponse(null);
  };
  const handleSaveConfig = async () => {
    setIsSaving(true);
    if (selectedInstance) {
      await updateInstance({
        id: selectedInstance.id,
        updates: { 
          status: "connected",
          profile_config: profileConfig as any
        }
      });
      
      if (profileConfig.autoUpdate) {
        supabase.functions.invoke("update-instance-profile", {
          body: { instanceId: selectedInstance.id }
        }).catch(err => console.error("Failed to update profile", err));
      }
    }
    setIsSaving(false);
    setShowConfigDialog(false);
    toast({
      title: selectedInstance?.status === "connected" ? t("instances.configSaved") : t("instances.instanceConnected"),
      description: `${selectedInstance?.name} ${selectedInstance?.status === "connected" ? t("instances.configSaved").toLowerCase() : t("instances.instanceConnected").toLowerCase()}.`
    });
  };
  const handleAddInstance = async () => {
    if (!newInstance.name) {
      toast({
        title: t("common.error"),
        description: t("instances.instanceName") + " " + t("common.required").toLowerCase(),
        variant: "destructive"
      });
      return;
    }
    setIsSaving(true);
    try {
      await createInstance({
        name: newInstance.name,
        provider: newInstance.provider,
        phone: newInstance.phoneNumber?.replace(/\D/g, "") || "",
        instance_function: newInstance.function || "dispatcher",
      });
      setShowAddDialog(false);
      setNewInstance({
        name: "",
        provider: "WAHA",
        function: "dispatcher",
        phoneNumber: ""
      });
      toast({
        title: t("instances.instanceAdded"),
        description: `${newInstance.name} - ${t("instances.scanQR")}`
      });
    } catch (error) {
      // Error handled in hook
    } finally {
      setIsSaving(false);
    }
  };
  const handleDeleteInstance = async () => {
    if (instanceToDelete) {
      try {
        await deleteInstance(instanceToDelete.id);
        setShowDeleteDialog(false);
        toast({
          title: t("instances.instanceDeleted"),
          description: `${instanceToDelete.name} ${t("instances.instanceDeletedDescription")}`
        });
      } catch (error) {
        // Error handled in hook
      } finally {
        setInstanceToDelete(null);
      }
    }
  };
  const handleEditClick = (instance: Instance) => {
    setEditInstance({
      id: instance.id,
      name: instance.name,
      provider: instance.provider,
      function: instance.function,
      phoneNumber: (instance as any).phoneNumber || ""
    });
    setShowEditDialog(true);
  };
  const handleSaveEdit = async () => {
    if (!editInstance?.name) {
      toast({
        title: t("common.error"),
        description: t("instances.instanceName") + " " + t("common.required").toLowerCase(),
        variant: "destructive"
      });
      return;
    }
    setIsSaving(true);
    try {
      await updateInstance({
        id: editInstance.id,
        updates: {
          name: editInstance.name,
          provider: editInstance.provider,
          phone: editInstance.phoneNumber?.replace(/\D/g, "") || "",
          instance_function: editInstance.function || "dispatcher",
        }
      });
      setShowEditDialog(false);
      toast({
        title: t("instances.instanceUpdated"),
        description: `${editInstance.name} ${t("instances.instanceUpdatedDescription")}`
      });
      setEditInstance(null);
    } catch (error) {
      // Error handled in hook
    } finally {
      setIsSaving(false);
    }
  };
  const disconnectedInstances = instances.filter(inst => inst.status === "disconnected");
  const getStatusDisplay = (status: Instance["status"]) => {
    switch (status) {
      case "connected":
        return "connected";
      case "disconnected":
        return "disconnected";
      case "waitingConnection":
        return "waitingConnection";
      default:
        return "pending";
    }
  };
  return <div className="space-y-10 pb-10">
      <PageHeader title={t("instances.title")} description={t("instances.description")} actions={
        <div className="flex gap-3">
          <Button variant="outline" className="h-10 rounded-xl border-border/50 bg-background/50 backdrop-blur-sm transition-all hover:bg-background gap-2" onClick={handleRefreshStatus} disabled={isRefreshing}>
            <RefreshCw className={cn("h-4 w-4 text-muted-foreground", isRefreshing ? "animate-spin" : "")} />
            <span className="text-sm font-semibold">{isRefreshing ? t("instances.refreshing") : t("instances.refreshStatus")}</span>
          </Button>
          <Button 
            className="h-10 px-5 gap-2.5 rounded-xl gradient-primary glow-primary font-semibold shadow-lg transition-all hover:opacity-90 active:scale-95" 
            onClick={requestConnection}
          >
            <Plus className="h-4 w-4" />
            Nova conexão
          </Button>
        </div>
      } />

      <Tabs defaultValue="whatsapp" className="space-y-6">
        <TabsList className="bg-muted/50 p-1.5 rounded-2xl border border-border/40 backdrop-blur-md inline-flex">
          <TabsTrigger value="whatsapp" className="gap-2 rounded-xl px-6 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            <MessageSquare className="h-4 w-4" />
            <span className="font-semibold text-sm">{t("instances.whatsapp")}</span>
          </TabsTrigger>
          <TabsTrigger value="settings" className="gap-2 rounded-xl px-6 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            <Settings className="h-4 w-4" />
            <span className="font-semibold text-sm">{t("instances.settings")}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="whatsapp" className="space-y-6">
          {/* Alert for disconnected instances */}
          {disconnectedInstances.length > 0 && showDisconnectedAlert && <AlertBanner variant="warning" title={t("instances.instanceDisconnected")} description={`${disconnectedInstances[0].name} ${t("instances.instanceDisconnectedDescription")}`} dismissible onDismiss={() => setShowDisconnectedAlert(false)} />}

          {/* Loading State */}
          {isLoading && (
            <div className="grid gap-6 md:grid-cols-2">
              {[1, 2].map(i => (
                <Card key={i} className="shadow-elevation-sm">
                  <CardHeader className="flex flex-row items-start justify-between pb-2">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-10 w-10 rounded-lg" />
                      <div className="space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-4 w-24" />
                      </div>
                    </div>
                    <Skeleton className="h-6 w-20" />
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-8 w-full" />
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {/* Instance Cards */}
          {!isLoading && <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-2 stagger-children">
            {instances.map((instance, idx) => <Card key={instance.id} className={cn(
              "border-white/40 bg-card/60 backdrop-blur-xl shadow-sm rounded-2xl overflow-hidden transition-all duration-300 hover:shadow-[0_4px_24px_rgba(138,60,255,0.08)] hover:border-[#8A3CFF]/30 hover:-translate-y-1 group animate-fade-in",
              `stagger-${(idx % 4) + 1}`
            )}>
                <CardHeader className="flex flex-row items-start justify-between pb-3 border-b border-border/30">
                  <div className="flex items-center gap-4">
                    <div className={cn(
                      "flex h-12 w-12 items-center justify-center rounded-2xl shadow-sm transition-all group-hover:scale-105",
                      instance.status === "connected" ? "bg-success/10 text-success" : instance.status === "waitingConnection" ? "bg-warning/10 text-warning" : "bg-muted/30 text-muted-foreground"
                    )}>
                      {instance.status === "connected" ? <CheckCircle className="h-6 w-6" /> : instance.status === "waitingConnection" ? <MessageSquare className="h-6 w-6 animate-pulse" /> : <XCircle className="h-6 w-6" />}
                    </div>
                    <div>
                      <CardTitle className="text-lg font-bold tracking-tight">{instance.name}</CardTitle>
                      <div className="flex items-center gap-2.5 mt-1.5">
                        <Badge variant="secondary" className="text-[10px] uppercase font-bold tracking-widest bg-muted/40 border-none px-2 py-0.5">
                          {instance.provider}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] uppercase font-bold tracking-widest border-border/40 text-muted-foreground gap-1.5 px-2 py-0.5">
                          {getFunctionIcon(instance.function)}
                          {getFunctionLabel(instance.function)}
                        </Badge>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <StatusBadge status={getStatusDisplay(instance.status)} />
                    <PaymentStatusBadge status={instance.paymentStatus} />
                  </div>
                </CardHeader>
                <CardContent className="space-y-5 pt-5">
                  {/* Connected Number & Credentials */}
                  <div className="grid grid-cols-2 gap-4 p-4 rounded-2xl bg-muted/20 border border-border/20">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-1.5">{t("instances.connectedNumber")}</p>
                      <p className="font-mono text-xs font-bold text-foreground">
                        {instance.connectedNumber || "NÃO CONECTADO"}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-1.5">INSTANCE ID</p>
                      <p className="font-mono text-xs font-bold text-foreground truncate">
                        {instance.idInstance || "PENDENTE"}
                      </p>
                    </div>
                  </div>

                  {/* Expiration & Health Row */}
                  <div className="flex items-center justify-between px-1">
                    {instance.expirationDate && (
                      <ExpirationCountdown expirationDate={instance.expirationDate} />
                    )}
                    {instance.status === "connected" && (
                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-1">{t("instances.health")}</p>
                          <HealthBar value={instance.health} size="sm" />
                        </div>
                        <div className="text-right">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-1">{t("instances.dispatches")}</p>
                          <p className="font-mono text-xs font-bold">{instance.dispatches.toLocaleString()}</p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Features */}
                  <div className="px-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-2.5">Funcionalidades Ativas</p>
                    <div className="flex flex-wrap gap-1.5">
                      {instance.features.map(feature => <Badge key={feature} variant="outline" className="text-[10px] font-semibold border-border/40 text-muted-foreground/80 bg-background/30 backdrop-blur-sm">
                          {feature}
                        </Badge>)}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2.5 pt-2">
                    {instance.status === "waitingConnection" ? (
                      <div className="flex-1 flex gap-2">
                        <Button className="flex-1 h-11 gap-2.5 rounded-xl gradient-primary glow-primary font-bold shadow-md transition-all active:scale-95" onClick={() => handleConnect(instance)}>
                          <QrCode className="h-4.5 w-4.5" />
                          {t("instances.viewQR")}
                        </Button>
                        {instance.idInstance && (
                          <Button variant="outline" className="flex-1 h-11 gap-2 rounded-xl font-bold border-destructive/20 hover:bg-destructive/5 text-destructive active:scale-95 text-xs px-2" onClick={() => handleDisconnectClick(instance)}>
                            <XCircle className="h-4 w-4" />
                            Desconectar
                          </Button>
                        )}
                      </div>
                    ) : instance.status === "connected" ? (
                      <div className="flex-1 flex gap-2">
                        <Button variant="outline" className="flex-1 h-11 gap-2 rounded-xl font-bold border-border/50 bg-background/40 hover:bg-background/80 active:scale-95 text-xs px-2" onClick={() => handleConfigure(instance)}>
                          <Settings className="h-4 w-4" />
                          {t("instances.configure")}
                        </Button>
                        <Button variant="outline" className="flex-1 h-11 gap-2 rounded-xl font-bold border-destructive/20 hover:bg-destructive/5 text-destructive active:scale-95 text-xs px-2" onClick={() => handleDisconnectClick(instance)}>
                          <XCircle className="h-4 w-4" />
                          Desconectar
                        </Button>
                      </div>
                    ) : (
                      <div className="flex-1 flex gap-2">
                        <Button variant="outline" className="flex-1 h-11 gap-2.5 rounded-xl font-bold transition-all border-primary text-primary hover:bg-primary/5 shadow-sm active:scale-95" onClick={() => handleConnect(instance)}>
                          <Phone className="h-4.5 w-4.5" />
                          {t("instances.connect")}
                        </Button>
                        {instance.idInstance && (
                          <Button variant="outline" className="flex-1 h-11 gap-2 rounded-xl font-bold border-destructive/20 hover:bg-destructive/5 text-destructive active:scale-95 text-xs px-2" onClick={() => handleDisconnectClick(instance)}>
                            <XCircle className="h-4 w-4" />
                            Desconectar
                          </Button>
                        )}
                      </div>
                    )}
                    
                    <div className="flex items-center gap-1.5">
                      <Button 
                        variant="outline" 
                        size="icon" 
                        className="h-11 w-11 rounded-xl border-border/40 bg-background/40 hover:bg-background/80 hover:border-primary/40 hover:text-primary transition-all active:scale-95" 
                        onClick={() => handleSingleInstanceStatus(instance)} 
                        disabled={refreshingInstanceId === instance.id}
                        title="Verificar status da conexão (instance.status)"
                      >
                        {refreshingInstanceId === instance.id ? (
                          <Loader2 className="h-4 w-4 animate-spin text-primary" />
                        ) : (
                          <RefreshCw className="h-4 w-4 text-muted-foreground transition-colors hover:text-primary" />
                        )}
                      </Button>
                      <Button variant="outline" size="icon" className="h-11 w-11 rounded-xl border-border/40 bg-background/40 hover:bg-background/80" onClick={() => handleEditClick(instance)} title={t("instances.edit")}>
                        <Pencil className="h-4 w-4 text-muted-foreground" />
                      </Button>
                      <Button variant="outline" size="icon" className="h-11 w-11 rounded-xl border-destructive/20 bg-destructive/5 hover:bg-destructive/10 group/trash" onClick={() => {
                        setInstanceToDelete(instance);
                        setShowDeleteDialog(true);
                      }}>
                        <Trash2 className="h-4 w-4 text-destructive/60 transition-colors group-hover/trash:text-destructive" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>)}
            </div>}
          {/* Add Instance */}
          <Card className="border-dashed shadow-elevation-sm">
            <CardContent className="flex flex-col items-center justify-center py-8">
              <div className="mb-4 rounded-full bg-muted p-3">
                <MessageSquare className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="font-medium">{t("instances.addNewInstance")}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("instances.connectNewInstance")}
              </p>
              <Button className="mt-4" onClick={requestConnection}>
                {t("instances.addInstance")}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("instances.settings")}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground">{t("settings.description")}</p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Configure/Connect Dialog */}
      <Dialog open={showConfigDialog} onOpenChange={handleCloseConnectionDialog}>
        <DialogContent>
          <DialogHeader>
            {connectionStep !== "select" && connectionStep !== "success" && selectedInstance?.status !== "connected" && <Button variant="ghost" size="sm" className="absolute left-4 top-4 p-0 h-auto" onClick={() => setConnectionStep("select")}>
                <ArrowLeft className="h-4 w-4 mr-1" />
                {t("common.back")}
              </Button>}
            <DialogTitle>
              {selectedInstance?.status === "connected" ? `${t("instances.configureInstance")} - ${selectedInstance?.name}` : connectionStep === "select" ? `${t("instances.connectInstance")} - ${selectedInstance?.name}` : connectionStep === "success" ? "WhatsApp conectado" : connectionStep === "qr" ? t("instances.connectWithQR") : t("instances.connectWithPhone")}
            </DialogTitle>
            <DialogDescription>
              {selectedInstance?.status === "connected" ? t("instances.updateConfiguration") : connectionStep === "select" ? t("instances.howToConnect") : connectionStep === "success" ? "Esta janela fecha sozinha." : connectionStep === "qr" ? t("instances.connectWithQRDesc") : t("instances.connectWithPhoneDesc")}
            </DialogDescription>
          </DialogHeader>

          {/* Configure Mode - Show technical fields */}
          {selectedInstance?.status === "connected" && (
            <div className="py-2 max-h-[70vh] overflow-y-auto overflow-x-hidden p-1">
              <InstanceProfileConfig 
                config={profileConfig} 
                onChange={setProfileConfig} 
              />
              
              {activeCompanyId && (
                <div className="mt-4">
                  <InstanceQueueConfig 
                    instanceId={selectedInstance.id} 
                    companyId={activeCompanyId} 
                  />
                </div>
              )}
            </div>
          )}

          {/* Connect Mode - Step 1: Select Method */}
          {selectedInstance?.status !== "connected" && connectionStep === "select" && <div className="space-y-4 py-4">
              <div className="space-y-3">
                <Button variant="outline" className="w-full justify-start h-auto p-4" disabled={isConnecting} onClick={async () => {
              try {
                const response = await triggerConnectionWebhook("qr");
                if (response?.connected) return;
                 if (response?.qrcode_image || response?.value || response?.qrCode || response?.qrCodeUrl || response?.base64 || response?.dataUrl) {
                  setConnectionStep("qr");
                } else if (response?.code) {
                  setConnectionStep("code");
                } else {
                  setConnectionStep("qr");
                }
              } catch {
                // Error already handled in triggerConnectionWebhook
              }
            }}>
                  {isConnecting ? <Loader2 className="h-5 w-5 mr-3 animate-spin" /> : <QrCode className="h-5 w-5 mr-3" />}
                  <div className="text-left">
                    <p className="font-medium">{t("instances.connectWithQR")}</p>
                    <p className="text-xs text-muted-foreground">
                      {t("instances.connectWithQRDesc")}
                    </p>
                  </div>
                </Button>
                <Button variant="outline" className="w-full justify-start h-auto p-4" disabled={!selectedInstance?.phoneNumber || isConnecting} onClick={async () => {
              try {
                const response = await triggerConnectionWebhook("phone");
                if (response?.code) {
                  setConnectionStep("code");
                }
              } catch {
                // Error handled in triggerConnectionWebhook
              }
            }}>
                  {isConnecting ? <Loader2 className="h-5 w-5 mr-3 animate-spin" /> : <Phone className="h-5 w-5 mr-3" />}
                  <div className="text-left">
                    <p className="font-medium">{t("instances.connectWithPhone")}</p>
                    <p className="text-xs text-muted-foreground">
                      {selectedInstance?.phoneNumber ? `Conectar com ${selectedInstance.phoneNumber}` : "Nenhum número cadastrado"}
                    </p>
                  </div>
                </Button>
              </div>
            </div>}

          {selectedInstance?.status !== "connected" && connectionStep === "success" && <ConnectionSuccess name={selectedInstance?.name} />}

          {/* Connect Mode - Step 2A: QR Code */}
          {selectedInstance?.status !== "connected" && connectionStep === "qr" && <div className="space-y-4 py-4">
              <div className="flex flex-col items-center justify-center p-6 border rounded-lg bg-muted/30">
                <div className="relative w-48 h-48 bg-background border rounded-lg flex items-center justify-center mb-4 overflow-hidden">
                  {isConnecting ? (
                    <Loader2 className="h-12 w-12 animate-spin text-muted-foreground" />
                  ) : webhookResponse?.qrcode_image || webhookResponse?.value || webhookResponse?.qrCode || webhookResponse?.qrCodeUrl || webhookResponse?.base64 || webhookResponse?.dataUrl ? (
                    <>
                      <img 
                        src={getQrImageUrl(webhookResponse.qrcode_image || webhookResponse.value || webhookResponse.qrCode || webhookResponse.qrCodeUrl || webhookResponse.dataUrl || webhookResponse.base64)} 
                        alt="QR Code" 
                        className={`w-full h-full object-contain ${isQrExpired ? "opacity-20 blur-sm" : ""}`}
                      />
                      {isQrExpired && (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="text-center">
                            <XCircle className="h-12 w-12 text-destructive mx-auto mb-2" />
                            <p className="text-sm font-medium text-destructive">QR Code expirado</p>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <QrCode className="h-24 w-24 text-muted-foreground" />
                  )}
                </div>
                
                {/* Timer Display */}
                 {(webhookResponse?.qrcode_image || webhookResponse?.value || webhookResponse?.qrCode || webhookResponse?.qrCodeUrl || webhookResponse?.base64 || webhookResponse?.dataUrl) && !isConnecting && (
                  <TimerDisplay timeLeft={qrTimeLeft} isExpired={isQrExpired} />
                )}
                
                <p className="text-sm text-muted-foreground text-center mt-2">
                  {isConnecting 
                    ? "Gerando QR Code..." 
                    : isQrExpired 
                      ? "Clique em 'Gerar Novo QR' para continuar"
                      : webhookResponse?.message || t("instances.waitingForScan")
                  }
                </p>
              </div>
            </div>}

          {/* Connect Mode - Step 2B: Code Display */}
          {selectedInstance?.status !== "connected" && connectionStep === "code" && <div className="space-y-4 py-4">
              <div className="flex flex-col items-center justify-center p-6 border rounded-lg bg-muted/30">
                {isConnecting ? (
                  <Loader2 className="h-12 w-12 animate-spin text-muted-foreground" />
                ) : webhookResponse?.code ? (
                  <>
                    <div className={`text-center mb-4 ${isQrExpired ? "opacity-50" : ""}`}>
                      <p className="text-sm text-muted-foreground mb-2">
                        Código de conexão
                      </p>
                      <div className="flex items-center gap-2 bg-background border rounded-lg px-6 py-4">
                        <span className={`text-3xl font-mono font-bold tracking-widest ${isQrExpired ? "line-through" : ""}`}>
                          {webhookResponse.code}
                        </span>
                      </div>
                    </div>
                    
                    {/* Timer Display */}
                    <TimerDisplay timeLeft={qrTimeLeft} isExpired={isQrExpired} />
                    
                    {!isQrExpired && (
                      <Button variant="outline" className="mt-4" onClick={() => {
                        navigator.clipboard.writeText(webhookResponse.code!);
                        toast({
                          title: "Código copiado!",
                          description: "O código foi copiado para a área de transferência."
                        });
                      }}>
                        <Copy className="h-4 w-4 mr-2" />
                        Copiar código
                      </Button>
                    )}
                  </>
                ) : (
                  <p className="text-muted-foreground">Aguardando código...</p>
                )}
              </div>
              <p className="text-sm text-muted-foreground text-center">
                {isQrExpired 
                  ? "Código expirado. Gere um novo código para continuar."
                  : webhookResponse?.message || "Informe este código no seu WhatsApp para conectar."
                }
              </p>
            </div>}


          <DialogFooter>
            <Button variant="outline" onClick={handleCloseConnectionDialog}>
              {connectionStep === "success" ? "Fechar" : t("common.cancel")}
            </Button>
            {selectedInstance?.status === "connected" && <Button onClick={handleSaveConfig} disabled={isSaving}>
                {isSaving ? <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t("instances.saving")}
                  </> : t("instances.saveChanges")}
              </Button>}
            {selectedInstance?.status !== "connected" && connectionStep === "qr" && (
              <Button 
                variant={isQrExpired ? "default" : "outline"} 
                onClick={async () => {
                  try {
                    await triggerConnectionWebhook("qr", true);
                  } catch {
                    // Error handled
                  }
                }} 
                disabled={isConnecting}
              >
                {isConnecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t("instances.generateNewQR")}
              </Button>
            )}
            {selectedInstance?.status !== "connected" && connectionStep === "code" && (
              <Button 
                variant={isQrExpired ? "default" : "outline"} 
                onClick={async () => {
                  try {
                    await triggerConnectionWebhook("phone", true);
                  } catch {
                    // Error handled
                  }
                }} 
                disabled={isConnecting}
              >
                {isConnecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Gerar Novo Código
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Instance Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conectar WhatsApp</DialogTitle>
            <DialogDescription>
              {t("instances.connectNewInstance")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="instanceName">{t("instances.instanceName")}</Label>
              <Input id="instanceName" placeholder={t("instances.instanceNamePlaceholder")} value={newInstance.name} onChange={e => setNewInstance(prev => ({
              ...prev,
              name: e.target.value
            }))} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="provider">{t("instances.provider")}</Label>
              <Select value={newInstance.provider} onValueChange={value => setNewInstance(prev => ({
              ...prev,
              provider: value as Instance["provider"]
            }))}>
                <SelectTrigger>
                  <SelectValue placeholder={t("instances.selectProvider")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="WAHA">WAHA</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
                <Label htmlFor="newPhoneNumber">
                  {t("instances.phoneNumber")}
                  <span className="text-muted-foreground ml-1 text-xs">
                    ({t("instances.optional")})
                  </span>
                </Label>
                <Input id="newPhoneNumber" placeholder="+55 (11) 99999-9999" value={newInstance.phoneNumber} onChange={e => setNewInstance(prev => ({
              ...prev,
              phoneNumber: formatPhoneNumber(e.target.value)
            }))} />
                <p className="text-xs text-muted-foreground">
                  {t("instances.phoneNumberHint")}
                </p>
              </div>
            <div className="space-y-2">
              <Label>{t("instances.function")}</Label>
              <Select value={newInstance.function} onValueChange={(value: InstanceFunction) => setNewInstance(prev => ({
              ...prev,
              function: value
            }))}>
                <SelectTrigger>
                  <SelectValue placeholder={t("instances.selectFunction")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dispatcher">
                    <div className="flex items-center gap-2">
                      <Radio className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionDispatcher")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionDispatcherDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="admin">
                    <div className="flex items-center gap-2">
                      <Shield className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionAdmin")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionAdminDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="spy">
                    <div className="flex items-center gap-2">
                      <Eye className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionSpy")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionSpyDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="funnel">
                    <div className="flex items-center gap-2">
                      <GitBranch className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionFunnel")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionFunnelDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleAddInstance} disabled={isSaving}>
              {isSaving ? <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t("instances.adding")}
                </> : <>
                  <Plus className="mr-2 h-4 w-4" />
                  {t("instances.addInstance")}
                </>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Instance Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("instances.editInstance")}</DialogTitle>
            <DialogDescription>
              {t("instances.editInstanceDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="editInstanceName">{t("instances.instanceName")}</Label>
              <Input id="editInstanceName" placeholder={t("instances.instanceNamePlaceholder")} value={editInstance?.name || ""} onChange={e => setEditInstance(prev => prev ? {
              ...prev,
              name: e.target.value
            } : null)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="editProvider">{t("instances.provider")}</Label>
              <Select value={editInstance?.provider || "WAHA"} onValueChange={value => setEditInstance(prev => prev ? {
              ...prev,
              provider: value as Instance["provider"]
            } : null)}>
                <SelectTrigger>
                  <SelectValue placeholder={t("instances.selectProvider")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="WAHA">WAHA</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
                <Label htmlFor="editPhoneNumber">
                  {t("instances.phoneNumber")} ({t("instances.optional")})
                </Label>
                <Input id="editPhoneNumber" placeholder="+55 (11) 99999-9999" value={editInstance?.phoneNumber || ""} onChange={e => setEditInstance(prev => prev ? {
              ...prev,
              phoneNumber: formatPhoneNumber(e.target.value)
            } : null)} />
                <p className="text-xs text-muted-foreground">{t("instances.phoneNumberHint")}</p>
              </div>
            <div className="space-y-2">
              <Label>{t("instances.function")}</Label>
              <Select value={editInstance?.function || "dispatcher"} onValueChange={(value: InstanceFunction) => setEditInstance(prev => prev ? {
              ...prev,
              function: value
            } : null)}>
                <SelectTrigger>
                  <SelectValue placeholder={t("instances.selectFunction")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dispatcher">
                    <div className="flex items-center gap-2">
                      <Radio className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionDispatcher")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionDispatcherDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="admin">
                    <div className="flex items-center gap-2">
                      <Shield className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionAdmin")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionAdminDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="spy">
                    <div className="flex items-center gap-2">
                      <Eye className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionSpy")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionSpyDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                  <SelectItem value="funnel">
                    <div className="flex items-center gap-2">
                      <GitBranch className="h-4 w-4" />
                      <div>
                        <span className="font-medium">{t("instances.functionFunnel")}</span>
                        <span className="text-muted-foreground ml-2 text-xs">{t("instances.functionFunnelDesc")}</span>
                      </div>
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEditDialog(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSaveEdit} disabled={isSaving}>
              {isSaving ? <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t("instances.saving")}
                </> : t("instances.saveChanges")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Disconnect/Unlink Confirmation Dialog */}
      <AlertDialog open={showDisconnectDialog} onOpenChange={setShowDisconnectDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desconectar Instância?</AlertDialogTitle>
            <AlertDialogDescription>
              Isso irá desconectar o WhatsApp e excluir a sessão do servidor. Para voltar a usar, será preciso ler um novo QR Code.
              As campanhas e fluxos continuarão existindo, mas não poderão realizar disparos por esta instância até que ela seja conectada novamente.
              {instanceToDisconnect && <span className="block mt-2 font-medium text-foreground">
                  {instanceToDisconnect.name} (ID: {instanceToDisconnect.idInstance})
                </span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setInstanceToDisconnect(null)}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleDisconnectInstance} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Desconectar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("instances.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("instances.deleteConfirmDescription")}
              {instanceToDelete && <span className="block mt-2 font-medium text-foreground">
                  {instanceToDelete.name} ({instanceToDelete.provider})
                </span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setInstanceToDelete(null)}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteInstance} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>;
}