import { useState, useEffect } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { LocalNode } from "@/components/sequences/shared-types";
import { NodeEditorHeader } from "./NodeEditorHeader";
import { NodeParametersPanel } from "./NodeParametersPanel";
import { normalizeDelayConfig } from "@/lib/workflows/delay";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { toCanonicalPayload } from "@/lib/workflows/canonicalPayload";
import { WebhookFieldMappings } from "@/components/group-campaigns/sequences/WebhookFieldMappings";
import { FieldMappingEditor } from "@/components/workflows/nodes/field-mapping/FieldMappingEditor";
import { Play, Clock, UserPlus } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { TriggerTypeSelector } from "@/components/sequences/triggers/TriggerTypeSelector";
import { ScheduledTriggerConfig } from "@/components/sequences/triggers/configs/ScheduledTriggerConfig";
import { GroupEventTriggerConfig } from "@/components/sequences/triggers/configs/GroupEventTriggerConfig";
import { PipelineChangedTriggerConfig } from "@/components/sequences/triggers/configs/PipelineChangedTriggerConfig";
import { getTriggerDefinition } from "@/components/sequences/triggers/triggerDefinitions";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface NodeEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodeId: string | null;
  nodes: LocalNode[];
  connections: any[];
  onUpdateNodeConfig: (nodeId: string, config: Record<string, unknown>) => void;
  onSaveWorkflow: () => void;
  isSavingWorkflow: boolean;
  isUnsavedWorkflow: boolean;
  mode: "group" | "dispatch";
  isGroup?: boolean;
  sequenceId: string;
  campaignId?: string;
  onManualSendNode?: (node: LocalNode) => Promise<void>;
  activeTriggerId?: string;
  onDeleteConnection?: (sourceNodeId: string, conditionPath: string) => void;
  topOffset?: number;
}

