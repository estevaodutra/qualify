import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, ReactNode, Fragment } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { LocalNode, LocalConnection, NodeCategory, RandomizerBranch, TriggerItem, normalizePollOptions } from "./shared-types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { SequenceVersionsDialog } from "./SequenceVersionsDialog";
import { WorkflowWhatsAppPreviewModal } from "./WorkflowWhatsAppPreviewModal";
import { useSaveSequenceVersion } from "@/hooks/useSequences";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  AlertTriangle, ArrowLeft, Save, Play, Pause, Trash2, ZoomIn, ZoomOut, Maximize, LayoutGrid,
  Loader2, Info, GitBranch, Copy, PenLine, History, Sliders, ArrowRight, Plus, MessageSquare, Settings, Clock,
  ChevronUp, ChevronDown, PhoneCall, Filter, Briefcase, User, Smartphone
} from "lucide-react";
import { debounce } from "lodash";
import { useToast } from "@/hooks/use-toast";
import { WorkflowSettingsModal } from "./WorkflowSettingsModal";
import { NodeEditorModal } from "../workflows/node-editor/NodeEditorModal";
import { cn } from "@/lib/utils";
import { ExecutionsPanel } from "./executions/ExecutionsPanel";
import { NodePalettePopover, NODE_PALETTE_DND_MIME } from "./NodePalettePopover";
import { FloatingNodePicker } from "./FloatingNodePicker";
import { buildTriggerSummary } from "./triggers/TriggerSummary";
import { useQuery } from "@tanstack/react-query";
import { validateWorkflow, type WorkflowIssue } from "@/lib/workflows/validateWorkflow";
import { fetchWorkflowReferences } from "@/lib/workflows/fetchWorkflowReferences";
import { WorkflowIssuesButton } from "./WorkflowIssuesButton";
import { getNodeVisual, toNodeCategories, isActionSubType } from "./nodeDefinitions";
import { formatDelayLabel, normalizeDelayConfig } from "@/lib/workflows/delay";
import { TriggerTypeSelector } from "./triggers/TriggerTypeSelector";
import { getTriggerDefinition } from "./triggers/triggerDefinitions";
import { getConditionOutputs, getConditionDefinition } from "./conditions/conditionRegistry";
import { getActionDefinition } from "./actions/actionRegistry";
import { WorkflowAudioPlayer } from "./WorkflowAudioPlayer";

export interface UnifiedSequenceBuilderProps {
  sequenceName: string;
  isActive: boolean;
  sequenceId: string;
  campaignId?: string;
  nodeCategories: NodeCategory[];
  getDefaultConfig: (nodeType: string) => Record<string, unknown>;
  getNodePreview?: (node: LocalNode) => string;
  renderConfigPanel: (
    node: LocalNode,
    onUpdate: (config: Record<string, unknown>) => void,
    onClose: () => void,
    onManualSend?: () => void,
    isSendingManual?: boolean,
    isGroup?: boolean,
    nodes?: LocalNode[]
  ) => ReactNode;
  onSave: (
    name: string, 
    nodes: LocalNode[], 
    connections: { sourceNodeId: string; targetNodeId: string; conditionPath?: string }[],
    workflowConfig: Record<string, unknown>
  ) => Promise<void>;
  onToggleActive: () => Promise<void>;
  onManualSendNode?: (node: LocalNode) => Promise<void>;
  onBack: () => void;
  initialNodes: LocalNode[];
  initialConnections: LocalConnection[];
  isSaving: boolean;
  isLoading?: boolean;
  workflowConfig?: Record<string, unknown>;
}

const RANDOMIZER_PORT_BASE_Y = 76;
const RANDOMIZER_PORT_SPACING = 30;

function getSortedRandomizerBranches(node: LocalNode): RandomizerBranch[] {
  return ((node.config.branches as RandomizerBranch[] | undefined) || [])
    .slice()
    .sort((a, b) => a.position - b.position);
}