export function NodeEditorModal({
  isOpen,
  onClose,
  nodeId,
  nodes,
  connections,
  onUpdateNodeConfig,
  onSaveWorkflow,
  isSavingWorkflow,
  isUnsavedWorkflow,
  mode,
  isGroup = false,
  sequenceId,
  campaignId,
  onManualSendNode,
  activeTriggerId,
  onDeleteConnection,
  topOffset = 0,
}: NodeEditorModalProps) {
  const [currentNodeId, setCurrentNodeId] = useState<string | null>(nodeId);
  const node = nodes.find((n) => n.id === currentNodeId);
  
  const activeTrigger = node?.nodeType === "trigger" && node.config.triggers 
    ? ((node.config.triggers as any[]).find(t => t.id === activeTriggerId) || (node.config.triggers as any[])[0])
    : null;

  const activeMapping = node?.nodeType === "field_op" && node.config.mappings
    ? ((node.config.mappings as any[]).find(m => m.id === activeTriggerId) || (node.config.mappings as any[])[0])
    : null;

  const [latestPayload, setLatestPayload] = useState<any>(null);

  useEffect(() => {
    if (isOpen && sequenceId) {
      const fetchLatestPayload = async () => {
        try {
          const { data, error } = await supabase
            .from("workflow_executions")
            .select("trigger_payload")
            .eq("sequence_id", sequenceId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
            
          if (!error && data?.trigger_payload) {
            const payload = data.trigger_payload;
            setLatestPayload(toCanonicalPayload(payload));
          } else {
            setLatestPayload(null);
          }
        } catch (e) {
          console.error("Failed to fetch latest payload:", e);
        }
      };
      fetchLatestPayload();
    }
  }, [isOpen, sequenceId]);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [localConfig, setLocalConfig] = useState<Record<string, unknown>>({});
  const [lastLoadedNodeId, setLastLoadedNodeId] = useState<string | null>(null);
  const [lastLoadedSubId, setLastLoadedSubId] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  const [simulatedData, setSimulatedData] = useState<Record<string, { input: any; output: any; status: "success" | "error" | "not_run"; error?: string }>>({});
  const [mockData] = useState<any>({
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    query_params: {
      source: "facebook_ads",
    },
    body: {
      nome: "Estevão Dutra",
      phone: "5512983195531",
      email: "contato@estevao.com",
      valor: "150.00",
      produto: "Curso N8N Avançado",
    },
    received_at: new Date().toISOString(),
    raw: {}
  });
  const [isSimulating, setIsSimulating] = useState(false);
  const [showExitConfirm, setShowExitConfirm] = useState(false);



  const handleRequestClose = () => {
    if (hasUnsavedChanges) {
      handleSave();
    } else {
      onClose();
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      handleRequestClose();
    }
  };

  const handleDiscardAndClose = () => {
    setShowExitConfirm(false);
    onClose();
  };

  const handleSave = () => {
    if (!currentNodeId) return;

    if (node?.nodeType === "trigger" && activeTrigger) {
      if (activeTrigger.type === "instagram_comment") {
        const errors = getTriggerDefinition(activeTrigger.type)?.validate(localConfig) ?? [];
        if (errors.length > 0) {
          toast.error(errors.join(" "));
          return;
        }
      }
      const currentTriggers = (node.config.triggers as any[]) || [];
      const updatedTriggers = currentTriggers.map(t => 
        t.id === activeTrigger.id ? { ...t, config: localConfig } : t
      );
      onUpdateNodeConfig(currentNodeId, { ...node.config, triggers: updatedTriggers });
    } else if (node?.nodeType === "field_op" && activeMapping) {
      const currentMappings = (node.config.mappings as any[]) || [];
      const updatedMappings = currentMappings.map(m => 
        m.id === activeMapping.id ? { ...m, ...localConfig, id: m.id } : m
      );
      onUpdateNodeConfig(currentNodeId, { ...node.config, mappings: updatedMappings });
    } else {
      onUpdateNodeConfig(currentNodeId, localConfig);
    }
    
    setHasUnsavedChanges(false);
    onClose();
  };

  const handleSaveAndClose = async () => {
    await onSaveWorkflow();
    setShowExitConfirm(false);
    onClose();
  };

  const handleCancelExit = () => {
    setShowExitConfirm(false);
  };

  const [isSendingManual, setIsSendingManual] = useState(false);

  const handleManualSend = async () => {
    if (!onManualSendNode || !node) return;
    setIsSendingManual(true);
    try {
      await onManualSendNode(node);
    } catch (error) {
      console.error(error);
    } finally {
      setIsSendingManual(false);
    }
  };

  useEffect(() => {
    if (nodeId) setCurrentNodeId(nodeId);
  }, [nodeId]);

  useEffect(() => {
    if (isOpen && node) {
      const isNewNode = currentNodeId !== lastLoadedNodeId;
      const isNewSub = (activeTriggerId || null) !== lastLoadedSubId;
      const isNewlyOpened = !wasOpen && isOpen;

      if (isNewNode || isNewSub || isNewlyOpened) {
        if (node.nodeType === "trigger" && activeTrigger) {
          setLocalConfig(activeTrigger.config || {});
        } else if (node.nodeType === "field_op" && activeMapping) {
          setLocalConfig(activeMapping || {});
        } else {
          setLocalConfig(node.config || {});
        }
        setHasUnsavedChanges(false);
        setLastLoadedNodeId(currentNodeId);
        setLastLoadedSubId(activeTriggerId || null);
        setWasOpen(true);
      }
    } else if (!isOpen) {
      setWasOpen(false);
      setLastLoadedNodeId(null);
      setLastLoadedSubId(null);
    }
  }, [isOpen, node, activeTrigger, activeMapping, currentNodeId, activeTriggerId, lastLoadedNodeId, lastLoadedSubId, wasOpen]);

  if (!isOpen || !currentNodeId || !node) return null;

  const prevConnections = connections.filter((c) => c.to === currentNodeId);
  const prevNodes = nodes.filter((n) => prevConnections.some((c) => c.from === n.id));

  const nextConnections = connections.filter((c) => c.from === currentNodeId);
  const nextNodes = nodes.filter((n) => nextConnections.some((c) => c.to === n.id));

  const getPrecedingPath = (targetId: string): LocalNode[] => {
    const path: LocalNode[] = [];
    let currentId = targetId;
    const visited = new Set<string>();

    while (currentId) {
      if (visited.has(currentId)) break;
      visited.add(currentId);
      
      const n = nodes.find((x) => x.id === currentId);
      if (n) {
        path.unshift(n);
      }

      const conn = connections.find((c) => c.to === currentId);
      currentId = conn ? conn.from : "";
    }
    return path;
  };

  const getValueFromPath = (obj: any, path: string): any => {
    if (!obj || !path) return undefined;
    const parts = path.split(".");
    let current = obj;
    for (const part of parts) {
      if (current === null || current === undefined) return undefined;
      current = current[part];
    }
    return current;
  };

  const runNodeSimulation = (targetNode: LocalNode, inputContext: any): any => {
    const type = targetNode.nodeType;
    const config = targetNode.config || {};

    if (type === "trigger" || type === "webhook") {
      const triggerNode = nodes.find(n => n.nodeType === "trigger");
      const webhookTrigger = (triggerNode?.config?.triggers as any[])?.find(t => t.type === "webhook") || (triggerNode?.config?.triggers as any[])?.[0];
      const triggerConfig = webhookTrigger?.config || (triggerNode?.config?.triggerConfig as Record<string, any> || {});
      const activeRef = triggerConfig?.referencePayload;
      const basePayload = toCanonicalPayload(activeRef || mockData);
      
      return {
        webhook: basePayload,
        lead: {
          name: basePayload.body?.nome || basePayload.body?.name || "",
          phone: basePayload.body?.phone || "",
          email: basePayload.body?.email || "",
          custom_fields: {},
        },
        deal: {},
        variables: {},
      };
    }
    if (type === "status") {
      const statusType = (config.statusType as string) || "text";
      return {
        status: "queued",
        type: statusType,
        instance_id: config.instanceId || "fallback-instance",
        media_url: config.url || null,
        caption: config.caption || null,
      };
    }

    if (type === "delay") {
      const normalized = normalizeDelayConfig(config);
      return {
        ...inputContext,
        delay: {
          delayMs: normalized.delayMs,
          value: normalized.value,
          unit: normalized.unit,
          status: "simulated_wait"
        }
      };
    }

    const outputContext = JSON.parse(JSON.stringify(inputContext || {
      webhook: {},
      lead: { name: "", phone: "", email: "", custom_fields: {} },
      deal: {},
      variables: {},
    }));

    if (type === "field_op" || type === "mapping") {
      const mappings = (config.mappings as any[]) || [];
      const payload = outputContext.webhook?.body || {};

      for (const map of mappings) {
        const val = getValueFromPath(payload, map.sourceField);
        if (val !== undefined && val !== null) {
          const targetType = map.targetType || "lead";
          const targetField = map.targetField || "";
          
          let transformedVal = String(val);
          if (map.transform === "uppercase") transformedVal = transformedVal.toUpperCase();
          if (map.transform === "lowercase") transformedVal = transformedVal.toLowerCase();
          if (map.transform === "trim") transformedVal = transformedVal.trim();
          if (map.transform === "capitalize") {
            transformedVal = transformedVal.charAt(0).toUpperCase() + transformedVal.slice(1);
          }

          if (targetType === "lead") {
            if (["name", "phone", "email", "company_name", "document", "source"].includes(targetField)) {
              outputContext.lead[targetField] = transformedVal;
            } else {
              if (!outputContext.lead.custom_fields) outputContext.lead.custom_fields = {};
              outputContext.lead.custom_fields[targetField] = transformedVal;
            }
          } else if (targetType === "deal") {
            outputContext.deal[targetField] = transformedVal;
          } else if (targetType === "variable") {
            if (!outputContext.variables) outputContext.variables = {};
            outputContext.variables[targetField] = transformedVal;
          }
        }
      }
      return outputContext;
    }

    if (type === "message" || type === "whatsapp" || type === "content") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const messages = (config.messages as any[]) || [];
      if (messages.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const simulatedMessages: any[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const simulatedDelays: any[] = [];
        
        for (const msg of messages) {
          if (msg.type === "delay") {
            const normalized = normalizeDelayConfig(msg);
            simulatedDelays.push({
              delayMs: normalized.delayMs,
              value: normalized.value,
              unit: normalized.unit,
              status: "simulated_wait"
            });
          } else {
            let msgContent = msg.content || "";
            const lead = outputContext.lead || {};
            const variables = outputContext.variables || {};
            
            msgContent = msgContent.replace(/\{\{lead\.name\}\}/gi, lead.name || "");
            msgContent = msgContent.replace(/\{\{lead\.phone\}\}/gi, lead.phone || "");
            msgContent = msgContent.replace(/\{\{lead\.email\}\}/gi, lead.email || "");
            msgContent = msgContent.replace(/\{\{([^}]+)\}\}/g, (match: string, p1: string) => {
              if (p1.startsWith("lead.")) {
                const field = p1.substring(5);
                return lead[field] || lead.custom_fields?.[field] || match;
              }
              return variables[p1] || match;
            });
            
            simulatedMessages.push({
              type: msg.type,
              content: msgContent,
              url: msg.url || null,
              caption: msg.caption || null,
              status: "simulated_sent"
            });
          }
        }
        
        const returnContext = { ...outputContext };
        if (simulatedMessages.length > 0) {
          returnContext.sent_messages = simulatedMessages;
        }
        if (simulatedDelays.length > 0) {
          returnContext.delay = simulatedDelays[simulatedDelays.length - 1];
        }
        return returnContext;
      }

      let content = (config.content as string) || "";
      const lead = outputContext.lead || {};
      const variables = outputContext.variables || {};

      content = content.replace(/\{\{lead\.name\}\}/gi, lead.name || "");
      content = content.replace(/\{\{lead\.phone\}\}/gi, lead.phone || "");
      content = content.replace(/\{\{lead\.email\}\}/gi, lead.email || "");
      content = content.replace(/\{\{([^}]+)\}\}/g, (match, p1) => {
        if (p1.startsWith("lead.")) {
          const field = p1.substring(5);
          return lead[field] || lead.custom_fields?.[field] || match;
        }
        return variables[p1] || match;
      });

      return {
        ...outputContext,
        sent_message: {
          recipient: lead.phone || "group",
          text: content,
          status: "simulated_sent",
          timestamp: new Date().toISOString(),
        }
      };
    }

    if (type === "condition") {
      const field = (config.field as string) || "";
      const operator = (config.operator as string) || "equals";
      const value = (config.value as string) || "";

      let actualVal = "";
      if (field.startsWith("lead.")) {
        const sub = field.substring(5);
        actualVal = outputContext.lead?.[sub] || outputContext.lead?.custom_fields?.[sub] || "";
      } else if (field.startsWith("variable.")) {
        const sub = field.substring(9);
        actualVal = outputContext.variables?.[sub] || "";
      } else {
        actualVal = getValueFromPath(outputContext.webhook?.body, field) || "";
      }

      let match = false;
      if (operator === "equals") match = String(actualVal) === String(value);
      if (operator === "not_equals") match = String(actualVal) !== String(value);
      if (operator === "contains") match = String(actualVal).includes(value);

      return {
        ...outputContext,
        condition_evaluated: {
          field,
          operator,
          expected: value,
          actual: actualVal,
          branch_taken: match ? "True" : "False",
        }
      };
    }

    return outputContext;
  };

  const handleRunPrevious = () => {
    setIsSimulating(true);
    const precedingPath = getPrecedingPath(currentNodeId);
    let currentContext = null;

    try {
      const nextSimulated = { ...simulatedData };
      for (let i = 0; i < precedingPath.length - 1; i++) {
        const stepNode = precedingPath[i];
        const stepInput = currentContext;
        const stepOutput = runNodeSimulation(stepNode, stepInput);
        
        nextSimulated[stepNode.id] = {
          input: stepInput,
          output: stepOutput,
          status: "success",
        };
        currentContext = stepOutput;
      }

      setSimulatedData(nextSimulated);
      toast.success("Nodes anteriores executados com sucesso!");
    } catch (err: any) {
      console.error(err);
      toast.error(`Falha ao simular nós anteriores: ${err.message}`);
    } finally {
      setIsSimulating(false);
    }
  };

  const handleRunStep = () => {
    setIsSimulating(true);
    try {
      const precedingPath = getPrecedingPath(currentNodeId);
      let stepInput = null;
      if (precedingPath.length > 1) {
        const prevNodeId = precedingPath[precedingPath.length - 2].id;
        stepInput = simulatedData[prevNodeId]?.output || null;
      }

      if (hasIncomingConnections && !stepInput) {
        toast.warning("Faltam dados de entrada. Execute as etapas anteriores primeiro.");
        setIsSimulating(false);
        return;
      }

      const stepOutput = runNodeSimulation(node, stepInput);
      setSimulatedData((prev) => ({
        ...prev,
        [currentNodeId]: {
          input: stepInput,
          output: stepOutput,
          status: "success",
        },
      }));
      toast.success("Esta etapa foi executada com sucesso!");
    } catch (err: any) {
      console.error(err);
      setSimulatedData((prev) => ({
        ...prev,
        [currentNodeId]: {
          input: null,
          output: null,
          status: "error",
          error: err.message,
        },
      }));
      toast.error(`Erro ao executar etapa: ${err.message}`);
    } finally {
      setIsSimulating(false);
    }
  };

  const handleUpdateConfig = (updates: Record<string, unknown>) => {
    setLocalConfig(updates);
    setHasUnsavedChanges(true);
  };

  const handleNavigate = (targetId: string) => {
    setCurrentNodeId(targetId);
  };

  const incomingConnections = connections.filter((c) => c.target_node_id === currentNodeId || c.to === currentNodeId);
  const hasIncomingConnections = incomingConnections.length > 0;

  return (
    <>
      <Sheet open={isOpen} onOpenChange={handleOpenChange}>
        <SheetContent 
          side="left"
          hideOverlay={true}
          style={{ top: topOffset, height: `calc(100dvh - ${topOffset}px)` }}
          className="w-full sm:max-w-[450px] p-0 gap-0 flex flex-col border-r bg-white shadow-2xl transition-transform duration-300 outline-none [&>button]:hidden z-[100]"
          onPointerDownOutside={(e) => {
            e.preventDefault();
            handleRequestClose();
          }}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            handleRequestClose();
          }}
        >
          <NodeEditorHeader
            node={node}
            previousNodes={prevNodes}
            nextNodes={nextNodes}
            onNavigate={handleNavigate}
            onRunStep={handleRunStep}
            onRunPrevious={handleRunPrevious}
            onClose={handleRequestClose}
            onSave={handleSave}
            isSaving={isSavingWorkflow}
            isUnsaved={hasUnsavedChanges}
            isSimulating={isSimulating}
          />

          {node.nodeType === "trigger" ? (
            <div className="flex-1 flex justify-center overflow-y-auto px-6 py-6 bg-slate-50/30">
              <div className="w-full max-w-3xl bg-white border border-slate-200 rounded-2xl p-6 shadow-sm flex flex-col">
                <div className="pb-4 mb-4 border-b shrink-0 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
                    ⚡ {activeTrigger?.type === "member_leave"
                      ? "Gatilho: Membro sair do grupo"
                      : activeTrigger?.type === "member_join"
                      ? "Gatilho: Membro entrar no grupo"
                      : activeTrigger?.type === "webhook"
                      ? "Gatilho: Webhook (HTTP)"
                      : activeTrigger?.type === "scheduled"
                      ? "Gatilho: Agendado"
                      : activeTrigger?.type === "manual"
                      ? "Gatilho: Execução manual"
                      : `Gatilho: ${activeTrigger?.type || "Início"}`}
                  </h2>
                  {activeTrigger?.dataSource && (
                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                      {activeTrigger.dataSource}
                    </span>
                  )}
                </div>

                <div className="space-y-6 pb-4">
                  {(() => {
                    const triggerType = activeTrigger?.type || localConfig.triggerType || "webhook";
                    const triggerConfig = localConfig;

                    const handleTriggerConfigChange = (newConfig: any) => {
                      setLocalConfig(newConfig);
                      setHasUnsavedChanges(true);
                    };

                    const selectorValue = triggerType === "scheduled_recurring" || triggerType === "scheduled_once" ? "scheduled" : triggerType;
                    const webhookUrl = sequenceId
                      ? `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/trigger-sequence/${sequenceId}`
                      : "";

                    return (
                      <div className="space-y-6 pb-4">
                        <div className="text-[10px] text-muted-foreground mb-2">
                          Configuração do gatilho
                        </div>

                        {selectorValue === "instagram_comment" && (
                          <div className="space-y-4 rounded-xl border p-4">
                            <label className="block space-y-1">
                              <span>ID da conta do Instagram</span>
                              <Input
                                inputMode="numeric"
                                value={String(triggerConfig.instagramAccountId ?? "")}
                                onChange={(event) => handleTriggerConfigChange({ ...triggerConfig, instagramAccountId: event.target.value })}
                              />
                            </label>
                            <label className="block space-y-1">
                              <span>ID da publicação</span>
                              <Input
                                inputMode="numeric"
                                value={String(triggerConfig.mediaId ?? "")}
                                onChange={(event) => handleTriggerConfigChange({ ...triggerConfig, mediaId: event.target.value })}
                              />
                            </label>
                            <label className="block space-y-1">
                              <span>Palavra-chave (opcional)</span>
                              <Input
                                placeholder="Ex.: QUERO"
                                value={String(triggerConfig.keyword ?? "")}
                                onChange={(event) => handleTriggerConfigChange({ ...triggerConfig, keyword: event.target.value })}
                              />
                            </label>
                            <p className="text-xs text-muted-foreground">
                              Com palavra-chave, o texto completo do comentário deve corresponder, independentemente de maiúsculas. O disparo automático depende da integração do webhook com o workflow.
                            </p>
                          </div>
                        )}

                        {selectorValue === "webhook" && (
                          <WebhookFieldMappings
                            triggerConfig={triggerConfig}
                            onTriggerConfigChange={handleTriggerConfigChange}
                            webhookUrl={webhookUrl}
                          />
                        )}

                        {(selectorValue === "member_join" || selectorValue === "member_leave") && (
                          <GroupEventTriggerConfig
                            config={triggerConfig}
                            onChange={handleTriggerConfigChange}
                          />
                        )}

                        {selectorValue === "keyword" && (
                          <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 space-y-4">
                            <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Configuração de Palavra-chave</h3>
                            <div className="space-y-3">
                              <div className="space-y-1.5">
                                <label className="text-[11px] font-semibold text-slate-600">Palavra-chave</label>
                                <Input
                                  placeholder="Ex: Quero saber mais sobre a Parceria de Revenda"
                                  value={(triggerConfig.keyword as string) || ""}
                                  onChange={(e) => handleTriggerConfigChange({ ...triggerConfig, keyword: e.target.value })}
                                  className="rounded-xl h-9 bg-white"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <label className="text-[11px] font-semibold text-slate-600">Tipo de correspondência</label>
                                <Select
                                  value={(triggerConfig.matchType as string) || "contains"}
                                  onValueChange={(val) => handleTriggerConfigChange({ ...triggerConfig, matchType: val })}
                                >
                                  <SelectTrigger className="bg-white rounded-xl h-9">
                                    <SelectValue placeholder="Selecione o tipo" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="contains">Contém (Recomendado para links e mensagens livres)</SelectItem>
                                    <SelectItem value="starts_with">Começa com</SelectItem>
                                    <SelectItem value="exact">Exatamente igual</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                          </div>
                        )}

                        {(selectorValue === "first_message" || selectorValue === "message_received") && (
                          <div className="p-4 rounded-xl border border-teal-200/80 bg-teal-50/40 space-y-2">
                            <h3 className="text-xs font-bold text-teal-800 uppercase tracking-wider">
                              {selectorValue === "first_message" ? "Primeira Mensagem do Lead" : "Mensagem Recebida"}
                            </h3>
                            <p className="text-xs text-teal-700/80 leading-relaxed">
                              {selectorValue === "first_message"
                                ? "Este fluxo iniciará automaticamente assim que um novo lead enviar sua primeira mensagem pelo WhatsApp."
                                : "Este fluxo iniciará automaticamente quando o lead enviar uma mensagem pelo WhatsApp."}
                            </p>
                          </div>
                        )}

                        {selectorValue === "scheduled" && (
                          <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 space-y-4">
                            <ScheduledTriggerConfig
                              config={triggerConfig}
                              onChange={handleTriggerConfigChange}
                            />
                          </div>
                        )}

                        {(selectorValue === "pipeline_changed" || selectorValue === "deal_created" || selectorValue === "deal_moved") && (
                          <PipelineChangedTriggerConfig
                            config={triggerConfig}
                            onChange={handleTriggerConfigChange}
                          />
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          ) : node.nodeType === "field_op" ? (
            <div className="flex-1 flex flex-col overflow-hidden bg-white">
              {(() => {
                const triggerNode = nodes?.find(n => n.nodeType === "trigger");
                const webhookTrigger = (triggerNode?.config?.triggers as any[])?.find(t => t.type === "webhook") || (triggerNode?.config?.triggers as any[])?.[0];
                const triggerConfig = webhookTrigger?.config || (triggerNode?.config?.triggerConfig as Record<string, any> | undefined);
                const activeRef = triggerConfig?.referencePayload;
                const referencePayload = activeRef ? toCanonicalPayload(activeRef) : null;
                const finalPayload = latestPayload || referencePayload;
                
                const handleMappingChange = (updatedMapping: any) => {
                  setLocalConfig(updatedMapping);
                  setHasUnsavedChanges(true);
                  // Update the mapping array directly in the node config state if we want to save it later
                  const currentMappings = (node.config.mappings as any[]) || [];
                  const newMappings = currentMappings.map(m => m.id === activeTriggerId ? { ...m, ...updatedMapping, id: m.id } : m);
                  onUpdateNodeConfig(node.id, { ...node.config, mappings: newMappings });
                };

                return (
                  <FieldMappingEditor
                    mapping={localConfig}
                    onChange={handleMappingChange}
                    referencePayload={finalPayload}
                  />
                );
              })()}
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto p-6 bg-slate-50/30">
              {(() => {
                const triggerNode = nodes?.find(n => n.nodeType === "trigger" || n.nodeType === "webhook");
                const webhookTrigger = (triggerNode?.config?.triggers as any[])?.find(t => t.type === "webhook") || (triggerNode?.config?.triggers as any[])?.[0];
                const triggerConfig = webhookTrigger?.config || (triggerNode?.config?.triggerConfig as Record<string, any> | undefined);
                const activeRef = triggerConfig?.referencePayload || (triggerNode?.config as any)?.referencePayload;
                const referencePayload = activeRef ? toCanonicalPayload(activeRef) : null;
                const finalPayload = latestPayload || referencePayload;

                return (
                  <NodeParametersPanel
                    node={{ ...node, config: localConfig }}
                    onUpdate={handleUpdateConfig}
                    mode={mode}
                    isGroup={isGroup}
                    nodes={nodes}
                    connections={connections}
                    onDeleteConnection={onDeleteConnection}
                    onManualSend={handleManualSend}
                    isSendingManual={isSendingManual}
                    sequenceId={sequenceId}
                    referencePayload={finalPayload}
                  />
                );
              })()}
            </div>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={showExitConfirm} onOpenChange={setShowExitConfirm}>
        <AlertDialogContent className="max-w-[400px] rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-sm font-bold text-slate-800">
              Alterações não salvas
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-muted-foreground">
              Você possui alterações não salvas no workflow. Deseja salvar antes de sair ou descartar as alterações?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex flex-col gap-1.5 sm:flex-row">
            <AlertDialogCancel onClick={handleCancelExit} className="text-xs rounded-xl h-8">
              Continuar editando
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDiscardAndClose}
              className="text-xs rounded-xl h-8 bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Descartar
            </AlertDialogAction>
            <AlertDialogAction
              onClick={handleSaveAndClose}
              className="text-xs rounded-xl h-8 bg-[#8A3CFF] text-white hover:bg-[#8A3CFF]/90"
            >
              Salvar e sair
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