export function UnifiedSequenceBuilder({
  sequenceName: initialName,
  isActive,
  sequenceId,
  campaignId,
  nodeCategories,
  getDefaultConfig,
  renderConfigPanel,
  onSave,
  onToggleActive,
  onManualSendNode,
  onBack,
  initialNodes,
  initialConnections,
  isSaving,
  isLoading = false,
  workflowConfig: initialWorkflowConfig = {}
}: UnifiedSequenceBuilderProps) {
  const { toast } = useToast();
  const { activeCompanyId } = useCompany();
  const { saveVersion, isSavingVersion } = useSaveSequenceVersion(sequenceId);
  const [localNodes, setLocalNodes] = useState<LocalNode[]>([]);
  const [localConnections, setLocalConnections] = useState<LocalConnection[]>([]);
  // Última versão de blocos/ligações, para que salvar um não grave a versão velha do outro
  // (apagar um bloco salvava as ligações novas com a lista antiga de blocos).
  const latestNodesRef = useRef<LocalNode[]>([]);
  const latestConnectionsRef = useRef<LocalConnection[]>([]);
  latestNodesRef.current = localNodes;
  latestConnectionsRef.current = localConnections;
  const [localWorkflowConfig, setLocalWorkflowConfig] = useState<Record<string, unknown>>(initialWorkflowConfig);
  const [sequenceName, setSequenceName] = useState(initialName);
  const [dealDestinationNames, setDealDestinationNames] = useState<{
    pipelines: Record<string, string>;
    stages: Record<string, string>;
  }>({ pipelines: {}, stages: {} });

  const selectedDealDestinationIds = localNodes.reduce((ids, node) => {
    const actionType = (node.config.actionType as string) || node.nodeType;
    if (!["create_deal", "deal_create", "move_deal_stage", "move_deal", "deal_move"].includes(actionType)) return ids;
    const parameters = (node.config.parameters as Record<string, unknown>) || node.config;
    if (typeof parameters.pipelineId === "string" && parameters.pipelineId) ids.pipelines.add(parameters.pipelineId);
    if (typeof parameters.stageId === "string" && parameters.stageId) ids.stages.add(parameters.stageId);
    return ids;
  }, { pipelines: new Set<string>(), stages: new Set<string>() });
  const dealDestinationKey = JSON.stringify({
    pipelines: [...selectedDealDestinationIds.pipelines].sort(),
    stages: [...selectedDealDestinationIds.stages].sort(),
  });

  useEffect(() => {
    const { pipelines: pipelineIds, stages: stageIds } = JSON.parse(dealDestinationKey) as {
      pipelines: string[];
      stages: string[];
    };
    if (!activeCompanyId || (!pipelineIds.length && !stageIds.length)) {
      setDealDestinationNames({ pipelines: {}, stages: {} });
      return;
    }

    let cancelled = false;
    const loadNames = async () => {
      const [pipelinesResult, stagesResult] = await Promise.all([
        pipelineIds.length
          ? supabase.from("pipelines").select("id, name").eq("company_id", activeCompanyId).in("id", pipelineIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[] }),
        stageIds.length
          ? supabase.from("pipeline_stages").select("id, name").in("id", stageIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[] }),
      ]);
      if (cancelled) return;
      setDealDestinationNames({
        pipelines: Object.fromEntries((pipelinesResult.data || []).map((pipeline) => [pipeline.id, pipeline.name])),
        stages: Object.fromEntries((stagesResult.data || []).map((stage) => [stage.id, stage.name])),
      });
    };
    void loadNames();
    return () => { cancelled = true; };
  }, [activeCompanyId, dealDestinationKey]);

  useEffect(() => {
    if (initialWorkflowConfig && Object.keys(initialWorkflowConfig).length > 0) {
      setLocalWorkflowConfig(prev => ({
        ...initialWorkflowConfig,
        ...prev,
      }));
    }
  }, [initialWorkflowConfig]);
  
  // Canvas State (Pan & Zoom)
  const [panOffset, setPanOffset] = useState({ x: 80, y: 80 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  
  // Dragging nodes
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [nodeDragOffset, setNodeDragOffset] = useState({ x: 0, y: 0 });

  // Port connection coords reading from DOM
  const portCoordsRef = useRef<Record<string, {x: number, y: number}>>({});
  const [, setTick] = useState(0);

  useLayoutEffect(() => {
    const ports = document.querySelectorAll('[data-node-port="true"]');
    let changed = false;
    const newCoords = { ...portCoordsRef.current };

    ports.forEach(port => {
      const nodeId = port.getAttribute('data-node-id');
      const portId = port.getAttribute('data-port-id');
      if (!nodeId || !portId) return;

      const nodeEl = document.querySelector(`[data-node-wrapper="${nodeId}"]`);
      if (!nodeEl) return;

      const portRect = port.getBoundingClientRect();
      const nodeRect = nodeEl.getBoundingClientRect();

      const scale = zoom || 1;
      const offsetX = (portRect.left - nodeRect.left + portRect.width / 2) / scale;
      const offsetY = (portRect.top - nodeRect.top + portRect.height / 2) / scale;

      const key = `${nodeId}-${portId}`;
      const existing = newCoords[key];
      
      if (!existing || Math.abs(existing.x - offsetX) > 1 || Math.abs(existing.y - offsetY) > 1) {
        newCoords[key] = { x: offsetX, y: offsetY };
        changed = true;
      }
    });

    if (changed) {
      portCoordsRef.current = newCoords;
      setTick(t => t + 1);
    }
  }, [localNodes, zoom]);

  const getPortCoords = (nodeId: string, portId: string, fallbackX: number, fallbackY: number) => {
    const coords = portCoordsRef.current[`${nodeId}-${portId}`];
    return coords ? { x: coords.x, y: coords.y } : { x: fallbackX, y: fallbackY };
  };

  // Drawing a line in progress
  const [draggedLine, setDraggedLine] = useState<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  
  // Active Connection line state
  const [activePort, setActivePort] = useState<{
    nodeId: string;
    portType: "in" | "out";
    conditionPath?: string;
    x: number;
    y: number;
  } | null>(null);

  // Trigger Selector Modal State
  const [triggerSelectorOpen, setTriggerSelectorOpen] = useState(false);
  const [workflowSettingsOpen, setWorkflowSettingsOpen] = useState(false);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);

  const handleManualTriggerExecution = async (triggerId: string) => {
    try {
      toast({ title: "Gatilho Executado", description: "Disparando automação para teste." });
      
      const { error } = await supabase.functions.invoke("trigger-sequence", {
        body: { 
          sequenceId: sequenceId, triggerContext: { isTest: true },
          triggerId: triggerId,
        }
      });

      if (error) throw error;
      toast({ title: "Gatilho Executado", description: "O gatilho foi disparado com sucesso." });
    } catch (error: any) {
      toast({ title: "Erro ao executar gatilho", description: error.message || "Não foi possível disparar o gatilho", variant: "destructive" });
    }
  };

  useEffect(() => {
    const handleOpenTriggerSelector = () => setTriggerSelectorOpen(true);
    document.addEventListener("open-trigger-selector", handleOpenTriggerSelector);
    return () => {
      document.removeEventListener("open-trigger-selector", handleOpenTriggerSelector);
    };
  }, []);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });

  // A connection dragged from an output port and released over empty canvas
  // (not onto another node's input port) opens FloatingNodePicker at the drop
  // point instead of discarding the connection — picking a block there
  // creates the node and auto-connects it to sourceNodeId/conditionPath.
  const [pendingConnectionDrop, setPendingConnectionDrop] = useState<{
    sourceNodeId: string;
    conditionPath?: string;
    screenX: number;
    screenY: number;
  } | null>(null);

  // Hovered connection state for dynamic delete button position anywhere along the line
  const [hoveredConn, setHoveredConn] = useState<{
    key: string;
    x: number;
    y: number;
  } | null>(null);

  // Side panel & configuration states
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [isSendingManual, setIsSendingManual] = useState(false);
  const [nodeEditorOpen, setNodeEditorOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const workflowHeaderRef = useRef<HTMLDivElement>(null);
  const [workflowHeaderBottom, setWorkflowHeaderBottom] = useState(0);

  useLayoutEffect(() => {
    const header = workflowHeaderRef.current;
    if (!header) return;

    const updateHeaderBottom = () => {
      setWorkflowHeaderBottom(Math.max(0, header.getBoundingClientRect().bottom));
    };
    updateHeaderBottom();
    const observer = new ResizeObserver(updateHeaderBottom);
    observer.observe(header);
    window.addEventListener("resize", updateHeaderBottom);
    window.addEventListener("scroll", updateHeaderBottom, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeaderBottom);
      window.removeEventListener("scroll", updateHeaderBottom, true);
    };
  }, []);

  // Hover toolbar & delete confirmation
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [nodeIdPendingDelete, setNodeIdPendingDelete] = useState<string | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);

  const handleMouseEnterNode = (nodeId: string) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setHoveredNodeId(nodeId);
  };

  const handleMouseLeaveNode = (nodeId: string) => {
    hoverTimeoutRef.current = window.setTimeout(() => {
      setHoveredNodeId(prev => (prev === nodeId ? null : prev));
    }, 200);
  };

  // Editor vs Execuções (read-only run history) mode
  const [mode, setMode] = useState<"editor" | "executions">("editor");
  const [editingTriggerId, setEditingTriggerId] = useState<string | undefined>(undefined);

  const canvasRef = useRef<HTMLDivElement>(null);
  const hydratedSequenceId = useRef<string | null>(null);
  // Distinguishes a click from a drag without an artificial timeout: a real
  // pointer movement past this threshold marks the interaction as a drag, so
  // the node's onClick (fired right after mouseup) knows to skip opening the
  // edit panel.
  const dragMovedRef = useRef(false);
  const mouseDownPosRef = useRef({ x: 0, y: 0 });

  const isSavingRef = useRef(false);
  const pendingSaveRef = useRef<{nds: LocalNode[], cns: LocalConnection[], wConfig: Record<string, unknown>, name: string} | null>(null);

  const onSaveRef = useRef(onSave);
  useLayoutEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const saveChangesDebounced = useMemo(() =>
    debounce(async (nds: LocalNode[], cns: LocalConnection[], wConfig: Record<string, unknown>, name: string) => {
      if (isSavingRef.current) {
        pendingSaveRef.current = { nds, cns, wConfig, name };
        return;
      }
      
      isSavingRef.current = true;
      setAutoSaveStatus("saving");
      try {
        await onSaveRef.current(name, nds, cns, wConfig);
        setAutoSaveStatus("saved");
        setTimeout(() => setAutoSaveStatus("idle"), 2000);
      } catch (err) {
        console.error("Auto-save failed:", err);
        setAutoSaveStatus("idle");
      } finally {
        isSavingRef.current = false;
        if (pendingSaveRef.current) {
          const nextSave = pendingSaveRef.current;
          pendingSaveRef.current = null;
          saveChangesDebounced(nextSave.nds, nextSave.cns, nextSave.wConfig, nextSave.name);
        }
      }
    }, 1500),
    [sequenceId]
  );

  // Ao sair do editor, salva o que ainda estava pendente (antes era descartado: o que fosse editado
  // no último 1,5 s antes de voltar se perdia).
  useEffect(() => () => { saveChangesDebounced.flush(); }, [saveChangesDebounced]);
  useEffect(() => {
    const onBeforeUnload = () => { saveChangesDebounced.flush(); };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveChangesDebounced]);

  // Initialize and auto-position if nodes lack coordinates.
  useEffect(() => {
    if (isLoading) return;
    if (hydratedSequenceId.current === sequenceId) {
      const hasOnlyTriggerInState = localNodes.length <= 1;
      const hasStepsInProps = initialNodes.length > 1;
      if (!(hasOnlyTriggerInState && hasStepsInProps)) {
        return;
      }
    }
    hydratedSequenceId.current = sequenceId;

    // Ensure we always have a trigger node as the entrypoint
    const hasTrigger = initialNodes.some(node => node.nodeType === "trigger");
    let preparedNodes = [...initialNodes];

    if (!hasTrigger) {
      preparedNodes.unshift({
        id: "trigger",
        nodeType: "trigger",
        nodeOrder: 0,
        positionX: 50,
        positionY: 150,
        config: { label: "Início" }
      });
    }

    const positionedNodes = preparedNodes.map((node, index) => {
      const hasPos = node.positionX !== undefined && node.positionY !== undefined && (node.positionX !== 0 || node.positionY !== 0);
      
      let migratedNode = { ...node };
      // Migrate trigger nodes from singular triggerType to triggers array
      if (node.nodeType === "trigger") {
        if (!node.config.triggers) {
           const triggers = [];
           if (node.config.triggerType) {
              triggers.push({
                 id: crypto.randomUUID(),
                 type: node.config.triggerType,
                 dataSource: node.config.triggerType === "webhook" ? "Webhook-1" : "Source-1",
                 config: node.config.triggerConfig || {}
              });
           }
           migratedNode = {
             ...node,
             config: { ...node.config, triggers }
           };
        }
      } else if (node.nodeType === "phone_call") {
        if (node.config.actions) {
          const sanitizedActions = (node.config.actions as any[]).map((act: any) => {
            if (act.output !== act.id) {
              return { ...act, output: act.id };
            }
            return act;
          });
          migratedNode = {
            ...node,
            config: { ...node.config, actions: sanitizedActions }
          };
        }
      }

      return {
        ...migratedNode,
        positionX: hasPos ? node.positionX : (node.nodeType === "trigger" ? 50 : 320 + (index - 1) * 260),
        positionY: hasPos ? node.positionY : (node.nodeType === "trigger" ? 150 : 150),
      };
    });
    setLocalNodes(positionedNodes);

    const triggerNode = positionedNodes.find(n => n.nodeType === "trigger");
    const hasTriggerConnection = triggerNode
      ? initialConnections.some(c => c.sourceNodeId === triggerNode.id)
      : true;

    if (initialConnections.length === 0 && positionedNodes.length > 1) {
      // No connections saved yet: chain every node trigger -> 1 -> 2 -> ...
      const autoConns: LocalConnection[] = [];
      for (let i = 0; i < positionedNodes.length - 1; i++) {
        autoConns.push({
          sourceNodeId: positionedNodes[i].id,
          targetNodeId: positionedNodes[i + 1].id,
        });
      }
      setLocalConnections(autoConns);
    } else if (triggerNode && !hasTriggerConnection && positionedNodes.length > 1) {
      // Existing flow saved before the trigger node existed: wire the
      // newly-injected trigger into the first real step so it isn't orphaned.
      const firstStep = positionedNodes.find(n => n.id !== triggerNode.id);
      setLocalConnections(firstStep
        ? [...initialConnections, { sourceNodeId: triggerNode.id, targetNodeId: firstStep.id }]
        : initialConnections);
    } else {
      setLocalConnections(initialConnections);
    }
  }, [sequenceId, initialNodes, initialConnections, isLoading]);

  const updateNodesAndSave = (updater: ((prev: LocalNode[]) => LocalNode[]) | LocalNode[]) => {
    setLocalNodes(prev => {
      const next = typeof updater === "function" ? (updater as (prev: LocalNode[]) => LocalNode[])(prev) : updater;
      latestNodesRef.current = next;
      saveChangesDebounced(next, latestConnectionsRef.current, localWorkflowConfig, sequenceName);
      return next;
    });
  };

  const updateConnectionsAndSave = (updater: ((prev: LocalConnection[]) => LocalConnection[]) | LocalConnection[]) => {
    setLocalConnections(prev => {
      const next = typeof updater === "function" ? (updater as (prev: LocalConnection[]) => LocalConnection[])(prev) : updater;
      latestConnectionsRef.current = next;
      saveChangesDebounced(latestNodesRef.current, next, localWorkflowConfig, sequenceName);
      return next;
    });
  };

  const updateWorkflowConfigAndSave = (updater: ((prev: Record<string, unknown>) => Record<string, unknown>) | Record<string, unknown>) => {
    setLocalWorkflowConfig(prev => {
      const next = typeof updater === "function" ? (updater as (prev: Record<string, unknown>) => Record<string, unknown>)(prev) : updater;
      saveChangesDebounced(localNodes, localConnections, next, sequenceName);
      return next;
    });
  };

  const triggerNode = localNodes.find(n => n.nodeType === "trigger");
  const legacyIsGroup = (triggerNode?.config?.triggerConfig as any)?.isGroup ?? (localWorkflowConfig.isGroup ?? true);
  const isGroup = localWorkflowConfig.destinationMode 
    ? localWorkflowConfig.destinationMode === "groups"
    : legacyIsGroup;
  const categories = toNodeCategories(isGroup);

  const allNodeTypes = categories.flatMap(cat => cat.nodes);
  const getNodeInfo = (node: LocalNode) => {
    if (node.nodeType === "trigger") {
      return { type: "trigger", label: "Inicio", icon: Play, color: "bg-emerald-500" };
    }
    // "content"/"action" nodes resolve their icon/label through the
    // registry's sub-type (contentType/actionType) so e.g. a content node
    // showing an image still gets the emerald image icon on its card, not
    // the generic "Conteúdo" tile.
    const visual = getNodeVisual(node.nodeType, node.config.contentType as string | undefined, node.config.actionType as string | undefined);
    if (visual) return { type: node.nodeType, ...visual };
    return allNodeTypes.find(n => n.type === node.nodeType) || allNodeTypes[0];
  };

  // UUID desde a criação: o salvamento mantém esse id. Antes ("node_...") cada salvamento gerava um
  // id novo no banco, e leads esperando resposta nesse bloco ficavam presos (o fluxo não achava o bloco).
  const generateNodeId = () => crypto.randomUUID();

  // Canvas Panning Handlers
  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.target === canvasRef.current || (e.target as HTMLElement).classList.contains("canvas-grid")) {
      setIsPanning(true);
      setHoveredConn(null);
      setPanStart({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent) => {
    if (isPanning) {
      setPanOffset({
        x: e.clientX - panStart.x,
        y: e.clientY - panStart.y
      });
    } else if (draggedNodeId) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (!dragMovedRef.current) {
        const dx = e.clientX - mouseDownPosRef.current.x;
        const dy = e.clientY - mouseDownPosRef.current.y;
        if (Math.sqrt(dx * dx + dy * dy) > 3) {
          dragMovedRef.current = true;
        }
      }

      const x = (e.clientX - rect.left - panOffset.x) / zoom - nodeDragOffset.x;
      const y = (e.clientY - rect.top - panOffset.y) / zoom - nodeDragOffset.y;

      setLocalNodes(prev => prev.map(n => n.id === draggedNodeId ? { ...n, positionX: Math.round(x), positionY: Math.round(y) } : n));
    } else if (activePort) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = (e.clientX - rect.left - panOffset.x) / zoom;
      const y = (e.clientY - rect.top - panOffset.y) / zoom;
      setMousePos({ x, y });
    }
  };

  const handleCanvasMouseUp = (e: React.MouseEvent) => {
    setIsPanning(false);
    if (draggedNodeId) {
      setDraggedNodeId(null);
      saveChangesDebounced(localNodes, localConnections, localWorkflowConfig, sequenceName);
    }

    // Dropping a dragged-out connection on the raw canvas background (not on
    // a node's input port, which is handled by handlePortMouseUp) opens the
    // floating node picker instead of discarding the connection. Keep
    // activePort set so the dashed preview line stays visible while the
    // picker is open; it's cleared when the picker closes (pick or cancel).
    if (activePort && activePort.portType === "out" && e.target === canvasRef.current) {
      setPendingConnectionDrop({
        sourceNodeId: activePort.nodeId,
        conditionPath: activePort.conditionPath,
        screenX: e.clientX,
        screenY: e.clientY,
      });
      setSelectedNodeId(null);
      return;
    }

    setActivePort(null);
  };

  const handleFloatingPickerPick = (type: string) => {
    if (!pendingConnectionDrop) return;
    const newNodeId = handleAddNode(type, { x: pendingConnectionDrop.screenX, y: pendingConnectionDrop.screenY });
    createConnection(pendingConnectionDrop.sourceNodeId, newNodeId, pendingConnectionDrop.conditionPath);
    setPendingConnectionDrop(null);
    setActivePort(null);
  };

  const handleFloatingPickerCancel = () => {
    setPendingConnectionDrop(null);
    setActivePort(null);
  };

  // Node drag start
  const handleNodeMouseDown = (e: React.MouseEvent, node: LocalNode) => {
    if ((e.target as HTMLElement).closest("button") || (e.target as HTMLElement).closest("[data-node-port]")) return;

    e.stopPropagation();
    dragMovedRef.current = false;
    mouseDownPosRef.current = { x: e.clientX, y: e.clientY };
    setDraggedNodeId(node.id);

    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    
    const nodeX = node.positionX || 0;
    const nodeY = node.positionY || 0;
    
    const mouseCanvasX = (e.clientX - rect.left - panOffset.x) / zoom;
    const mouseCanvasY = (e.clientY - rect.top - panOffset.y) / zoom;
    
    setNodeDragOffset({
      x: mouseCanvasX - nodeX,
      y: mouseCanvasY - nodeY
    });
  };

  // Add Node from the floating palette — either at the canvas' current
  // viewport center (click-to-add) or at an explicit drop point (drag-and-drop
  // from the palette), converted from screen to flow coordinates the same way
  // node dragging does.
  const handleAddNode = (type: string, dropClientPos?: { x: number; y: number }): string => {
    const id = generateNodeId();
    const config = getDefaultConfig(type);

    const rect = canvasRef.current?.getBoundingClientRect();
    let positionX: number;
    let positionY: number;

    if (dropClientPos && rect) {
      positionX = Math.round((dropClientPos.x - rect.left - panOffset.x) / zoom);
      positionY = Math.round((dropClientPos.y - rect.top - panOffset.y) / zoom);
    } else {
      const canvasCenterX = rect ? (rect.width / 2 - panOffset.x) / zoom : 300;
      const canvasCenterY = rect ? (rect.height / 2 - panOffset.y) / zoom : 150;
      positionX = Math.round(canvasCenterX + (Math.random() - 0.5) * 50);
      positionY = Math.round(canvasCenterY + (Math.random() - 0.5) * 50);
    }

    const newNode: LocalNode = {
      id,
      nodeType: type,
      nodeOrder: localNodes.length,
      config,
      positionX,
      positionY,
    };

    updateNodesAndSave(prev => [...prev, newNode]);
    setSelectedNodeId(id);
    toast({ title: "Bloco adicionado", description: "Posicione o bloco e puxe os cabos para conectar." });
    return id;
  };

  // Shared by manual port-drag connect (handlePortMouseUp) and the floating
  // node picker's auto-connect, so the duplicate-connection guard and toast
  // stay in one place regardless of how the connection was created.
  const createConnection = (sourceNodeId: string, targetNodeId: string, conditionPath?: string) => {
    const exists = localConnections.some(c => c.sourceNodeId === sourceNodeId && c.targetNodeId === targetNodeId && c.conditionPath === conditionPath);
    if (exists) return;
    updateConnectionsAndSave(prev => [...prev, { sourceNodeId, targetNodeId, conditionPath }]);
    toast({ title: "Conexão criada" });
  };

  // Delete Node
  const handleDeleteNode = (id: string) => {
    const node = localNodes.find(n => n.id === id);
    if (node?.nodeType === "trigger") {
      toast({ title: "Ação não permitida", description: "O bloco de início não pode ser removido.", variant: "destructive" });
      return;
    }
    updateNodesAndSave(prev => prev.filter(n => n.id !== id));
    updateConnectionsAndSave(prev => prev.filter(c => c.sourceNodeId !== id && c.targetNodeId !== id));
    if (selectedNodeId === id) setSelectedNodeId(null);
  };

  // Ask for confirmation before removing a node (it may have connections/config attached)
  const requestDeleteNode = (id: string) => {
    const node = localNodes.find(n => n.id === id);
    if (node?.nodeType === "trigger") {
      toast({ title: "Ação não permitida", description: "O bloco de início não pode ser removido.", variant: "destructive" });
      return;
    }
    setNodeIdPendingDelete(id);
  };

  const confirmDeleteNode = () => {
    if (nodeIdPendingDelete) handleDeleteNode(nodeIdPendingDelete);
    setNodeIdPendingDelete(null);
  };

  // Duplicate Node: new id, cloned type/config, offset position, no connections copied
  const handleDuplicateNode = (id: string) => {
    const source = localNodes.find(n => n.id === id);
    if (!source || source.nodeType === "trigger") return;

    const isOccupied = (x: number, y: number) =>
      localNodes.some(n => Math.abs((n.positionX || 0) - x) < 10 && Math.abs((n.positionY || 0) - y) < 10);

    let offsetX = (source.positionX || 0) + 40;
    let offsetY = (source.positionY || 0) + 40;
    let guard = 0;
    while (isOccupied(offsetX, offsetY) && guard < 20) {
      offsetX += 40;
      offsetY += 40;
      guard++;
    }

    const clonedConfig = JSON.parse(JSON.stringify(source.config));
    if (Array.isArray(clonedConfig.options)) {
      clonedConfig.options = clonedConfig.options.map((opt: any, idx: number) => ({
        id: `poll_opt_${idx + 1}_${crypto.randomUUID().slice(0, 8)}`,
        label: typeof opt === "string" ? opt : (opt?.label || ""),
      }));
    }
    if (Array.isArray(clonedConfig.messages)) {
      clonedConfig.messages = clonedConfig.messages.map((msg: any) => {
        if (msg.type === "poll" && Array.isArray(msg.options)) {
          return {
            ...msg,
            options: msg.options.map((opt: any, idx: number) => ({
              id: `poll_opt_${idx + 1}_${crypto.randomUUID().slice(0, 8)}`,
              label: typeof opt === "string" ? opt : (opt?.label || ""),
            })),
          };
        }
        return msg;
      });
    }

    const newNode: LocalNode = {
      id: generateNodeId(),
      nodeType: source.nodeType,
      nodeOrder: localNodes.length,
      config: clonedConfig,
      positionX: offsetX,
      positionY: offsetY,
    };

    updateNodesAndSave(prev => [...prev, newNode]);
    setSelectedNodeId(newNode.id);
    toast({ title: "Bloco duplicado" });
  };

  // Port mouse handlers (connecting nodes)
  const handlePortMouseDown = (e: React.MouseEvent, nodeId: string, portType: "in" | "out", conditionPath?: string) => {
    e.stopPropagation();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    
    const x = (e.clientX - rect.left - panOffset.x) / zoom;
    const y = (e.clientY - rect.top - panOffset.y) / zoom;
    
    setActivePort({ nodeId, portType, conditionPath, x, y });
    setMousePos({ x, y });
  };

  const handlePortMouseUp = (e: React.MouseEvent, nodeId: string, portType: "in" | "out") => {
    e.stopPropagation();
    if (!activePort) return;

    // Connect output to input
    if (activePort.portType === "out" && portType === "in" && activePort.nodeId !== nodeId) {
      createConnection(activePort.nodeId, nodeId, activePort.conditionPath);
    }
    setActivePort(null);
  };

  const handleDeleteConnection = (sourceNodeId: string, targetNodeId: string, conditionPath?: string) => {
    updateConnectionsAndSave(prev => prev.filter(c => !(c.sourceNodeId === sourceNodeId && c.targetNodeId === targetNodeId && c.conditionPath === conditionPath)));
    toast({ title: "Conexão removida" });
  };

  // Zoom management
  const handleZoom = (factor: number) => {
    setZoom(prev => Math.min(Math.max(prev + factor, 0.05), 2.0));
  };

  const handleFitView = useCallback((nodesToFit?: LocalNode[] | unknown) => {
    const canvas = canvasRef.current;
    const targetNodes = Array.isArray(nodesToFit) ? nodesToFit : localNodes;
    if (!canvas || targetNodes.length === 0) {
      setZoom(1);
      setPanOffset({ x: 80, y: 80 });
      return;
    }

    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    targetNodes.forEach(node => {
      const x = node.positionX ?? 0;
      const y = node.positionY ?? 0;
      const el = canvas.querySelector(`[data-node-wrapper="${node.id}"]`) as HTMLElement | null;
      const w = el ? el.offsetWidth : 320;
      const h = el ? el.offsetHeight : 180;

      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    });

    if (minX === Infinity || maxX === -Infinity) {
      setZoom(1);
      setPanOffset({ x: 80, y: 80 });
      return;
    }

    const padding = 60;
    const contentWidth = Math.max(maxX - minX, 1);
    const contentHeight = Math.max(maxY - minY, 1);

    const availableWidth = Math.max(rect.width - padding * 2, 50);
    const availableHeight = Math.max(rect.height - padding * 2, 50);

    const scaleX = availableWidth / contentWidth;
    const scaleY = availableHeight / contentHeight;

    // Permitir zoom out até 0.05 (5%) para que caibam todos os nodes mesmo em fluxos gigantes
    const targetZoom = Math.min(Math.max(Math.min(scaleX, scaleY), 0.05), 1.2);

    const contentCenterX = minX + contentWidth / 2;
    const contentCenterY = minY + contentHeight / 2;

    const canvasCenterX = rect.width / 2;
    const canvasCenterY = rect.height / 2;

    const targetPanX = Math.round(canvasCenterX - contentCenterX * targetZoom);
    const targetPanY = Math.round(canvasCenterY - contentCenterY * targetZoom);

    setZoom(targetZoom);
    setPanOffset({ x: targetPanX, y: targetPanY });
  }, [localNodes]);

  // Visualização primária automática ao abrir o funil (Fit View com zoom out máximo de enquadramento)
  const lastFittedSequenceIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (isLoading || localNodes.length === 0 || mode !== "editor") return;
    if (lastFittedSequenceIdRef.current === sequenceId) return;

    let attempts = 0;
    let timer: NodeJS.Timeout | null = null;

    const tryFit = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        if (attempts++ < 25) {
          timer = setTimeout(tryFit, 50);
        }
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if ((rect.width === 0 || rect.height === 0) && attempts++ < 25) {
        timer = setTimeout(tryFit, 50);
        return;
      }

      handleFitView(localNodes);
      lastFittedSequenceIdRef.current = sequenceId || "default";
    };

    timer = setTimeout(tryFit, 60);

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [sequenceId, isLoading, localNodes, mode, handleFitView]);

  // Auto-organize flowchart layout (Sugiyama / Hierarchical DAG layout)
  const handleAutoOrganize = () => {
    try {
      if (localNodes.length === 0) return;

      const NODE_WIDTH = 320;
      const HORIZONTAL_GAP = 140;
      const VERTICAL_GAP = 70;
      const START_X = 60;
      const START_Y = 100;

      // 1. Build adjacency maps
      const outgoing = new Map<string, string[]>();
      const incoming = new Map<string, string[]>();

      localNodes.forEach(n => {
        outgoing.set(n.id, []);
        incoming.set(n.id, []);
      });

      localConnections.forEach(c => {
        if (outgoing.has(c.sourceNodeId) && incoming.has(c.targetNodeId)) {
          outgoing.get(c.sourceNodeId)!.push(c.targetNodeId);
          incoming.get(c.targetNodeId)!.push(c.sourceNodeId);
        }
      });

      // 2. Assign horizontal layers (depth)
      const layers = new Map<string, number>();
      const triggerNode = localNodes.find(n => n.nodeType === "trigger");

      const queue: { id: string; depth: number }[] = [];
      const inDegreeMap = new Map<string, number>();
      localNodes.forEach(n => {
        inDegreeMap.set(n.id, incoming.get(n.id)?.length || 0);
      });

      if (triggerNode) {
        queue.push({ id: triggerNode.id, depth: 0 });
        layers.set(triggerNode.id, 0);
      }

      localNodes.forEach(n => {
        if (n.nodeType !== "trigger" && inDegreeMap.get(n.id) === 0) {
          queue.push({ id: n.id, depth: 0 });
          layers.set(n.id, 0);
        }
      });

      if (queue.length === 0 && localNodes.length > 0) {
        queue.push({ id: localNodes[0].id, depth: 0 });
        layers.set(localNodes[0].id, 0);
      }

      const visitedEdges = new Set<string>();
      while (queue.length > 0) {
        const { id, depth } = queue.shift()!;
        const children = outgoing.get(id) || [];

        for (const childId of children) {
          const edgeKey = `${id}->${childId}`;
          if (visitedEdges.has(edgeKey)) continue;
          visitedEdges.add(edgeKey);

          const currentDepth = layers.get(childId) ?? -1;
          if (depth + 1 > currentDepth) {
            layers.set(childId, depth + 1);
          }

          queue.push({ id: childId, depth: depth + 1 });
        }
      }

      let maxDepth = 0;
      layers.forEach(d => { if (d > maxDepth) maxDepth = d; });
      localNodes.forEach(n => {
        if (!layers.has(n.id)) {
          maxDepth += 1;
          layers.set(n.id, maxDepth);
        }
      });

      // 3. Group node IDs by layer
      const layerGroups = new Map<number, string[]>();
      layers.forEach((layerIdx, nodeId) => {
        if (!layerGroups.has(layerIdx)) {
          layerGroups.set(layerIdx, []);
        }
        layerGroups.get(layerIdx)!.push(nodeId);
      });

      const sortedLayers = Array.from(layerGroups.keys()).sort((a, b) => a - b);

      // 4. Measure node heights
      const nodeHeights = new Map<string, number>();
      localNodes.forEach(node => {
        const el = canvasRef.current?.querySelector(`[data-node-wrapper="${node.id}"]`) as HTMLElement | null;
        nodeHeights.set(node.id, el ? el.offsetHeight : 180);
      });

      // 5. Position nodes per layer (crossing minimization)
      const newPositions = new Map<string, { x: number; y: number }>();

      sortedLayers.forEach((layerIdx) => {
        const nodesInLayer = layerGroups.get(layerIdx)!;

        // Sort nodes in this layer based on average Y of their parents to prevent crossed lines
        if (layerIdx > 0) {
          nodesInLayer.sort((a, b) => {
            const parentsA = incoming.get(a) || [];
            const parentsB = incoming.get(b) || [];
            const avgYA = parentsA.length > 0
              ? parentsA.reduce((sum, pId) => sum + (newPositions.get(pId)?.y || 0), 0) / parentsA.length
              : 0;
            const avgYB = parentsB.length > 0
              ? parentsB.reduce((sum, pId) => sum + (newPositions.get(pId)?.y || 0), 0) / parentsB.length
              : 0;
            return avgYA - avgYB;
          });
        }

        let colHeight = 0;
        nodesInLayer.forEach((nId, idx) => {
          colHeight += nodeHeights.get(nId) || 180;
          if (idx < nodesInLayer.length - 1) colHeight += VERTICAL_GAP;
        });

        let startColY = START_Y;
        if (layerIdx > 0) {
          const allParents = nodesInLayer.flatMap(nId => incoming.get(nId) || []);
          if (allParents.length > 0) {
            const parentYs = allParents.map(pId => newPositions.get(pId)?.y || START_Y);
            const minPY = Math.min(...parentYs);
            const maxPY = Math.max(...parentYs);
            const centerPY = (minPY + maxPY) / 2;
            startColY = Math.max(START_Y, centerPY - colHeight / 2);
          }
        }

        let currY = startColY;
        nodesInLayer.forEach(nId => {
          const h = nodeHeights.get(nId) || 180;
          newPositions.set(nId, {
            x: START_X + layerIdx * (NODE_WIDTH + HORIZONTAL_GAP),
            y: Math.round(currY)
          });
          currY += h + VERTICAL_GAP;
        });
      });

      // 6. Save positions
      updateNodesAndSave(prev => prev.map(node => {
        const pos = newPositions.get(node.id);
        return pos ? { ...node, positionX: pos.x, positionY: pos.y } : node;
      }));
      toast({ title: "Fluxo organizado com sucesso!" });

      // 7. Auto fit view smoothly after DOM renders
      setTimeout(() => {
        handleFitView();
      }, 100);
    } catch (err) {
      console.error("[handleAutoOrganize] Erro ao auto-organizar fluxo:", err);
      toast({ title: "Erro ao organizar fluxo", description: "Ocorreu uma falha ao reorganizar os nós.", variant: "destructive" });
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest("textarea, input, select, .scroll-area, .overflow-y-auto, .overflow-auto, [data-radix-scroll-area-viewport]")) {
        return;
      }

      e.preventDefault();

      // Rolar para frente (deltaY < 0) => zoom in; Rolar para trás (deltaY > 0) => zoom out
      if (Math.abs(e.deltaY) > 0) {
        const zoomStep = 0.08;
        const zoomFactor = e.deltaY < 0 ? zoomStep : -zoomStep;

        setZoom((prevZoom) => {
          const newZoom = Math.min(Math.max(Number((prevZoom + zoomFactor).toFixed(3)), 0.05), 2.0);
          if (newZoom !== prevZoom) {
            setPanOffset(prevPan => {
              const rect = canvas.getBoundingClientRect();
              const mouseX = e.clientX - rect.left;
              const mouseY = e.clientY - rect.top;

              const pointX = (mouseX - prevPan.x) / prevZoom;
              const pointY = (mouseY - prevPan.y) / prevZoom;

              return {
                x: Math.round(mouseX - pointX * newZoom),
                y: Math.round(mouseY - pointY * newZoom)
              };
            });
          }
          return newZoom;
        });
      } else if (Math.abs(e.deltaX) > 0) {
        // Trackpad horizontal scroll
        setPanOffset(prev => ({
          x: prev.x - e.deltaX,
          y: prev.y
        }));
      }
    };

    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, []);

  // Checagem ao vivo: o erro aparece no bloco enquanto a pessoa monta, e não quando o fluxo já está no ar.
  const [issuesOpen, setIssuesOpen] = useState(false);
  const { data: workflowReferences, refetch: refetchReferences } = useQuery({
    queryKey: ["workflow_references", activeCompanyId],
    queryFn: () => fetchWorkflowReferences(activeCompanyId as string),
    enabled: !!activeCompanyId,
    staleTime: 60_000,
  });
  const workflowIssues = useMemo(
    () => validateWorkflow(localNodes, localConnections, { sequenceId, references: workflowReferences }),
    [localNodes, localConnections, sequenceId, workflowReferences]
  );
  const issuesByNode = useMemo(() => {
    const map = new Map<string, WorkflowIssue[]>();
    for (const issue of workflowIssues) {
      if (issue.nodeId) map.set(issue.nodeId, [...(map.get(issue.nodeId) || []), issue]);
    }
    return map;
  }, [workflowIssues]);
  const openNodeEditor = (nodeId: string) => {
    setMode("editor");
    setIssuesOpen(false);
    setSelectedNodeId(nodeId);
    setEditingNodeId(nodeId);
    setNodeEditorOpen(true);
  };

  // Activating requires a valid flow (configured Start, no isolated nodes,
  // no invalid cycles, etc). Deactivating is always allowed, unconditionally --
  // the "turn it off" path must never be blocked by validation.
  const handleToggleActiveClick = async () => {
    if (!isActive) {
      // Cadastros podem ter mudado em outra tela (funil apagado, conexão caída).
      const { data: references } = await refetchReferences();
      const errors = validateWorkflow(localNodes, localConnections, { sequenceId, references: references || workflowReferences })
        .filter(issue => issue.severity === "error");
      if (errors.length > 0) {
        setIssuesOpen(true);
        toast({
          title: "Não é possível ativar esta automação",
          description: errors.length === 1 ? `${errors[0].label}: ${errors[0].message}` : `Há ${errors.length} erros para corrigir. Veja a lista no topo.`,
          variant: "destructive",
        });
        return;
      }
      // Ativa o que está na tela, não a última versão gravada.
      saveChangesDebounced.flush();
    }
    await onToggleActive();
  };

  // Save Name change
  const handleSaveAll = async () => {
    if (isSavingRef.current) {
      toast({ title: "Salvando...", description: "Por favor, aguarde o salvamento anterior ser concluído." });
      return;
    }
    
    saveChangesDebounced.cancel();
    pendingSaveRef.current = null;
    isSavingRef.current = true;
    setAutoSaveStatus("saving");
    try {
      await onSave(sequenceName, localNodes, localConnections, localWorkflowConfig);
      const errorCount = workflowIssues.filter(issue => issue.severity === "error").length;
      toast(errorCount > 0
        ? { title: "Workflow salvo, mas com erros", description: `${errorCount === 1 ? "Há 1 erro" : `Há ${errorCount} erros`} de configuração. Veja a lista no topo.`, variant: "destructive" }
        : { title: "Workflow salvo com sucesso!" });
      setAutoSaveStatus("saved");
      setTimeout(() => setAutoSaveStatus("idle"), 2000);
    } catch (error: any) {
      console.error("Save failed:", error);
      const errorMsg = error?.message || (typeof error === 'object' ? JSON.stringify(error) : String(error));
      toast({ title: "Erro ao salvar", description: errorMsg, variant: "destructive" });
      setAutoSaveStatus("idle");
    } finally {
      isSavingRef.current = false;
      if (pendingSaveRef.current) {
        const nextSave = pendingSaveRef.current;
        pendingSaveRef.current = null;
        saveChangesDebounced(nextSave.nds, nextSave.cns, nextSave.wConfig, nextSave.name);
      }
    }
  };

  const handleSaveVersion = async (name: string) => {
    try {
      await saveVersion({
        name,
        nodes: localNodes,
        connections: localConnections
      });
    } catch (error) {
      console.error(error);
    }
  };

  const handleRestoreVersion = (restoredNodes: any[], restoredConnections: any[]) => {
    setLocalNodes(restoredNodes);
    setLocalConnections(restoredConnections);
    saveChangesDebounced(restoredNodes, restoredConnections, localWorkflowConfig, sequenceName);
    toast({ title: "Versão restaurada", description: "O fluxo foi revertido para a versão selecionada." });
  };

  // Draw Bezier Curves between nodes
  const drawBezier = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = Math.abs(x2 - x1) * 0.5;
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  };

  const selectedNode = localNodes.find(n => n.id === selectedNodeId);

  // Keyboard shortcuts: Ctrl/Cmd+D duplicates, Delete/Backspace removes the selected node
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditableTarget = !!target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable
      );
      if (isEditableTarget || !selectedNodeId) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleDuplicateNode(selectedNodeId);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        requestDeleteNode(selectedNodeId);
      } else if (e.key === "Enter") {
        e.preventDefault();
        setEditingNodeId(selectedNodeId);
        setNodeEditorOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedNodeId, localNodes]);

  return (
    <div className="flex flex-col flex-1 min-h-0 h-full bg-[#F8F9FC] gap-5">
      
      {/* Header bar */}
      <div ref={workflowHeaderRef} className="flex justify-between items-center bg-white border border-slate-200/60 p-4 rounded-2xl shadow-sm">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack} className="rounded-xl hover:bg-slate-50">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex flex-col gap-0.5">
            <Input 
              value={sequenceName} 
              onChange={e => { setSequenceName(e.target.value); saveChangesDebounced(localNodes, localConnections, localWorkflowConfig, e.target.value); }}
              className="font-bold text-base h-8 border-transparent focus-visible:border-slate-200 focus-visible:ring-0 p-0 w-64 shadow-none bg-transparent hover:bg-slate-50 rounded-lg px-2"
            />
            <div className="flex items-center gap-2 px-2">
              <span className="text-[10px] text-slate-400 font-mono">Workflow ID: {sequenceId}</span>
              {autoSaveStatus === "saving" && <span className="text-[10px] text-amber-500 font-semibold animate-pulse">Autosalvando...</span>}
              {autoSaveStatus === "saved" && <span className="text-[10px] text-emerald-500 font-semibold">Salvo</span>}
            </div>
          </div>
        </div>
        
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-0.5 bg-slate-100 rounded-xl p-1">
            <button
              onClick={() => setMode("editor")}
              className={cn(
                "flex items-center gap-1.5 h-7 px-3 rounded-lg text-xs font-semibold transition-colors",
                mode === "editor" ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-700"
              )}
            >
              <PenLine className="h-3.5 w-3.5" />
              Editor
            </button>
            <button
              onClick={() => setMode("executions")}
              className={cn(
                "flex items-center gap-1.5 h-7 px-3 rounded-lg text-xs font-semibold transition-colors",
                mode === "executions" ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-700"
              )}
            >
              <History className="h-3.5 w-3.5" />
              Execuções
            </button>
          </div>
          <Button variant="outline" onClick={() => setWorkflowSettingsOpen(true)} className="rounded-xl border-slate-200 hover:bg-slate-50 gap-2 h-9 px-4 font-semibold text-slate-700">
             <Settings className="h-4 w-4" />
             Configurações
          </Button>
          {!isLoading && localNodes.length > 0 && (
            <WorkflowIssuesButton
              issues={workflowIssues}
              open={issuesOpen}
              onOpenChange={setIssuesOpen}
              onOpenNode={openNodeEditor}
            />
          )}
          <div className="flex items-center gap-2 h-9 px-3 rounded-xl border border-slate-200 bg-white shadow-sm hover:bg-slate-50 transition-colors">
            <Switch 
              checked={isActive} 
              onCheckedChange={handleToggleActiveClick} 
              id="sequence-active"
            />
            <Label 
              htmlFor="sequence-active" 
              className={cn(
                "font-semibold text-sm cursor-pointer select-none",
                isActive ? "text-[#8A3CFF]" : "text-slate-500"
              )}
            >
              {isActive ? "Ativo" : "Ativar"}
            </Label>
          </div>
          {mode === "editor" && (
            <>
              <SequenceVersionsDialog
                sequenceId={sequenceId}
                onSaveVersion={handleSaveVersion}
                onRestoreVersion={handleRestoreVersion}
                isSaving={isSavingVersion}
              />
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPreviewModalOpen(true)}
                className="rounded-xl border-slate-200 hover:bg-slate-50 h-9 w-9 text-slate-700"
                title="Visualizar simulação das mensagens no WhatsApp"
              >
                <Smartphone className="h-4 w-4 text-emerald-600" />
              </Button>
              <Button onClick={handleSaveAll} disabled={isSaving} className="bg-[#8A3CFF] hover:bg-[#7830E3] text-white rounded-xl gap-2 h-9 px-5 font-semibold">
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {isSaving ? "Salvando..." : "Salvar"}
              </Button>
            </>
          )}
        </div>
      </div>

      {mode === "executions" ? (
        <ExecutionsPanel
          sequenceId={sequenceId}
          nodes={localNodes}
          connections={localConnections}
          nodeCategories={categories}
          onUpdateNodeConfig={(nodeId, config) => {
            setLocalNodes(prev => prev.map(n => n.id === nodeId ? { ...n, config } : n));
          }}
          onSwitchToEditor={() => setMode("editor")}
        />
      ) : (
      /* Canvas Layout — fills whatever height the page gives this component; the
          viewport-relative sizing lives one level up (see SequencesTab wrappers),
          so this stays correct regardless of chrome above it. */
      <div className="flex-1 flex gap-4 min-h-0 overflow-hidden">

        {/* Builder Canvas Area */}
        <div className="flex-1 border border-slate-200/60 bg-[#F5F6FA] rounded-2xl overflow-hidden relative shadow-inner flex flex-col">
          
          {/* Canvas Toolbar (Zoom & Controls) */}
          <div className="absolute top-4 right-4 z-10 flex items-center gap-1 bg-white p-1 border border-slate-200/80 rounded-xl shadow-sm">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 rounded-lg hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium flex items-center gap-1.5 transition-colors"
              onClick={handleAutoOrganize}
              title="Organizar nós automaticamente como um fluxograma"
            >
              <LayoutGrid className="h-3.5 w-3.5 text-[#8A3CFF]" />
              <span className="font-semibold text-[11px]">Auto-organizar</span>
            </Button>
            <div className="h-3.5 w-[1px] bg-slate-200 mx-0.5" />
            <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg hover:bg-slate-50" onClick={() => handleZoom(0.1)} title="Aproximar">
              <ZoomIn className="h-3.5 w-3.5 text-slate-500" />
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg hover:bg-slate-50" onClick={() => handleZoom(-0.1)} title="Afastar">
              <ZoomOut className="h-3.5 w-3.5 text-slate-500" />
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg hover:bg-slate-50" onClick={handleFitView} title="Ajustar à Tela (Ver tudo)">
              <Maximize className="h-3.5 w-3.5 text-slate-500" />
            </Button>
            <div className="h-3.5 w-[1px] bg-slate-200 mx-1" />
            <span className="text-[10px] font-mono text-slate-500 pr-2 font-bold">{Math.round(zoom * 100)}%</span>
          </div>

          <NodePalettePopover nodeCategories={categories} onAddNode={handleAddNode} />

          <TriggerTypeSelector
            engine="group_sequence"
            open={triggerSelectorOpen}
            onOpenChange={setTriggerSelectorOpen}
            value={""} // Pass empty so no trigger is pre-selected
            onChange={(type) => {
              const triggerNode = localNodes.find(n => n.nodeType === "trigger");
              if (triggerNode) {
                const currentTriggers = (triggerNode.config.triggers as TriggerItem[]) || [];
                const newTrigger: TriggerItem = {
                  id: crypto.randomUUID(),
                  type,
                  dataSource: type === "webhook" ? `Webhook-${currentTriggers.filter(t => t.type === "webhook").length + 1}` : `Fonte-${currentTriggers.length + 1}`,
                  config: {}
                };
                updateNodesAndSave(prev => prev.map(n => 
                  n.id === triggerNode.id ? { 
                    ...n, 
                    config: { 
                      ...n.config, 
                      triggers: [...currentTriggers, newTrigger]
                    } 
                  } : n
                ));
              }
            }}
          />

          {/* Interactive Canvas Wrapper */}
          <div
            ref={canvasRef}
            onMouseDown={handleCanvasMouseDown}
            onMouseMove={handleCanvasMouseMove}
            onMouseUp={handleCanvasMouseUp}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(NODE_PALETTE_DND_MIME)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
              }
            }}
            onDrop={(e) => {
              const type = e.dataTransfer.getData(NODE_PALETTE_DND_MIME);
              if (!type) return;
              e.preventDefault();
              handleAddNode(type, { x: e.clientX, y: e.clientY });
            }}
            className={cn("flex-1 relative overflow-hidden select-none", isPanning ? "cursor-grabbing" : "cursor-grab")}
            style={{
              backgroundColor: "#F8F9FC",
              backgroundImage: "radial-gradient(#CBD5E1 1.5px, transparent 0)",
              backgroundSize: "24px 24px",
              backgroundPosition: `${panOffset.x}px ${panOffset.y}px`,
            }}
          >
            {/* Transform Canvas Content */}
            <div
              style={{
                transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
                transformOrigin: "0 0",
                position: "absolute",
                width: "100%",
                height: "100%",
                pointerEvents: "none"
              }}
            >
              {/* SVG Connections Container */}
              <svg className="absolute overflow-visible top-0 left-0 w-full h-full pointer-events-auto canvas-grid">
                <defs>
                  <marker id="arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#8A3CFF" />
                  </marker>
                  <marker id="arrow-delete" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
                  </marker>
                </defs>

                {/* Draw saved connections */}
                {localConnections.map((conn, idx) => {
                  const srcNode = localNodes.find(n => n.id === conn.sourceNodeId);
                  const tgtNode = localNodes.find(n => n.id === conn.targetNodeId);
                  if (!srcNode || !tgtNode) return null;

                  const sX = srcNode.positionX || 0;
                  const sY = srcNode.positionY || 0;
                  const tX = tgtNode.positionX || 0;
                  const tY = tgtNode.positionY || 0;

                  // Output port on the right side of the card
                  const portIdOut = conn.conditionPath || "default";
                  const coordsOut = getPortCoords(srcNode.id, portIdOut, 320, 45);
                  let portX1 = sX + coordsOut.x;
                  let portY1 = sY + coordsOut.y;

                  // Input port on the left side of target
                  const coordsIn = getPortCoords(tgtNode.id, "in", 0, 45);
                  const portX2 = tX + coordsIn.x;
                  const portY2 = tY + coordsIn.y;

                  const d = drawBezier(portX1, portY1, portX2, portY2);
                  const connKey = `${conn.sourceNodeId}-${conn.targetNodeId}-${conn.conditionPath || "default"}`;
                  const isHovered = hoveredConn?.key === connKey && !activePort && !draggedNodeId && !isPanning;

                  return (
                    <g
                      key={`${conn.sourceNodeId}-${conn.targetNodeId}-${idx}`}
                      className="group"
                      onMouseMove={(e) => {
                        if (activePort || draggedNodeId || isPanning) return;
                        const rect = canvasRef.current?.getBoundingClientRect();
                        if (!rect) return;
                        const cX = (e.clientX - rect.left - panOffset.x) / zoom;
                        const cY = (e.clientY - rect.top - panOffset.y) / zoom;
                        setHoveredConn({
                          key: connKey,
                          x: cX,
                          y: cY,
                        });
                      }}
                      onMouseLeave={() => {
                        setHoveredConn(prev => (prev?.key === connKey ? null : prev));
                      }}
                    >
                      {/* Transparent wide path for effortless hover detection anywhere along the line */}
                      <path
                        d={d}
                        fill="none"
                        stroke="transparent"
                        strokeWidth="26"
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteConnection(conn.sourceNodeId, conn.targetNodeId, conn.conditionPath || undefined);
                          setHoveredConn(null);
                        }}
                      />
                      {/* Visible connection path */}
                      <path
                        d={d}
                        fill="none"
                        stroke={isHovered ? "#ef4444" : "#8A3CFF"}
                        strokeWidth={isHovered ? "3" : "2"}
                        strokeDasharray={isHovered ? "none" : "4 4"}
                        markerEnd={isHovered ? "url(#arrow-delete)" : "url(#arrow)"}
                        className="pointer-events-none transition-[stroke,stroke-width] duration-150"
                      />
                      {/* Delete button positioned dynamically where the mouse is on the line */}
                      {isHovered && hoveredConn && (
                        <g
                          transform={`translate(${hoveredConn.x}, ${hoveredConn.y})`}
                          className="cursor-pointer transition-transform duration-100"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteConnection(conn.sourceNodeId, conn.targetNodeId, conn.conditionPath || undefined);
                            setHoveredConn(null);
                          }}
                        >
                          <circle r="14" fill="#ef4444" fillOpacity="0.25" />
                          <circle r="9" fill="#ef4444" stroke="#ffffff" strokeWidth="2" className="shadow-sm" />
                          <path
                            d="M -3 -3 L 3 3 M 3 -3 L -3 3"
                            stroke="white"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            className="pointer-events-none"
                          />
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* Active dragging connection line */}
                {activePort && (
                  <path
                    d={drawBezier(activePort.x, activePort.y, mousePos.x, mousePos.y)}
                    fill="none"
                    stroke="#8A3CFF"
                    strokeWidth="2"
                    strokeDasharray="4 4"
                    pointerEvents="none"
                  />
                )}
              </svg>

              {/* Render Workflow Nodes (Cards) */}
              <div className="absolute top-0 left-0 w-full h-full pointer-events-none">
                {localNodes.map(node => {
                  const nodeInfo = getNodeInfo(node);
                  const NodeIcon = nodeInfo.icon;
                  const isSelected = selectedNodeId === node.id;
                  
                  const posX = node.positionX || 0;
                  const posY = node.positionY || 0;

                  const isCondition = node.nodeType === "condition";
                  const isRandomizer = node.nodeType === "randomizer";
                  const randomizerBranches = getSortedRandomizerBranches(node);
                  const isFieldOp = node.nodeType === "field_op";
                  const fieldOpMappings = (node.config.mappings as any[]) || [];
                  const isTrigger = node.nodeType === "trigger";
                  const isContent = node.nodeType === "content";
                  const isDelay = node.nodeType === "delay";
                  const isGroupManagement = node.nodeType === "group_management";
                  const groupActions = (node.config.actions as any[]) || [];

                  const nodeIssues = issuesByNode.get(node.id) || [];
                  const nodeHasError = nodeIssues.some(issue => issue.severity === "error");
                  const isHovered = hoveredNodeId === node.id;
                  const showHoverToolbar = isHovered && !draggedNodeId && !isTrigger;

                  return (
                    <div
                      key={node.id}
                      data-node-wrapper={node.id}
                      style={{
                        position: "absolute",
                        left: posX,
                        top: posY,
                        width: 320,
                        minHeight: isRandomizer
                          ? RANDOMIZER_PORT_BASE_Y + Math.max(0, randomizerBranches.length - 1) * RANDOMIZER_PORT_SPACING + 30
                          : undefined,
                        pointerEvents: "auto"
                      }}
                      onMouseDown={(e) => handleNodeMouseDown(e, node)}
                      onMouseEnter={() => handleMouseEnterNode(node.id)}
                      onMouseLeave={() => handleMouseLeaveNode(node.id)}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("button") || (e.target as HTMLElement).closest("[data-node-port]")) return;
                        if (dragMovedRef.current) { dragMovedRef.current = false; return; }
                        setSelectedNodeId(node.id);
                        setEditingNodeId(node.id);
                        setNodeEditorOpen(true);
                      }}
                      onDoubleClick={(e) => {
                        if ((e.target as HTMLElement).closest("button") || (e.target as HTMLElement).closest("[data-node-port]")) return;
                        setEditingNodeId(node.id);
                        setNodeEditorOpen(true);
                      }}
                      className={cn(
                        "rounded-xl border border-slate-200 bg-white shadow-[0_4px_12px_rgba(0,0,0,0.03)] flex flex-col transition-[border-color,box-shadow] duration-150 cursor-grab active:cursor-grabbing select-none p-4",
                        nodeIssues.length > 0 && (nodeHasError ? "border-rose-300" : "border-amber-300"),
                        isSelected && "border-[#8A3CFF] ring-2 ring-[#8A3CFF]/10"
                      )}
                    >
                      {nodeIssues.length > 0 && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => { e.stopPropagation(); openNodeEditor(node.id); }}
                          title={nodeIssues.map(issue => issue.message).join("\n")}
                          aria-label={`${nodeIssues.length} problema(s) neste bloco`}
                          className={cn(
                            "absolute -top-2.5 -left-2.5 z-30 h-6 min-w-6 px-1.5 rounded-full flex items-center justify-center gap-0.5 text-[10px] font-bold text-white shadow-sm",
                            nodeHasError ? "bg-rose-500" : "bg-amber-500"
                          )}
                        >
                          <AlertTriangle className="h-3 w-3" />
                          {nodeIssues.length}
                        </button>
                      )}
                      {/* Hover-only floating toolbar (n8n-style): duplicate/delete, hidden during drag and while selected node's dialog owns focus */}
                      {showHoverToolbar && (
                        <div
                          className="absolute -top-9 left-1/2 -translate-x-1/2 z-30 flex items-center gap-0.5 bg-white border border-slate-200 rounded-lg shadow-md p-0.5 animate-in fade-in duration-150"
                          onMouseDown={(e) => e.stopPropagation()}
                          onMouseEnter={() => {
                            if (hoverTimeoutRef.current) {
                              clearTimeout(hoverTimeoutRef.current);
                              hoverTimeoutRef.current = null;
                            }
                          }}
                        >
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 rounded-md hover:bg-slate-100 text-slate-500"
                            title="Configurar"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingNodeId(node.id);
                              setNodeEditorOpen(true);
                            }}
                          >
                            <Sliders className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 rounded-md hover:bg-slate-100 text-slate-500"
                            title="Duplicar"
                            onClick={(e) => { e.stopPropagation(); handleDuplicateNode(node.id); }}
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 rounded-md text-destructive hover:bg-destructive/10"
                            title="Excluir"
                            onClick={(e) => { e.stopPropagation(); requestDeleteNode(node.id); }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}

                      {/* Node Connection Ports */}
                      {/* Input Port (Left Handle) - Excluded for trigger node */}
                      {!isTrigger && (
                        <div
                          data-node-port="true" data-node-id={node.id} data-port-id="in"
                          onMouseUp={(e) => handlePortMouseUp(e, node.id, "in")}
                          className="absolute -left-1.5 top-[38px] h-3.5 w-3.5 rounded-full border-2 border-slate-300 bg-white hover:bg-[#8A3CFF] cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                          title="Entrada do fluxo"
                        >
                          <div className="h-1.5 w-1.5 rounded-full bg-slate-300 hover:bg-white" />
                        </div>
                      )}

                      {/* Output Port(s) (Right Handles) */}
                      {!isCondition && !isRandomizer && !isFieldOp && !isTrigger && !isContent && !isDelay && !isGroupManagement && node.nodeType !== "phone_call" && node.nodeType !== "ura" ? (
                        <>
                          <div
                            data-node-port="true" data-node-id={node.id} data-port-id="default"
                            onMouseDown={(e) => handlePortMouseDown(e, node.id, "out")}
                            className="absolute -right-1.5 top-[38px] h-3.5 w-3.5 rounded-full border-2 border-[#8A3CFF] bg-background hover:bg-[#8A3CFF] cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                            title="Saída do fluxo"
                          >
                            <div className="h-1.5 w-1.5 rounded-full bg-[#8A3CFF]" />
                          </div>
                        </>
                      ) : isCondition ? null : (node.nodeType === "phone_call" || node.nodeType === "ura") ? null : isFieldOp ? (
                        <>{/* Handles moved to inline flow inside the node body to prevent overlapping */}</>
                      ) : (
                        randomizerBranches.map((branch, i) => {
                          const portY = RANDOMIZER_PORT_BASE_Y + i * RANDOMIZER_PORT_SPACING;
                          return (
                            <Fragment key={branch.id}>
                              <div
                                data-node-port="true" data-node-id={node.id} data-port-id={branch.id}
                                onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", branch.id)}
                                style={{ top: portY }}
                                className="absolute -right-1.5 h-3.5 w-3.5 rounded-full border-2 border-fuchsia-500 bg-background hover:bg-fuchsia-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                title={branch.label}
                              >
                                <div className="h-1.5 w-1.5 rounded-full bg-fuchsia-500" />
                              </div>
                              <div
                                style={{ top: portY - 5 }}
                                className="pointer-events-none absolute left-4 right-4 flex h-6 items-center justify-between gap-2 rounded-md bg-fuchsia-50/70 px-2 text-[10px] font-semibold text-fuchsia-700"
                                title={node.config.mode === "round_robin" ? branch.label : `${branch.label} · ${branch.weight}%`}
                              >
                                <span className="min-w-0 truncate">{branch.label}</span>
                                {node.config.mode !== "round_robin" && <span className="shrink-0">{branch.weight}%</span>}
                              </div>
                            </Fragment>
                          );
                        })
                      )}

                      {isTrigger ? (
                        <div className="flex flex-col w-full text-left">
                          <div className="flex items-center gap-2 mb-2">
                            <Play className="h-5 w-5 text-emerald-500 stroke-[1.5]" fill="currentColor" />
                            <h2 className="text-xl font-bold text-slate-800 tracking-tight">Início</h2>
                          </div>
                          <p className="text-[11px] text-slate-500 mb-4 leading-relaxed font-medium">
                            O gatilho é responsável por acionar a automação. Clique para adicionar um gatilho:
                          </p>
                          
                          {(node.config.triggers as TriggerItem[] || []).map((trigger, idx) => {
                            const def = getTriggerDefinition(trigger.type);
                            const summary = def?.summaryBuilder ? def.summaryBuilder(trigger.config || {}) : undefined;
                            const title = summary?.title || def?.label || trigger.type;
                            const subtitle = summary?.subtitle || def?.description;
                            return (
                              <div 
                                key={trigger.id} 
                                className="group relative flex flex-col gap-1.5 p-3.5 border border-slate-200/90 rounded-xl bg-white shadow-sm mb-3 cursor-pointer hover:border-[#8A3CFF]/60 hover:shadow-md transition-all"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingTriggerId(trigger.id);
                                  setEditingNodeId(node.id);
                                  setNodeEditorOpen(true);
                                }}
                              >
                                {/* Floating action buttons on hover (top right overlay) */}
                                <div className="absolute top-2 right-2 flex items-center gap-0.5 bg-white/95 backdrop-blur-sm border border-slate-200/90 rounded-lg p-0.5 shadow-sm opacity-0 group-hover:opacity-100 transition-opacity z-10">
                                  {idx > 0 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        updateNodesAndSave(prev => prev.map(n => {
                                          if (n.id !== node.id) return n;
                                          const triggers = [...(n.config.triggers as TriggerItem[] || [])];
                                          const temp = triggers[idx];
                                          triggers[idx] = triggers[idx - 1];
                                          triggers[idx - 1] = temp;
                                          return {
                                            ...n,
                                            config: {
                                              ...n.config,
                                              triggers
                                            }
                                          };
                                        }));
                                      }}
                                      className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded"
                                      title="Mover para cima"
                                    >
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {idx < (node.config.triggers as TriggerItem[] || []).length - 1 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        updateNodesAndSave(prev => prev.map(n => {
                                          if (n.id !== node.id) return n;
                                          const triggers = [...(n.config.triggers as TriggerItem[] || [])];
                                          const temp = triggers[idx];
                                          triggers[idx] = triggers[idx + 1];
                                          triggers[idx + 1] = temp;
                                          return {
                                            ...n,
                                            config: {
                                              ...n.config,
                                              triggers
                                            }
                                          };
                                        }));
                                      }}
                                      className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded"
                                      title="Mover para baixo"
                                    >
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      await handleManualTriggerExecution(trigger.id);
                                    }}
                                    className="p-1 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded"
                                    title="Executar agora (teste manual)"
                                  >
                                    <Play className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      updateNodesAndSave(prev => prev.map(n => {
                                        if (n.id !== node.id) return n;
                                        const triggers = [...(n.config.triggers as TriggerItem[] || [])];
                                        const triggerToDuplicate = triggers[idx];
                                        const duplicatedTrigger = {
                                          ...triggerToDuplicate,
                                          id: crypto.randomUUID(),
                                        };
                                        triggers.splice(idx + 1, 0, duplicatedTrigger);
                                        return {
                                          ...n,
                                          config: {
                                            ...n.config,
                                            triggers
                                          }
                                        };
                                      }));
                                    }}
                                    className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded"
                                    title="Duplicar gatilho"
                                  >
                                    <Copy className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      updateNodesAndSave(prev => prev.map(n => 
                                        n.id === node.id ? { 
                                          ...n, 
                                          config: { 
                                            ...n.config, 
                                            triggers: (n.config.triggers as TriggerItem[]).filter(t => t.id !== trigger.id) 
                                          } 
                                        } : n
                                      ));
                                      updateConnectionsAndSave(prev => prev.filter(c => !(c.sourceNodeId === node.id && c.conditionPath === trigger.id)));
                                    }}
                                    className="p-1 text-slate-400 hover:text-destructive hover:bg-destructive/10 rounded"
                                    title="Remover gatilho"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>

                                <div className="flex items-start justify-between gap-2 pr-6">
                                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                    <ArrowRight className="h-4 w-4 text-slate-600 shrink-0 mt-0.5" />
                                    <div className="min-w-0 flex-1">
                                      <p className="text-xs font-bold text-slate-800 leading-snug">{title}</p>
                                      {subtitle && (
                                        <p className="text-[11px] text-slate-500 leading-snug mt-0.5 line-clamp-2">{subtitle}</p>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {trigger.dataSource && (
                                  <div className="self-end mt-1">
                                    <Badge className="bg-blue-500 hover:bg-blue-600 text-[9px] px-2 py-0.5 rounded-md font-bold text-white shadow-none">
                                      {trigger.dataSource}
                                    </Badge>
                                  </div>
                                )}
                                <div
                                  data-node-port="true" data-node-id={node.id} data-port-id={trigger.id}
                                  onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", trigger.id)}
                                  className="absolute -right-[26px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-[#8A3CFF] bg-background hover:bg-[#8A3CFF] cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                  title={`Conectar: ${def?.label || trigger.type}`}
                                >
                                  <div className="h-1.5 w-1.5 rounded-full bg-[#8A3CFF]" />
                                </div>
                              </div>
                            );
                          })}

                          <button 
                             type="button"
                             onClick={(e) => { e.stopPropagation(); setTriggerSelectorOpen(true); }}
                             className="w-full flex items-center justify-center gap-1.5 py-2.5 border-2 border-dashed border-[#8A3CFF]/30 rounded-xl text-[#8A3CFF] font-semibold hover:bg-[#8A3CFF]/5 transition-colors mb-4 text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" /> Adicionar gatilho
                          </button>
                        </div>
                      ) : isCondition ? (
                        <div className="flex flex-col w-full text-left h-full">
                          {/* Header / Title */}
                          <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-3">
                            <div className="p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-purple-600">
                              <Filter className="h-3.5 w-3.5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-xs text-slate-800 truncate">
                                Condição
                              </p>
                              <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                DECISÕES DO CRM
                              </p>
                            </div>
                          </div>

                          <p className="text-[10px] text-slate-500 mb-2 leading-relaxed font-medium">
                            Faça filtros para seguir caminhos diferentes.
                          </p>

                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                            Clique para adicionar uma condição:
                          </span>

                          {/* Condition Rules List */}
                          {(() => {
                            const rules = (Array.isArray(node.config.rules) && node.config.rules.length > 0)
                              ? (node.config.rules as any[])
                              : node.config.conditionType
                              ? [{
                                  id: "yes",
                                  category: (node.config.category as string) || "lead",
                                  conditionType: node.config.conditionType as string,
                                  parameters: (node.config.parameters as Record<string, unknown>) || {},
                                }]
                              : [];

                            return (
                              <div className="space-y-2 mb-2">
                                {rules.map((rule: any, idx: number) => {
                                  const ruleDef = getConditionDefinition(rule.conditionType);
                                  const portId = rule.id || (idx === 0 ? "yes" : `rule_${idx}`);
                                  const RuleIcon = ruleDef?.category === "deal" ? Briefcase : User;

                                  return (
                                    <div
                                      key={portId}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedNodeId(node.id);
                                        setEditingNodeId(node.id);
                                        setNodeEditorOpen(true);
                                      }}
                                      className="group relative flex flex-col gap-1 p-3 border border-slate-200 hover:border-cyan-400 rounded-xl bg-white shadow-sm cursor-pointer transition-colors"
                                    >
                                      <div className="flex items-center gap-2">
                                        <div className="p-1 rounded-md bg-purple-50 text-purple-600 shrink-0">
                                          <RuleIcon className="h-3.5 w-3.5" />
                                        </div>
                                        <div className="text-left min-w-0 flex-1">
                                          <p className="text-xs font-bold text-slate-800 truncate">
                                            {ruleDef?.label || "Condição " + (idx + 1)}
                                          </p>
                                          <p className="text-[10px] text-slate-400 truncate mt-0.5">
                                            {ruleDef?.description || "Verificação de regra"}
                                          </p>
                                        </div>
                                      </div>

                                      {/* Handle label right below */}
                                      <div className="flex justify-end mt-1">
                                        <span className="text-[9px] font-bold text-cyan-600 select-none">
                                          Se esta condição for verdadeira
                                        </span>
                                      </div>

                                      {/* Handle output port on the right edge */}
                                      <div
                                        data-node-port="true"
                                        data-node-id={node.id}
                                        data-port-id={portId}
                                        onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", portId)}
                                        className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-cyan-500 bg-background hover:bg-cyan-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                        title="Se esta condição for verdadeira"
                                      >
                                        <div className="h-1.5 w-1.5 rounded-full bg-cyan-500 hover:bg-white" />
                                      </div>
                                    </div>
                                  );
                                })}

                                {/* Add condition button */}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedNodeId(node.id);
                                    setEditingNodeId(node.id);
                                    setNodeEditorOpen(true);
                                  }}
                                  className="w-full border border-dashed border-cyan-300 hover:border-cyan-500 bg-cyan-50/20 hover:bg-cyan-50 text-cyan-600 rounded-xl p-2 font-semibold text-xs transition-colors flex items-center justify-center gap-1 my-2"
                                >
                                  <span>+ Adicionar condição</span>
                                </button>

                                {/* Fallback output handle */}
                                <div className="relative flex items-center justify-end w-full pt-1 pr-1">
                                  <span className="text-[9px] font-bold text-rose-500 select-none mr-2">
                                    Quando não atender a nenhuma condição
                                  </span>
                                  <div
                                    data-node-port="true"
                                    data-node-id={node.id}
                                    data-port-id="fallback"
                                    onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "fallback")}
                                    className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-rose-500 bg-background hover:bg-rose-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                    title="Quando não atender a nenhuma condição"
                                  >
                                    <div className="h-1.5 w-1.5 rounded-full bg-rose-500 hover:bg-white" />
                                  </div>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      ) : isFieldOp ? (
                        <div className="flex flex-col w-full text-left h-full">
                          {/* Header/Title padrão */}
                          <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-2">
                            <div className={cn("p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-emerald-500")}>
                              <GitBranch className="h-3.5 w-3.5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-xs text-slate-800 truncate">Operações de campos</p>
                            </div>
                          </div>
                          
                          <p className="text-[9px] text-slate-500 mb-2 leading-tight">
                            Realize operações de mapeamento de campos (do sistema, fonte de dados,...)
                          </p>
                          
                          {fieldOpMappings.map((mapping, idx) => (
                            <div 
                              key={mapping.id || idx} 
                              className="group relative flex flex-col gap-1 p-2 border border-slate-200 rounded-lg bg-white shadow-sm mb-2 cursor-pointer hover:border-[#8A3CFF]/50 transition-colors"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingTriggerId(mapping.id);
                                setEditingNodeId(node.id);
                                setNodeEditorOpen(true);
                              }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <ArrowRight className="h-3 w-3 text-slate-600 shrink-0" />
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold text-slate-800 truncate">Mapeamento de campo</p>
                                    <p className="text-[8px] text-slate-500 truncate">
                                      {mapping.source ? `${mapping.source} → ${mapping.targetField || 'Destino'}` : "Realiza operações de mapeamento..."}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateNodesAndSave(prev => prev.map(n => 
                                      n.id === node.id ? { 
                                        ...n, 
                                        config: { 
                                          ...n.config, 
                                          mappings: (n.config.mappings as any[]).filter(m => m.id !== mapping.id) 
                                        } 
                                      } : n
                                    ));
                                  }}
                                  className="p-1 text-slate-400 hover:text-destructive hover:bg-destructive/10 rounded-md opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                                  title="Remover mapeamento"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ))}

                          <button 
                             type="button"
                             onClick={(e) => {
                               e.stopPropagation();
                               const newMappingId = crypto.randomUUID();
                               updateNodesAndSave(prev => prev.map(n => 
                                 n.id === node.id ? { 
                                   ...n, 
                                   config: { 
                                     ...n.config, 
                                     mappings: [...((n.config.mappings as any[]) || []), { id: newMappingId }] 
                                   } 
                                 } : n
                               ));
                               setEditingTriggerId(newMappingId);
                               setEditingNodeId(node.id);
                               setNodeEditorOpen(true);
                             }}
                             className="w-full flex items-center justify-center gap-1.5 py-1.5 border border-dashed border-[#8A3CFF]/50 rounded-lg text-[#8A3CFF] font-semibold hover:bg-[#8A3CFF]/5 transition-colors mb-2 text-[9px]"
                          >
                            <Plus className="h-3 w-3" /> Adicionar mapeamento
                          </button>
                          
                          <button 
                             type="button"
                             onClick={(e) => e.stopPropagation()}
                             className="w-full flex items-center justify-center gap-1.5 py-1.5 border border-dashed border-[#8A3CFF]/50 rounded-lg text-[#8A3CFF] font-semibold hover:bg-[#8A3CFF]/5 transition-colors text-[9px]"
                          >
                            <Plus className="h-3 w-3" /> Adicionar outra operação
                          </button>
                          
                          <div className="flex flex-col mt-3 gap-2 w-full text-right relative">
                            <div className="relative flex items-center justify-end w-full">
                              <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Caso ocorrer erro na operação de campo</span>
                              <div
                                data-node-port="true" data-node-id={node.id} data-port-id="error"
                                onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "error")}
                                className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-destructive bg-background hover:bg-destructive cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                title="Caso ocorrer erro"
                              >
                                <div className="h-1.5 w-1.5 rounded-full bg-destructive" />
                              </div>
                            </div>
                            <div className="relative flex items-center justify-end w-full">
                              <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Próximo passo</span>
                              <div
                                data-node-port="true" data-node-id={node.id} data-port-id="default"
                                onMouseDown={(e) => handlePortMouseDown(e, node.id, "out")}
                                className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-blue-500 bg-background hover:bg-blue-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                title="Próximo passo"
                              >
                                <div className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                              </div>
                            </div>
                          </div>


                        </div>
                      ) : isGroupManagement ? (
                        <div className="flex flex-col w-full text-left h-full">
                          <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-2">
                            <div className={cn("p-1.5 rounded-lg text-white shrink-0 shadow-sm", NodeIcon ? nodeInfo.color : "bg-indigo-600")}>
                              {NodeIcon ? <NodeIcon className="h-3.5 w-3.5" /> : null}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-xs text-slate-800 truncate">Gestão de Grupo</p>
                            </div>
                          </div>
                          
                          <p className="text-[9px] text-slate-500 mb-2 leading-tight">
                            Execute ações de criação, edição e moderação em grupos do WhatsApp.
                          </p>
                          
                          {groupActions.map((action: any, idx: number) => (
                            <div 
                              key={action.id || idx} 
                              className="group relative flex flex-col gap-1 p-2 border border-slate-200 rounded-lg bg-white shadow-sm mb-2 cursor-pointer hover:border-[#8A3CFF]/50 transition-colors"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingTriggerId(action.id);
                                setEditingNodeId(node.id);
                                setNodeEditorOpen(true);
                              }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <ArrowRight className="h-3 w-3 text-slate-600 shrink-0" />
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold text-slate-800 truncate">{action.label || action.type}</p>
                                  </div>
                                </div>
                              </div>
                            </div>
                          ))}
                          
                          {groupActions.length === 0 && (
                            <p className="text-[9px] text-slate-500 italic mb-2">Clique para adicionar uma ação de grupo.</p>
                          )}
                          
                          <div className="flex flex-col mt-3 gap-2 w-full text-right relative">
                            <div className="relative flex items-center justify-end w-full">
                              <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Caso ocorrer erro na gestão do grupo</span>
                              <div
                                data-node-port="true" data-node-id={node.id} data-port-id="error"
                                onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "error")}
                                className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-destructive bg-background hover:bg-destructive cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                title="Caso ocorrer erro"
                              >
                                <div className="h-1.5 w-1.5 rounded-full bg-destructive" />
                              </div>
                            </div>
                            <div className="relative flex items-center justify-end w-full">
                              <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Próximo passo</span>
                              <div
                                data-node-port="true" data-node-id={node.id} data-port-id="default"
                                onMouseDown={(e) => handlePortMouseDown(e, node.id, "out")}
                                className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-blue-500 bg-background hover:bg-blue-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                title="Próximo passo"
                              >
                                <div className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                              </div>
                            </div>
                          </div>


                        </div>
                      ) : isContent ? (
                        <div className="flex flex-col w-full text-left h-full">
                          <div className="flex items-center gap-2 mb-2">
                            <MessageSquare className="h-5 w-5 text-blue-500 stroke-[1.5]" fill="currentColor" />
                            <h2 className="text-xl font-bold text-slate-800 tracking-tight">{(node.config.label as string) || "Mensagem"}</h2>
                          </div>
                          <p className="text-[11px] text-slate-500 mb-4 leading-relaxed font-medium">
                            Ações que serão executadas sequencialmente:
                          </p>
                          
                          {(((node.config.messages as any[]) || [])).map((msg, idx) => {
                            const msgDef = getNodeVisual("content", msg.type);
                            const Icon = msgDef?.icon || ArrowRight;
                            return (
                              <div 
                                key={msg.id || idx} 
                                className="group relative flex flex-col gap-2 p-3 border border-slate-200 rounded-xl bg-white shadow-sm mb-3 cursor-pointer hover:border-[#8A3CFF]/50 transition-colors"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedNodeId(node.id);
                                  setEditingNodeId(node.id);
                                  setNodeEditorOpen(true);
                                }}
                              >
                                <div className="flex items-center justify-between gap-3">
                                  <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <Icon className={cn("h-4 w-4 shrink-0", msgDef?.color ? msgDef.color.replace("bg-", "text-") : "text-slate-600")} />
                                    <div className="min-w-0">
                                      <p className="text-xs font-bold text-slate-800 truncate">{msgDef?.label || msg.type}</p>
                                      <p className="text-[10px] text-slate-500 truncate">{msg.content || msg.url || msg.question || "Clique para configurar..."}</p>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      updateNodesAndSave(prev => prev.map(n => 
                                        n.id === node.id ? { 
                                          ...n, 
                                          config: { 
                                            ...n.config, 
                                            messages: (n.config.messages as any[]).filter(m => m.id !== msg.id) 
                                          } 
                                        } : n
                                      ));
                                    }}
                                    className="p-1.5 text-slate-400 hover:text-destructive hover:bg-destructive/10 rounded-md opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                                    title="Remover ação"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                                {msg.type === "audio" && msg.url && (
                                  <WorkflowAudioPlayer url={msg.url} compact className="mt-1" />
                                )}
                                {msg.type === "image" && msg.url && (
                                  <div className="mt-1 h-14 w-full rounded-lg overflow-hidden bg-slate-100 border border-slate-200">
                                    <img src={msg.url} alt="Prévia" className="h-full w-full object-cover" />
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          <button 
                             type="button"
                             onClick={(e) => {
                               e.stopPropagation();
                               setSelectedNodeId(node.id);
                               setEditingNodeId(node.id);
                               setNodeEditorOpen(true);
                             }}
                             className="w-full flex items-center justify-center gap-1.5 py-2.5 border-2 border-dashed border-[#8A3CFF]/30 rounded-xl text-[#8A3CFF] font-semibold hover:bg-[#8A3CFF]/5 transition-colors mb-4 text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" /> Adicionar ação
                          </button>
                          
                          <div className="flex flex-col gap-2.5 w-full text-right relative mb-4">
                            {(() => {
                              const pollMsg = (((node.config.messages as any[]) || [])).find(m => m.type === "poll");
                              const rawPollOpts = (Array.isArray(pollMsg?.options) && pollMsg.options.length > 0)
                                ? pollMsg.options
                                : (Array.isArray(node.config.options) && node.config.options.length > 0)
                                  ? node.config.options
                                  : [];
                              const pollOptions = normalizePollOptions(rawPollOpts);
                              const hasPollOutputs = pollOptions.length > 0;

                              return (
                                <>
                                  {hasPollOutputs && pollOptions.map((opt, i) => (
                                    <div key={opt.id || i} className="relative flex items-center justify-end w-full min-h-[20px]">
                                      <span className="text-[9px] font-bold text-indigo-600 select-none mr-2 truncate max-w-[180px]" title={opt.label || `Opção ${i + 1}`}>
                                        {opt.label || `Opção ${i + 1}`}
                                      </span>
                                      <div
                                        data-node-port="true" data-node-id={node.id} data-port-id={opt.id}
                                        onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", opt.id)}
                                        className="absolute -right-[27.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-indigo-500 bg-background hover:bg-indigo-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                        title={`Saída: ${opt.label || `Opção ${i + 1}`}`}
                                      >
                                        <div className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                                      </div>
                                    </div>
                                  ))}

                                  {(((node.config.messages as any[]) || [])).some(m => m.type === "user_input") && (
                                    <div className="relative flex items-center justify-end w-full">
                                      <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Caso o contato não responda</span>
                                      <div
                                        data-node-port="true" data-node-id={node.id} data-port-id="timeout"
                                        onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "timeout")}
                                        className="absolute -right-[27.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-amber-500 bg-background hover:bg-amber-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                        title="Caso o contato não responda"
                                      >
                                        <div className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                      </div>
                                    </div>
                                  )}
                                  <div className="relative flex items-center justify-end w-full">
                                    <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Caso ocorrer erro no envio da mensagem</span>
                                    <div
                                      data-node-port="true" data-node-id={node.id} data-port-id="error"
                                      onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "error")}
                                      className="absolute -right-[27.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-destructive bg-background hover:bg-destructive cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                      title="Caso ocorrer erro"
                                    >
                                      <div className="h-1.5 w-1.5 rounded-full bg-destructive" />
                                    </div>
                                  </div>

                                  {!hasPollOutputs && (
                                    <div className="relative flex items-center justify-end w-full">
                                      <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Próximo passo</span>
                                      <div
                                        data-node-port="true" data-node-id={node.id} data-port-id="default"
                                        onMouseDown={(e) => handlePortMouseDown(e, node.id, "out")}
                                        className="absolute -right-[27.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-blue-500 bg-background hover:bg-blue-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                        title="Próximo passo"
                                      >
                                        <div className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                                      </div>
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </div>


                        </div>
                      ) : node.nodeType === "phone_call" ? (
                        <div className="flex flex-col w-full text-left h-full">
                          {/* Header / Title */}
                          <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-3">
                            <div className="p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-pink-600">
                              <PhoneCall className="h-3.5 w-3.5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-xs text-slate-800 truncate">
                                {(node.config.label as string) || "Ligação"}
                              </p>
                              <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                Call Panel
                              </p>
                            </div>
                          </div>

                          {/* Card Content / Description */}
                          <p className="text-[10px] text-slate-500 mb-3 leading-relaxed font-medium">
                            Configure roteiro, ações e retentativas para o Call Panel.
                          </p>

                          {/* 1. Roteiro / Quiz Block (No output port) */}
                          <div className="p-3 border border-slate-200 rounded-xl bg-white shadow-sm mb-3">
                            <div className="flex items-center gap-2">
                              <span className="text-base">📋</span>
                              <div className="text-left min-w-0 flex-1">
                                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Roteiro / Quiz</span>
                                <p className="text-xs font-bold text-slate-800 truncate">
                                  {node.config.script?.type === "quiz" ? "Quiz Interativo" : node.config.script?.content ? "Roteiro Configurado" : "Nenhum roteiro"}
                                </p>
                              </div>
                            </div>
                          </div>

                          {/* 2. Operator Actions Blocks */}
                          {(() => {
                            const actions = node.config.actions || [
                              { id: "success", label: "Sucesso", type: "success", color: "green", output: "success", requiresNote: false, finalizesCall: true, scheduleRetry: false },
                              { id: "no_success", label: "Sem Sucesso", type: "no_success", color: "red", output: "no_success", requiresNote: true, finalizesCall: true, scheduleRetry: false }
                            ];

                            return actions.map((act: any) => {
                              const isGreen = act.color === "green";
                              const isRed = act.color === "red";
                              const isAmber = act.color === "amber";
                              const isIndigo = act.color === "indigo";
                              const borderClass = isGreen ? "border-green-500 hover:bg-green-500" : isRed ? "border-red-500 hover:bg-red-500" : isAmber ? "border-amber-500 hover:bg-amber-500" : isIndigo ? "border-indigo-500 hover:bg-indigo-500" : "border-slate-500 hover:bg-slate-500";
                              const dotClass = isGreen ? "bg-green-500" : isRed ? "bg-red-500" : isAmber ? "bg-amber-500" : isIndigo ? "bg-indigo-500" : "bg-slate-500";
                              const borderOutline = isGreen ? "border-green-500/20 hover:border-green-500/40" : isRed ? "border-red-500/20 hover:border-red-500/40" : isAmber ? "border-amber-500/20 hover:border-amber-500/40" : isIndigo ? "border-indigo-500/20 hover:border-indigo-500/40" : "border-slate-200 hover:border-slate-300";
                              
                              return (
                                <div key={act.id} className={cn("group relative flex flex-col gap-1 p-3 border rounded-xl bg-white shadow-sm mb-3 cursor-pointer transition-colors", borderOutline)}>
                                  <div className="flex items-center gap-2">
                                    <span className="text-base">🎯</span>
                                    <div className="text-left min-w-0 flex-1">
                                      <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Ação do Operador</span>
                                      <p className="text-xs font-bold text-slate-800 truncate">{act.label || "Ação"}</p>
                                    </div>
                                  </div>

                                  {/* Output handle on the right edge of this specific action box! */}
                                  <div
                                    data-node-port="true" data-node-id={node.id} data-port-id={act.id}
                                    onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", act.id)}
                                    className={cn("absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 bg-background cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm", borderClass.split(" ")[0], borderClass.split(" ")[1])}
                                    title={act.label}
                                  >
                                    <div className={cn("h-1.5 w-1.5 rounded-full", dotClass)} />
                                  </div>
                                </div>
                              );
                            });
                          })()}

                          {/* 3. System Outputs / Retentativas Blocks */}
                          {(() => {
                            const systemOutputs = [
                              { id: "no_answer", label: "Não atendeu / Retentativa", border: "border-amber-500", hover: "hover:bg-amber-500", dot: "bg-amber-500", icon: "🔁", borderOutline: "border-amber-500/20 hover:border-amber-500/40" },
                              { id: "attempts_exhausted", label: "Tentativas encerradas", border: "border-indigo-500", hover: "hover:bg-indigo-500", dot: "bg-indigo-500", icon: "🚫", borderOutline: "border-indigo-500/20 hover:border-indigo-500/40" },
                              { id: "error", label: "Erro na ligação", border: "border-destructive", hover: "hover:bg-destructive", dot: "bg-destructive", icon: "⚠️", borderOutline: "border-destructive/20 hover:border-destructive/40" }
                            ];

                            return systemOutputs.map((out) => (
                              <div key={out.id} className={cn("group relative flex flex-col gap-1 p-3 border rounded-xl bg-white shadow-sm mb-3 cursor-pointer transition-colors", out.borderOutline)}>
                                <div className="flex items-center gap-2">
                                  <span className="text-base">{out.icon}</span>
                                  <div className="text-left min-w-0 flex-1">
                                    <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Resultado do Fluxo</span>
                                    <p className="text-xs font-bold text-slate-800 truncate">{out.label}</p>
                                  </div>
                                </div>

                                {/* Output handle on the right edge of this specific system output box! */}
                                <div
                                  data-node-port="true" data-node-id={node.id} data-port-id={out.id}
                                  onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", out.id)}
                                  className={cn("absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 bg-background cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm", out.border, out.hover)}
                                  title={out.label}
                                >
                                  <div className={cn("h-1.5 w-1.5 rounded-full", out.dot)} />
                                </div>
                              </div>
                            ));
                          })()}
                        </div>
                      ) : node.nodeType === "ura" ? (
                        (() => {
                          const mosId = node.config.mos?.idType === "ura" ? (node.config.mos?.mosUraId || "") : (node.config.mos?.mosCampaignId || "");
                          const isUraConfigured = !!mosId;

                          if (!isUraConfigured) {
                            return (
                              <div className="flex flex-col w-full text-left h-full">
                                {/* Header / Title */}
                                <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-3">
                                  <div className="p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-purple-600">
                                    <PhoneCall className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 justify-between">
                                      <p className="font-bold text-xs text-slate-800 truncate">
                                        {(node.config.label as string) || "URA"}
                                      </p>
                                    </div>
                                    <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                      Sem ID configurado
                                    </p>
                                  </div>
                                </div>

                                <p className="text-[10px] text-slate-500 mb-4 leading-relaxed font-medium">
                                  Informe o ID da URA/Campanha MOS BR para liberar o disparo deste node.
                                </p>

                                <div className="p-4 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 flex flex-col items-center justify-center text-center mb-4">
                                  <span className="text-xs font-semibold text-slate-600 mb-1">Clique para informar o ID MOS BR</span>
                                </div>

                                {/* Only Erro output handle */}
                                <div className="relative flex items-center justify-end w-full mb-2 pr-1">
                                  <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Erro</span>
                                  <div
                                    data-node-port="true" data-node-id={node.id} data-port-id="error"
                                    onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", "error")}
                                    className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-destructive bg-background hover:bg-destructive cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                    title="Erro"
                                  >
                                    <div className="h-1.5 w-1.5 rounded-full bg-destructive" />
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          const actions = node.config.dtmf?.actions || [];
                          const maxAttempts = node.config.attempts?.maxAttempts || 1;

                          const systemOutputs = [
                            { id: "no_digit", label: "Não digitou", border: "border-slate-500", hover: "hover:bg-slate-500", dot: "bg-slate-500", icon: "⏳", borderOutline: "border-slate-200 hover:border-slate-300" },
                            { id: "no_answer", label: "Não atendeu", border: "border-amber-500", hover: "hover:bg-amber-500", dot: "bg-amber-500", icon: "🔁", borderOutline: "border-amber-500/20 hover:border-amber-500/40" },
                            { id: "busy", label: "Ocupado", border: "border-rose-500", hover: "hover:bg-rose-500", dot: "bg-rose-500", icon: "🚫", borderOutline: "border-rose-500/20 hover:border-rose-500/40" },
                            { id: "failed", label: "Falhou", border: "border-rose-500", hover: "hover:bg-rose-500", dot: "bg-rose-500", icon: "❌", borderOutline: "border-rose-500/20 hover:border-rose-500/40" },
                            { id: "attempts_exhausted", label: "Tentativas encerradas", border: "border-indigo-500", hover: "hover:bg-indigo-500", dot: "bg-indigo-500", icon: "🚫", borderOutline: "border-indigo-500/20 hover:border-indigo-500/40" },
                            { id: "error", label: "Erro", border: "border-destructive", hover: "hover:bg-destructive", dot: "bg-destructive", icon: "⚠️", borderOutline: "border-destructive/20 hover:border-destructive/40" }
                          ];

                          const enabledSystemOutputs = systemOutputs.filter(
                            (out) => node.config.outputs?.[out.id] !== false
                          );

                          return (
                            <div className="flex flex-col w-full text-left h-full">
                              {/* Header / Title */}
                              <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-3">
                                <div className="p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-purple-600">
                                  <PhoneCall className="h-3.5 w-3.5" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-1.5 justify-between">
                                    <p className="font-bold text-xs text-slate-800 truncate">
                                      {(node.config.label as string) || "URA"}
                                    </p>
                                  </div>
                                  <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                    {node.config.mos?.idType === "ura" ? "URA MOS BR" : "Campanha MOS BR"}
                                  </p>
                                </div>
                              </div>

                              {/* Card Content / Description */}
                              <p className="text-[10px] text-slate-500 mb-3 leading-relaxed font-medium">
                                Dispare uma URA configurada na MOS BR usando o ID informado.
                              </p>

                              {/* ID MOS BR display block */}
                              <div className="p-2 border border-slate-200 rounded-xl bg-slate-50/50 mb-2 flex items-center gap-2">
                                <span className="text-xs">🆔</span>
                                <div className="text-left min-w-0 flex-1">
                                  <span className="text-[8px] font-bold uppercase tracking-wider text-slate-400">ID MOS BR</span>
                                  <p className="text-xs font-bold text-slate-800 truncate">{mosId}</p>
                                </div>
                              </div>

                              {/* DTMF Options display block */}
                              <div className="p-2 border border-slate-200 rounded-xl bg-slate-50/50 mb-2 flex items-center gap-2">
                                <span className="text-xs">🔢</span>
                                <div className="text-left min-w-0 flex-1">
                                  <span className="text-[8px] font-bold uppercase tracking-wider text-slate-400">Opções DTMF</span>
                                  <p className="text-xs font-bold text-slate-800 truncate">{actions.length} opção(ões)</p>
                                </div>
                              </div>

                              {/* Attempts display block */}
                              <div className="p-2 border border-slate-200 rounded-xl bg-slate-50/50 mb-3 flex items-center gap-2">
                                <span className="text-xs">🔁</span>
                                <div className="text-left min-w-0 flex-1">
                                  <span className="text-[8px] font-bold uppercase tracking-wider text-slate-400">Retentativas</span>
                                  <p className="text-xs font-bold text-slate-800 truncate">Até {maxAttempts} tentativa(s)</p>
                                </div>
                              </div>

                              {/* DTMF Actions Blocks */}
                              {actions.map((act: any) => (
                                <div key={act.id} className="group relative flex flex-col gap-1 p-3 border border-purple-500/20 hover:border-purple-500/40 rounded-xl bg-white shadow-sm mb-3 cursor-pointer transition-colors">
                                  <div className="flex items-center gap-2">
                                    <span className="text-base">🔢</span>
                                    <div className="text-left min-w-0 flex-1">
                                      <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Tecla {act.digit}</span>
                                      <p className="text-xs font-bold text-slate-800 truncate">{act.label || `Tecla ${act.digit}`}</p>
                                    </div>
                                  </div>

                                  {/* Output handle on the right edge */}
                                  <div
                                    data-node-port="true" data-node-id={node.id} data-port-id={act.id}
                                    onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", act.id)}
                                    className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-purple-500 bg-background hover:bg-purple-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                                    title={act.label || `Tecla ${act.digit}`}
                                  >
                                    <div className="h-1.5 w-1.5 rounded-full bg-purple-500 hover:bg-white" />
                                  </div>
                                </div>
                              ))}

                              {/* System Outputs Blocks */}
                              {enabledSystemOutputs.map((out) => (
                                <div key={out.id} className={cn("group relative flex flex-col gap-1 p-3 border rounded-xl bg-white shadow-sm mb-3 cursor-pointer transition-colors", out.borderOutline)}>
                                  <div className="flex items-center gap-2">
                                    <span className="text-base">{out.icon}</span>
                                    <div className="text-left min-w-0 flex-1">
                                      <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Resultado do Fluxo</span>
                                      <p className="text-xs font-bold text-slate-800 truncate">{out.label}</p>
                                    </div>
                                  </div>

                                  <div
                                    data-node-port="true" data-node-id={node.id} data-port-id={out.id}
                                    onMouseDown={(e) => handlePortMouseDown(e, node.id, "out", out.id)}
                                    className={cn("absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 bg-background cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm", out.border, out.hover)}
                                    title={out.label}
                                  >
                                    <div className={cn("h-1.5 w-1.5 rounded-full", out.dot)} />
                                  </div>
                                </div>
                              ))}


                            </div>
                          );
                        })()
                      ) : isDelay ? (
                        <div className="flex flex-col w-full text-left h-full">
                          {/* Header / Title */}
                          <div className="flex items-center gap-2 border-b border-slate-100 pb-2 mb-3">
                            <div className="p-1.5 rounded-lg text-white shrink-0 shadow-sm bg-amber-500">
                              <Clock className="h-3.5 w-3.5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-xs text-slate-800 truncate">
                                Delay / Espera
                              </p>
                              <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                Tempo
                              </p>
                            </div>
                          </div>

                          {/* Card Content / Description */}
                          <p className="text-[10px] text-slate-500 mb-3 leading-relaxed font-medium">
                            Aguarde um tempo antes de continuar o fluxo.
                          </p>

                          {/* Time display box */}
                          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 mb-3">
                            <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">Tempo de espera</span>
                            <span className="text-xs font-bold text-slate-800">
                              {formatDelayLabel(normalizeDelayConfig(node.config).delayMs)}
                            </span>
                          </div>

                          {/* Single output connection text */}
                          <div className="relative flex items-center justify-end w-full mt-auto mb-2 pr-1">
                            <span className="text-[8px] font-bold text-slate-500 select-none mr-2">Próximo passo</span>
                            <div
                              data-node-port="true" data-node-id={node.id} data-port-id="default"
                              onMouseDown={(e) => handlePortMouseDown(e, node.id, "out")}
                              className="absolute -right-[19.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-blue-500 bg-background hover:bg-blue-500 cursor-crosshair z-20 flex items-center justify-center transition-colors shadow-sm"
                              title="Próximo passo"
                            >
                              <div className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                            </div>
                          </div>
                          </div>
                      ) : (
                        <>
                          {/* Header/Title */}
                          {(() => {
                            const isAction = node.nodeType === "action" || isActionSubType(node.nodeType) || isActionSubType(node.config.actionType as string) || !!getActionDefinition((node.config.actionType as string) || node.nodeType);
                            const actionDef = isAction ? getActionDefinition((node.config.actionType as string) || (isActionSubType(node.nodeType) && node.nodeType !== "action" ? node.nodeType : undefined) || "create_lead") : null;
                            const condDef = isCondition ? getConditionDefinition(node.config.conditionType as string) : null;
                            const dealActionType = (node.config.actionType as string) || node.nodeType;
                            const dealParameters = (node.config.parameters as Record<string, unknown>) || node.config;
                            const pipelineId = typeof dealParameters.pipelineId === "string" ? dealParameters.pipelineId : "";
                            const stageId = typeof dealParameters.stageId === "string" ? dealParameters.stageId : "";
                            const destination = `${pipelineId ? dealDestinationNames.pipelines[pipelineId] || "Pipeline selecionada" : "Pipeline não definida"} / ${stageId ? dealDestinationNames.stages[stageId] || "Etapa selecionada" : "Etapa não definida"}`;
                            const dealPreview = ["move_deal_stage", "move_deal", "deal_move"].includes(dealActionType)
                              ? `Da etapa atual → ${destination}`
                              : ["create_deal", "deal_create"].includes(dealActionType)
                                ? `Criar negócio em ${destination}`
                                : null;

                            return (
                              <>
                                <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
                                  <div className={cn("p-1.5 rounded-lg text-white shrink-0 shadow-sm", nodeInfo.color)}>
                                    <NodeIcon className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <p className="font-bold text-xs text-slate-800 truncate">
                                      {isCondition
                                        ? (condDef?.label || (node.config.label as string) || "Condição")
                                        : isAction
                                        ? (actionDef?.label || (node.config.label as string) || "Ações")
                                        : node.nodeType === "trigger_workflow"
                                        ? ((node.config.targetWorkflowName as string) || "Ativar outro fluxo")
                                        : node.nodeType === "bulk_dispatch"
                                        ? "Disparo em massa"
                                        : node.nodeType === "notification"
                                        ? ((node.config.title as string) || "Notificação")
                                        : (isRandomizer ? nodeInfo.label : ((node.config.label as string) || nodeInfo.label))}
                                    </p>
                                    <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                      {isCondition
                                        ? (condDef ? "Leads" : "Condição")
                                        : isAction
                                        ? (actionDef?.category.toUpperCase() || "AÇÃO CRM")
                                        : node.nodeType === "trigger_workflow"
                                        ? "AUTOMAÇÃO"
                                        : node.nodeType === "bulk_dispatch"
                                        ? "DISPAROS"
                                        : node.nodeType === "notification"
                                        ? "NOTIFICAÇÃO"
                                        : nodeInfo.label}
                                    </p>
                                  </div>
                                </div>

                                {/* Card Content / Description */}
                                {(!isRandomizer || randomizerBranches.length === 0) && <div
                                  className="pt-2 text-[10px] text-slate-500 font-medium line-clamp-2 min-h-[30px]"
                                  title={dealPreview || undefined}
                                >
                                  {isCondition ? (
                                    condDef?.description || "Clique para selecionar e configurar esta regra..."
                                  ) : dealPreview ? (
                                    dealPreview
                                  ) : isAction ? (
                                    actionDef?.description || "Clique para selecionar e configurar esta ação..."
                                  ) : isRandomizer ? (
                                    "Clique para configurar as ramificações..."
                                  ) : node.nodeType === "status" ? (
                              (() => {
                                const statusType = (node.config.statusType as string) || "text";
                                const isScheduled = node.config.scheduleType === "schedule";
                                const scheduleLabel = isScheduled ? " (Agendado)" : "";
                                if (statusType === "text") {
                                  return `[Texto] ${node.config.content || "Sem texto"}${scheduleLabel}`;
                                } else {
                                  const label = statusType === "image" ? "Imagem" : "Vídeo";
                                  return `[${label}] ${node.config.caption || node.config.url || "Sem mídia"}${scheduleLabel}`;
                                }
                              })()
                            ) : node.nodeType === "trigger_workflow" ? (
                              node.config.targetWorkflowName ? (
                                <span className="text-slate-700 font-medium">
                                  Disparar: <strong>{String(node.config.targetWorkflowName)}</strong>
                                </span>
                              ) : (
                                "Clique para selecionar o workflow..."
                              )
                            ) : node.nodeType === "bulk_dispatch" ? (
                              (() => {
                                const source = (node.config.audienceSource as string) || "group_campaign";
                                const names = source === "tags"
                                  ? ((node.config.tags as string[]) || [])
                                  : ((node.config.groupCampaignNames as string[]) || []);
                                const wfName = node.config.targetWorkflowName as string;
                                if (names.length === 0 || !wfName) return "Clique para escolher o público e o fluxo...";
                                return (
                                  <span className="text-slate-700 font-medium">
                                    {source === "tags" ? "Tags" : "Grupos"}: <strong>{names.join(", ")}</strong> → {wfName}
                                  </span>
                                );
                              })()
                            ) : node.nodeType === "notification" ? (
                              <span className="text-slate-600 line-clamp-2">
                                {(node.config.message as string) || "Clique para configurar a notificação..."}
                              </span>
                            ) : (
                              (() => {
                                if (node.nodeType === "content" && Array.isArray(node.config.messages) && node.config.messages.length > 0) {
                                  const msg = node.config.messages[0];
                                  const text = msg.content || msg.question || msg.url || msg.caption;
                                  if (text) {
                                    return `${node.config.messages.length} ação(ões): ${text}`;
                                  }
                                  return `${node.config.messages.length} ação(ões)`;
                                }
                                return node.config.content ? (node.config.content as string) :
                                node.config.question ? (node.config.question as string) :
                                node.config.url ? (node.config.url as string) :
                                node.config.seconds || node.config.minutes || node.config.hours || node.config.days ?
                                    `Aguardar ${node.config.days || 0}d ${node.config.hours || 0}h ${node.config.minutes || 0}m` :
                                    "Clique para configurar o bloco...";
                                  })()
                                )}
                              </div>}
                            </>
                          );
                        })()}
                      </>
                    )}


                      


                      {/* Card footer: node order only — editing is now a click on the card body, deletion lives in the hover toolbar */}
                      {!isRandomizer && <div className="flex items-center justify-between border-t border-slate-100 pt-2 mt-2">
                        <span className="text-[8px] font-bold text-slate-400/60 font-mono">NODE #{node.nodeOrder + 1}</span>
                      </div>}
                    </div>
                  );
                })}
              </div>

            </div>
          </div>
        </div>
      </div>
      )}

      {pendingConnectionDrop && (
        <FloatingNodePicker
          nodeCategories={categories}
          anchorScreenPos={{ x: pendingConnectionDrop.screenX, y: pendingConnectionDrop.screenY }}
          onPick={handleFloatingPickerPick}
          onCancel={handleFloatingPickerCancel}
        />
      )}

      {/* Delete node confirmation */}
      <AlertDialog open={!!nodeIdPendingDelete} onOpenChange={(open) => { if (!open) setNodeIdPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir este node?</AlertDialogTitle>
            <AlertDialogDescription>
              As conexões vinculadas também serão removidas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDeleteNode} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Excluir node
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Central n8n-style Node Editor Modal */}
      {editingNodeId && (
        <NodeEditorModal
          isOpen={nodeEditorOpen}
          onClose={() => {
            setNodeEditorOpen(false);
            setEditingNodeId(null);
            setEditingTriggerId(undefined);
          }}
          nodeId={editingNodeId}
          activeTriggerId={editingTriggerId}
          topOffset={workflowHeaderBottom}
          nodes={localNodes}
          connections={localConnections}
          onUpdateNodeConfig={(id, config) => {
            updateNodesAndSave(prev => prev.map(n => n.id === id ? { ...n, config } : n));
          }}
          onSaveWorkflow={handleSaveAll}
          isSavingWorkflow={isSaving}
          isUnsavedWorkflow={autoSaveStatus === "idle"}
          mode={mode === "executions" ? "dispatch" : isGroup ? "group" : "dispatch"}
          isGroup={isGroup}
          sequenceId={sequenceId}
          campaignId={campaignId}
          onManualSendNode={onManualSendNode}
        />
      )}

      <WorkflowSettingsModal
        isOpen={workflowSettingsOpen}
        onClose={() => setWorkflowSettingsOpen(false)}
        config={localWorkflowConfig}
        onChange={(newConfig) => updateWorkflowConfigAndSave(() => newConfig)}
        isGroup={!!campaignId}
        campaignId={campaignId}
      />

      <WorkflowWhatsAppPreviewModal
        open={previewModalOpen}
        onOpenChange={setPreviewModalOpen}
        nodes={localNodes}
        connections={localConnections}
        workflowName={sequenceName}
      />
    </div>
  );
}
