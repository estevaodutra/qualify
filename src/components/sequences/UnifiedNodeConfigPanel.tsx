import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { LocalNode, RandomizerBranch, PollOption, normalizePollOptions, LocalConnection } from "./shared-types";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/ui/rich-text-editor";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel, SelectSeparator } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { toCanonicalPayload } from "@/lib/workflows/canonicalPayload";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import {
  Plus, Trash2, Zap, Play, Send,
  MessageSquare, Clock, GitBranch, Bell, Link2,
  Image, Video, Music, FileText, Smile,
  BarChart3, MousePointerClick, List, MapPin, Contact, Calendar,
  Pencil, ImageIcon, UserPlus, UserMinus, ShieldAlert, ShieldCheck, ShieldPlus, ShieldMinus, Settings, CircleDot,
  Shuffle, Tag, Award, Sliders, Sparkles, Info, RefreshCw, HelpCircle,
  ChevronDown, CheckCircle2, ArrowUp, ArrowDown, Copy, PhoneCall,
  Workflow, FolderPlus, SendHorizontal, Megaphone
} from "lucide-react";
import { BulkDispatchConfig } from "./BulkDispatchConfig";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { getNodeBlockDefinition, getDefaultConfigForSubType, isActionSubType } from "./nodeDefinitions";
import { VariablePicker as BaseVariablePicker } from "./VariablePicker";
import { normalizeDelayConfig, toDelayMs, formatDelayLabel, fromDelayMs, DelayUnit } from "@/lib/workflows/delay";
import { MediaUploader } from "@/components/group-campaigns/sequences/MediaUploader";
import { WorkflowAudioPlayer } from "./WorkflowAudioPlayer";
import { WorkflowVideoPlayer } from "./WorkflowVideoPlayer";
import { useCallOperators } from "@/hooks/useCallOperators";
import { useCallCampaigns } from "@/hooks/useCallCampaigns";
import { getConditionDefinition } from "./conditions/conditionRegistry";
import { ConditionSelectorModal } from "./conditions/ConditionSelectorModal";
import { ConditionEditors } from "./conditions/ConditionEditors";
import { getActionDefinition } from "./actions/actionRegistry";
import { ActionSelectorModal } from "./actions/ActionSelectorModal";
import { ActionEditors } from "./actions/ActionEditors";
import { useWorkflowDefinitions, isActionTriggerWorkflow } from "@/hooks/useWorkflowDefinitions";
import { useDepartments } from "@/hooks/useDepartments";
import { useCompanyMembers } from "@/hooks/useCompanyMembers";
import { useGroupFolders } from "@/hooks/useGroupFolders";

function formatWhatsAppText(text: string) {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

  const formatted = escaped
    .replace(/\*(.*?)\*/g, '<strong>$1</strong>')
    .replace(/_(.*?)_/g, '<em>$1</em>')
    .replace(/~(.*?)~/g, '<del>$1</del>')
    .replace(/```(.*?)```/gs, '<code class="bg-muted px-1 py-0.5 rounded text-xs">$1</code>');
  return <div dangerouslySetInnerHTML={{ __html: formatted }} />;
}

// Convert WhatsApp markdown to HTML for Tiptap editor
function waMarkdownToHtml(text: string): string {
  if (!text) return "<p></p>";
  // Normalize: colapsa 3+ newlines consecutivas em 2 (1 linha em branco)
  const normalized = text.replace(/\n{3,}/g, "\n\n");
  return normalized
    .split("\n")
    .map(line => {
      const html = line
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/```([^`]*)```/g, "<code>$1</code>")
        .replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>")
        .replace(/_([^_\n]+)_/g, "<em>$1</em>")
        .replace(/~([^~\n]+)~/g, "<s>$1</s>");
      return `<p>${html || "<br>"}</p>`;
    })
    .join("");
}

// Convert Tiptap HTML back to WhatsApp markdown for storage
function htmlToWaMarkdown(html: string): string {
  if (!html) return "";
  return html
    .replace(/<strong>([\s\S]*?)<\/strong>/g, "*$1*")
    .replace(/<b>([\s\S]*?)<\/b>/g, "*$1*")
    .replace(/<em>([\s\S]*?)<\/em>/g, "_$1_")
    .replace(/<i>([\s\S]*?)<\/i>/g, "_$1_")
    .replace(/<s>([\s\S]*?)<\/s>/g, "~$1~")
    .replace(/<del>([\s\S]*?)<\/del>/g, "~$1~")
    .replace(/<code>([\s\S]*?)<\/code>/g, "```$1```")
    // Parágrafo vazio (com ou sem <br>) → linha em branco ANTES das fronteiras
    .replace(/<p>(?:\s*<br\s*\/?>)?\s*<\/p>/g, "\n\n")
    // Fronteiras entre parágrafos não-vazios (sem \s* para não absorver os \n\n acima)
    .replace(/<\/p><p>/g, "\n")
    .replace(/<p>/g, "").replace(/<\/p>/g, "")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface UnifiedNodeConfigPanelProps {
  node: LocalNode;
  onUpdate: (config: Record<string, unknown>) => void;
  onClose: () => void;
  open: boolean;
  mode: "group" | "dispatch";
  isGroup?: boolean;
  onManualSend?: () => void;
  isSendingManual?: boolean;
  nodes?: LocalNode[];
  renderMediaUploader?: (props: {
    mediaType: string;
    currentUrl: string;
    onUpload: (url: string, filename?: string) => void;
    onUrlChange: (url: string) => void;
    placeholder: string;
  }) => React.ReactNode;
  renderPollActionDialog?: (props: {
    open: boolean;
    onClose: () => void;
    optionIndex: number;
    optionText: string;
    currentAction: unknown;
    onSave: (action: unknown) => void;
  }) => React.ReactNode;
  getOptionAction?: (node: LocalNode, index: number) => unknown;
  getActionIconColor?: (actionType?: string) => string;
  onDeleteConnection?: (sourceNodeId: string, conditionPath: string) => void;
  connections?: LocalConnection[];
  sequenceId?: string;
  referencePayload?: any;
}

const NODE_TITLES: Record<string, { title: string; icon: React.ElementType }> = {
  message: { title: "Texto", icon: MessageSquare },
  image: { title: "Imagem", icon: Image },
  video: { title: "Vídeo", icon: Video },
  audio: { title: "Áudio", icon: Music },
  document: { title: "Documento", icon: FileText },
  sticker: { title: "Figurinha", icon: Smile },
  poll: { title: "Enquete", icon: BarChart3 },
  buttons: { title: "Botões", icon: MousePointerClick },
  list: { title: "Lista", icon: List },
  location: { title: "Localização", icon: MapPin },
  contact: { title: "Contato", icon: Contact },
  event: { title: "Evento", icon: Calendar },
  delay: { title: "Delay", icon: Clock },
  condition: { title: "Condição", icon: GitBranch },
  randomizer: { title: "Randomizador", icon: Shuffle },
  notify: { title: "Notificar", icon: Bell },
  webhook: { title: "Webhook", icon: Link2 },
  webhook_forward: { title: "Enviar p/ Webhook", icon: Send },
  group_create: { title: "Criar Grupo", icon: Plus },
  group_rename: { title: "Renomear Grupo", icon: Pencil },
  group_photo: { title: "Alterar Foto", icon: ImageIcon },
  group_description: { title: "Alterar Descrição", icon: FileText },
  group_add_participant: { title: "Adicionar Participante", icon: UserPlus },
  group_remove_participant: { title: "Remover Participante", icon: UserMinus },
  group_promote_admin: { title: "Promover Admin", icon: ShieldPlus },
  group_remove_admin: { title: "Remover Admin", icon: ShieldMinus },
  group_settings: { title: "Configurações do Grupo", icon: Settings },
  status_image: { title: "Status Imagem", icon: CircleDot },
  status_video: { title: "Status Vídeo", icon: CircleDot },
  content: { title: "Conteúdo", icon: MessageSquare },
  action: { title: "Ação", icon: Tag },
  create_lead: { title: "Criar Lead", icon: UserPlus },
  delete_lead: { title: "Deletar Lead", icon: UserMinus },
  create_deal: { title: "Criar Negócio", icon: Award },
  move_deal_stage: { title: "Mover Negócio", icon: Award },
  tag_add: { title: "Adicionar Tag", icon: Tag },
  tag_remove: { title: "Remover Tag", icon: Tag },
  deal_move: { title: "Mover Negócio", icon: Award },
  channel_select: { title: "Selecionar Canal", icon: Send },
  field_op: { title: "Mapeamento de Campos", icon: Sliders },
  api_call: { title: "API", icon: Link2 },
  ai_agent: { title: "AI Assistant", icon: Sparkles },
  js_code: { title: "Executar JavaScript", icon: Sliders },
  phone_call: { title: "Ligação", icon: PhoneCall },
  ura: { title: "URA", icon: PhoneCall },
  trigger_workflow: { title: "Ativar outro fluxo", icon: Workflow },
  bulk_dispatch: { title: "Disparo em massa", icon: Megaphone },
};

const QUICK_DELAYS = [
  { label: "15s", value: 15, unit: "seconds" },
  { label: "30s", value: 30, unit: "seconds" },
  { label: "1min", value: 1, unit: "minutes" },
  { label: "5min", value: 5, unit: "minutes" },
  { label: "15min", value: 15, unit: "minutes" },
  { label: "30min", value: 30, unit: "minutes" },
  { label: "1h", value: 1, unit: "hours" },
  { label: "2h", value: 2, unit: "hours" },
  { label: "1d", value: 1, unit: "days" },
];

const WEEKDAY_LABELS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const SENDABLE_NODE_TYPES = [
  "message", "image", "video", "audio", "document", "sticker",
  "buttons", "list", "poll", "location", "contact", "event",
  "status", "status_image", "status_video",
  "group_create", "group_rename", "group_photo", "group_description",
  "group_add_participant", "group_remove_participant",
  "group_promote_admin", "group_remove_admin", "group_settings",
];

function NodeScheduleSection({
  config,
  onUpdateConfig,
  onManualSend,
  isSendingManual,
  nodeType,
}: {
  config: Record<string, unknown>;
  onUpdateConfig: (key: string, value: unknown) => void;
  onManualSend?: () => void;
  isSendingManual?: boolean;
  nodeType: string;
}) {
  if (!SENDABLE_NODE_TYPES.includes(nodeType)) return null;

  const schedule = (config.schedule as {
    enabled?: boolean; scheduleType?: string;
    days?: number[]; times?: string[];
    fixedDate?: string; fixedTime?: string;
    delayValue?: number; delayUnit?: string; delayTime?: string;
  }) || {};
  const enabled = schedule.enabled || false;
  const scheduleType = schedule.scheduleType || "recurring";
  const days = schedule.days || [];
  const times = schedule.times || [];

  const updateSchedule = (patch: Partial<typeof schedule>) => {
    onUpdateConfig("schedule", { ...schedule, ...patch });
  };

  const toggleDay = (day: number) => {
    const newDays = days.includes(day) ? days.filter(d => d !== day) : [...days, day].sort();
    updateSchedule({ days: newDays });
  };

  const addTime = () => {
    updateSchedule({ times: [...times, "09:00"] });
  };

  const removeTime = (index: number) => {
    updateSchedule({ times: times.filter((_, i) => i !== index) });
  };

  const updateTime = (index: number, value: string) => {
    const newTimes = [...times];
    newTimes[index] = value;
    updateSchedule({ times: newTimes });
  };

  return (
    <>
      <Separator />
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label className="text-sm font-medium">Agendar envio</Label>
            <p className="text-xs text-muted-foreground">Definir quando esta mensagem será enviada</p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={checked => updateSchedule({ enabled: checked })}
          />
        </div>

        {enabled && (
          <div className="space-y-3 pl-1">
            {/* Schedule type selector */}
            <div className="space-y-1.5">
              <Label className="text-xs">Tipo de agendamento</Label>
              <Select value={scheduleType} onValueChange={v => updateSchedule({ scheduleType: v })}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="fixed">📅 Data e hora fixa</SelectItem>
                  <SelectItem value="delay">⏱️ Delay relativo</SelectItem>
                  <SelectItem value="recurring">🔄 Recorrente (dias da semana)</SelectItem>
                  <SelectItem value="recurring_month">📅 Recorrente (dia do mês)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* FIXED */}
            {scheduleType === "fixed" && (
              <div className="space-y-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">Data</Label>
                  <Input
                    type="date"
                    value={(schedule.fixedDate as string) || ""}
                    onChange={e => updateSchedule({ fixedDate: e.target.value })}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Hora</Label>
                  <Input
                    type="time"
                    value={(schedule.fixedTime as string) || "09:00"}
                    onChange={e => updateSchedule({ fixedTime: e.target.value })}
                    className="h-8 text-xs"
                  />
                </div>
              </div>
            )}

            {/* DELAY */}
            {scheduleType === "delay" && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Valor</Label>
                    <Input
                      type="number"
                      min={1}
                      value={(schedule.delayValue as number) || 1}
                      onChange={e => updateSchedule({ delayValue: Number(e.target.value) })}
                      className="h-8 text-xs w-20"
                    />
                  </div>
                  <div className="space-y-1 flex-1">
                    <Label className="text-xs">Unidade</Label>
                    <Select value={(schedule.delayUnit as string) || "days"} onValueChange={v => updateSchedule({ delayUnit: v })}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="minutes">Minutos</SelectItem>
                        <SelectItem value="hours">Horas</SelectItem>
                        <SelectItem value="days">Dias</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Horário</Label>
                    <Input
                      type="time"
                      value={(schedule.delayTime as string) || "08:00"}
                      onChange={e => updateSchedule({ delayTime: e.target.value })}
                      className="h-8 text-xs w-24"
                    />
                  </div>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  💡 Enviado após {(schedule.delayValue as number) || 1} {(schedule.delayUnit as string) === "minutes" ? "min" : (schedule.delayUnit as string) === "hours" ? "h" : "dias"} da entrada na campanha
                </p>
              </div>
            )}

            {/* RECURRING OR RECURRING_MONTH */}
            {(scheduleType === "recurring" || scheduleType === "recurring_month") && (
              <>
                <div className="space-y-1.5">
                  <Label className="text-xs">
                    {scheduleType === "recurring" ? "Dias da semana" : "Dias do mês"}
                  </Label>
                  {scheduleType === "recurring" ? (
                    <div className="flex flex-wrap gap-1">
                      {WEEKDAY_LABELS.map((label, idx) => (
                        <Badge
                          key={idx}
                          variant={days.includes(idx) ? "default" : "outline"}
                          className="cursor-pointer text-xs px-2 py-1 select-none"
                          onClick={() => toggleDay(idx)}
                        >
                          {label}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-7 gap-1">
                      {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                        <Badge
                          key={day}
                          variant={days.includes(day) ? "default" : "outline"}
                          className="cursor-pointer text-[10px] px-0 h-6 w-full flex items-center justify-center select-none"
                          onClick={() => toggleDay(day)}
                        >
                          {day}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Horários</Label>
                    <Button variant="ghost" size="sm" className="h-6 px-2" onClick={addTime}>
                      <Plus className="h-3 w-3 mr-1" /> Horário
                    </Button>
                  </div>
                  {times.map((time, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <Input
                        type="time"
                        value={time}
                        onChange={e => updateTime(idx, e.target.value)}
                        className="h-8 text-xs flex-1"
                      />
                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => removeTime(idx)}>
                        <Trash2 className="h-3 w-3 text-destructive" />
                      </Button>
                    </div>
                  ))}
                  {times.length === 0 && (
                    <p className="text-xs text-muted-foreground italic">Nenhum horário definido</p>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {onManualSend && (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={onManualSend}
            disabled={isSendingManual}
          >
            <Play className="h-4 w-4 mr-2" />
            {isSendingManual ? "Disparando..." : "Disparar agora"}
          </Button>
        )}
      </div>
    </>
  );
}

function extractPaths(obj: any, prefix = ""): string[] {
  if (!obj || typeof obj !== "object") return [];
  let paths: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const currentPath = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      paths.push(...extractPaths(value, currentPath));
    } else {
      paths.push(currentPath);
    }
  }
  return paths;
}

function getValueFromPath(obj: any, path: string): string {
  if (!obj || !path) return "";
  const parts = path.split(".");
  let current = obj;
  for (const part of parts) {
    if (current && typeof current === "object" && part in current) {
      current = current[part];
    } else {
      return "";
    }
  }
  if (current === undefined || current === null) return "";
  if (typeof current === "object") return JSON.stringify(current);
  return String(current);
}

export function UnifiedNodeConfigPanel({
  node,
  onUpdate,
  onClose,
  open,
  mode,
  isGroup: isGroupProp,
  onManualSend,
  isSendingManual,
  renderMediaUploader,
  renderPollActionDialog,
  getOptionAction,
  getActionIconColor,
  getActionLabel,
  nodes,
  onDeleteConnection,
  connections,
  sequenceId,
  referencePayload: referencePayloadProp,
}: UnifiedNodeConfigPanelProps) {
  const { toast } = useToast();
  const [optionToDelete, setOptionToDelete] = useState<{ index: number; id: string; label: string } | null>(null);
  const [actionDialogOpen, setActionDialogOpen] = useState(false);
  const [editingOptionIndex, setEditingOptionIndex] = useState<number | null>(null);

  const [isPopupOpen, setIsPopupOpen] = useState(open);
  const [activeUraTab, setActiveUraTab] = useState<"audio" | "dtmf" | "attempts" | "outputs">("audio");
  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const [registeredUras, setRegisteredUras] = useState<any[]>([]);
  const [isSubmittingUra, setIsSubmittingUra] = useState(false);

  useEffect(() => {
    supabase
      .from("ura_campaigns")
      .select("id, name, mos_campaign_id")
      .order("name", { ascending: true })
      .then(({ data, error }) => {
        if (!error && data) {
          setRegisteredUras(data.filter((u: any) => u.mos_campaign_id));
        }
      });
  }, []);

  useEffect(() => {
    setIsPopupOpen(open);
  }, [open, node.id]);

  const { activeCompanyId } = useCompany();
  const { operators = [] } = useCallOperators();
  const { campaigns = [] } = useCallCampaigns();
  const { departments = [] } = useDepartments();
  const { members: companyMembers = [] } = useCompanyMembers();
  const { folders: groupFolders = [] } = useGroupFolders();

  const [customFieldsMetadata, setCustomFieldsMetadata] = useState<any[]>([]);
  const [pipelineStages, setPipelineStages] = useState<any[]>([]);
  const [activeInstances, setActiveInstances] = useState<any[]>([]);
  const [conditionModalOpen, setConditionModalOpen] = useState(false);
  const [actionModalOpen, setActionModalOpen] = useState(false);

  useEffect(() => {
    const fetchPanelData = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;

        // Fetch custom fields
        const { data: fields } = await supabase
          .from("custom_fields_metadata")
          .select("*, custom_field_options(*)")
          .order("name", { ascending: true });
        if (fields) {
          const normalized = fields.map((f: any) => ({
            ...f,
            options: (Array.isArray(f.custom_field_options) && f.custom_field_options.length > 0)
              ? f.custom_field_options.map((o: any) => o.value || o.label)
              : f.options || []
          }));
          setCustomFieldsMetadata(normalized);
        }

        // Fetch pipeline stages
        const { data: stages } = await supabase
          .from("pipeline_stages")
          .select("*")
          .order("order_index", { ascending: true });
        if (stages) setPipelineStages(stages);

        // Fetch WhatsApp instances
        let instancesQuery = supabase
          .from("instances")
          .select("id, name, phone, status")
          .order("name", { ascending: true });

        if (activeCompanyId) {
          instancesQuery = instancesQuery.eq("company_id", activeCompanyId);
        } else {
          instancesQuery = instancesQuery.eq("user_id", user.id).is("company_id", null);
        }

        const { data: insts } = await instancesQuery;
        if (insts) setActiveInstances(insts);
      } catch (err) {
        console.error("Error loading UnifiedNodeConfigPanel resources:", err);
      }
    };

    fetchPanelData();
  }, [node.nodeType, activeCompanyId]);

  const { definitions: workflows = [], isLoading: isWorkflowsLoading } = useWorkflowDefinitions();

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const editingMessage = editingMessageId && Array.isArray(node.config.messages)
    ? node.config.messages.find((m: any) => m.id === editingMessageId)
    : null;

  const isActionNode = node.nodeType === "action" || isActionSubType(node.nodeType) || isActionSubType(node.config?.actionType as string) || !!getActionDefinition((node.config?.actionType as string) || node.nodeType);

  // "content"/"action" nodes carry their real sub-type inside config
  // (contentType/actionType) — resolvedNodeType lets every existing per-type
  // block below key off the sub-type transparently, whether the node arrived
  // here as a lifted "content"/"action" node (new canvas) or as a raw legacy
  // node_type (dispatch builder, timeline builder, or an already-saved node
  // predating the consolidation).
  const resolvedNodeType = node.nodeType === "content"
    ? "content"
    : isActionNode
    ? "action"
    : node.nodeType;

  const nodeInfo = NODE_TITLES[resolvedNodeType] || NODE_TITLES[node.nodeType] || NODE_TITLES.message;
  const Icon = nodeInfo.icon;

  const currentConfig = node.config;

  const updateMultipleConfigs = (updates: Record<string, unknown>) => {
    onUpdate({ ...node.config, ...updates });
  };

  const updateConfig = (key: string, value: unknown) => {
    updateMultipleConfigs({ [key]: value });
  };

  const isGroup = isGroupProp !== undefined ? isGroupProp : mode === "group";

  const triggerNode = nodes?.find(n => n.nodeType === "trigger" || n.nodeType === "webhook");
  const extractedReferencePayload = (triggerNode?.config?.triggerConfig as any)?.referencePayload 
    || (triggerNode?.config?.triggers as any[])?.find((t: any) => t?.config?.referencePayload)?.config?.referencePayload
    || (triggerNode?.config as any)?.referencePayload
    || (node.config?.referencePayload);
  const referencePayload = referencePayloadProp || extractedReferencePayload;
  const triggerName = triggerNode?.config?.triggerType === "webhook" ? "Webhook 1" : "Webhook 1";

  const VariablePicker = (props: React.ComponentProps<typeof BaseVariablePicker>) => (
    <BaseVariablePicker
      referencePayload={referencePayload}
      sequenceId={sequenceId}
      triggerName={triggerName}
      {...props}
    />
  );

  if (resolvedNodeType === "ura") {
    const mosConfig = {
      mosCampaignId: "",
      mosUraId: "",
      idType: "campaign",
      configuredExternally: true,
      ...(currentConfig.mos || {})
    };
    if (!mosConfig.idType) {
      mosConfig.idType = mosConfig.mosUraId ? "ura" : "campaign";
    }

    const dtmf = currentConfig.dtmf || { enabled: true, timeoutSeconds: 10, maxDigits: 1, actions: [] };
    const attempts = currentConfig.attempts || { enabled: true, maxAttempts: 2, retryDelayMs: 3600000, retryOn: ["no_answer", "busy", "failed"], businessHoursOnly: true };
    const outputs = currentConfig.outputs || { no_digit: true, no_answer: true, busy: true, failed: true, attempts_exhausted: true, error: true };

    const updateDtmf = (key: string, val: any) => {
      updateConfig("dtmf", { ...dtmf, [key]: val });
    };

    const updateAttempts = (key: string, val: any) => {
      updateConfig("attempts", { ...attempts, [key]: val });
    };

    const updateOutputs = (key: string, val: boolean) => {
      updateConfig("outputs", { ...outputs, [key]: val });
    };

    const handleIdChange = (val: string) => {
      if (mosConfig.idType === "ura") {
        updateConfig("mos", { ...mosConfig, mosUraId: val, mosCampaignId: "" });
      } else {
        updateConfig("mos", { ...mosConfig, mosCampaignId: val, mosUraId: "" });
      }
    };

    const handleIdTypeChange = (newType: string) => {
      const currentId = newType === "campaign" ? (mosConfig.mosUraId || "") : (mosConfig.mosCampaignId || "");
      if (newType === "campaign") {
        updateConfig("mos", { ...mosConfig, idType: newType, mosCampaignId: currentId, mosUraId: "" });
      } else {
        updateConfig("mos", { ...mosConfig, idType: newType, mosUraId: currentId, mosCampaignId: "" });
      }
    };

    const currentIdValue = mosConfig.idType === "ura" ? (mosConfig.mosUraId || "") : (mosConfig.mosCampaignId || "");

    const addDtmfAction = () => {
      const actions = dtmf.actions || [];
      const existingDigits = actions.map((a: any) => a.digit);
      let nextDigit = "1";
      for (let i = 1; i <= 9; i++) {
        if (!existingDigits.includes(String(i))) {
          nextDigit = String(i);
          break;
        }
      }
      
      const newId = `dtmf_${nextDigit}`;
      const newAction = {
        id: newId,
        digit: nextDigit,
        label: `Opção ${nextDigit}`,
        output: newId,
        actionType: "workflow_output",
        actionConfig: {}
      };
      
      updateDtmf("actions", [...actions, newAction]);
    };

    const removeDtmfAction = (index: number) => {
      const actions = dtmf.actions || [];
      const updated = actions.filter((_: any, idx: number) => idx !== index);
      updateDtmf("actions", updated);
    };

    const updateDtmfActionField = (index: number, key: string, val: any) => {
      const actions = dtmf.actions || [];
      const updated = actions.map((act: any, idx: number) => {
        if (idx === index) {
          const u = { ...act, [key]: val };
          if (key === "digit") {
            u.id = `dtmf_${val}`;
            u.output = `dtmf_${val}`;
          }
          return u;
        }
        return act;
      });
      updateDtmf("actions", updated);
    };

    return (
      <>
        <div className="flex flex-col p-5 text-center space-y-4">
          <div className="mx-auto p-3 rounded-full bg-purple-50 border border-purple-100 text-purple-600">
            <PhoneCall className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-slate-800">Parâmetros de URA</h4>
            <p className="text-xs text-muted-foreground leading-relaxed">
              O nó de URA possui configurações de ID MOS BR, Teclas de Interação e Retentativas.
            </p>
          </div>
          <Button
            type="button"
            className="w-full text-xs h-9 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-semibold flex items-center justify-center gap-1.5 shadow-sm"
            onClick={() => setIsPopupOpen(true)}
          >
            <Sliders className="h-3.5 w-3.5" /> Configurar no Pop-up
          </Button>
        </div>

        <Dialog open={isPopupOpen} onOpenChange={(v) => { if (!v) { setIsPopupOpen(false); onClose(); } }}>
          <DialogContent className="max-w-2xl w-[90vw] p-6 rounded-2xl bg-white border border-slate-100 shadow-2xl overflow-y-auto max-h-[90vh]">
            <DialogHeader className="border-b pb-4 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-600 text-white shadow-sm">
                  <PhoneCall className="h-5 w-5" />
                </div>
                <div>
                  <DialogTitle className="text-lg font-bold text-slate-800">Configurar Bloco de URA</DialogTitle>
                  <p className="text-xs text-muted-foreground font-medium">Configure o ID da URA/Campanha MOS BR, teclas DTMF de teclado e retentativas automáticas.</p>
                </div>
              </div>
            </DialogHeader>

            <div className="space-y-6">
              {/* Identificação do Nó */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Identificação do Nó</Label>
                <Input
                  value={(node.config.label as string) || "URA"}
                  onChange={(e) => updateConfig("label", e.target.value)}
                  placeholder="Ex: URA Atendimento"
                  className="rounded-xl border-slate-200"
                />
              </div>

              {/* ID MOS BR Section */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/60 space-y-4">
                <p className="text-xs text-slate-600">Configure a URA usando o ID configurado na MOS BR.</p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="md:col-span-2 space-y-2">
                    <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">ID da URA/Campanha MOS BR</Label>
                    <Input
                      value={currentIdValue}
                      onChange={(e) => handleIdChange(e.target.value)}
                      placeholder="Ex: 12345"
                      className="rounded-xl border-slate-200"
                    />
                    <p className="text-[10px] text-slate-400">Informe o ID configurado manualmente na MOS BR. Esse ID será usado para disparar a URA neste workflow.</p>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Tipo de ID</Label>
                    <Select
                      value={mosConfig.idType || "campaign"}
                      onValueChange={handleIdTypeChange}
                    >
                      <SelectTrigger className="rounded-xl border-slate-200 bg-background text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-xl border-slate-200">
                        <SelectItem value="campaign" className="rounded-lg m-0.5">Campanha MOS BR</SelectItem>
                        <SelectItem value="ura" className="rounded-lg m-0.5">URA MOS BR</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>

              {/* DTMF Section */}
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Opções DTMF</Label>
                  <Button
                    type="button"
                    onClick={addDtmfAction}
                    className="h-8 rounded-lg px-2.5 text-xs bg-purple-600 hover:bg-purple-700 text-white font-semibold gap-1"
                  >
                    <Plus className="h-3 w-3" /> Adicionar opção DTMF
                  </Button>
                </div>

                <div className="space-y-3 max-h-[250px] overflow-y-auto pr-2">
                  {(dtmf.actions || []).length === 0 ? (
                    <div className="p-6 border border-dashed border-slate-200 rounded-xl text-center text-xs text-muted-foreground">
                      Nenhuma tecla configurada. O workflow continuará pelo output "Não digitou" se o tempo limite se esgotar.
                    </div>
                  ) : (
                    (dtmf.actions || []).map((act: any, idx: number) => (
                      <div key={act.id || idx} className="p-4 border border-slate-100 rounded-xl bg-slate-50/50 flex items-center gap-4 relative">
                        <div className="w-20">
                          <Label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block mb-1">Dígito</Label>
                          <Select
                            value={act.digit}
                            onValueChange={(val) => updateDtmfActionField(idx, "digit", val)}
                          >
                            <SelectTrigger className="h-8 rounded-lg border-slate-200 bg-background text-xs font-bold text-center">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="rounded-xl border-slate-200">
                              {["0","1","2","3","4","5","6","7","8","9","*","#"].map((d) => (
                                <SelectItem key={d} value={d} className="rounded-lg text-xs m-0.5">{d}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="flex-1">
                          <Label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block mb-1">Nome/Rótulo do Output</Label>
                          <Input
                            value={act.label || ""}
                            onChange={(e) => updateDtmfActionField(idx, "label", e.target.value)}
                            placeholder="Ex: Tecla 1 — Tenho interesse"
                            className="h-8 rounded-lg border-slate-200 text-xs"
                          />
                        </div>

                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => removeDtmfAction(idx)}
                          className="h-8 w-8 text-rose-500 hover:bg-rose-50 hover:text-rose-600 rounded-lg absolute right-2 top-2 p-0"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Retentativas Section */}
              <div className="space-y-4 border-t pt-4">
                <div className="flex items-center justify-between p-4 border rounded-xl bg-slate-50/50">
                  <div className="space-y-1">
                    <span className="text-xs font-bold text-slate-700 block">Retentativas</span>
                    <p className="text-[10px] text-slate-400">Ativar retentativas automáticas se o lead estiver ocupado, indisponível ou não atender.</p>
                  </div>
                  <Switch
                    checked={attempts.enabled ?? true}
                    onCheckedChange={(val) => updateAttempts("enabled", val)}
                  />
                </div>

                {attempts.enabled && (
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Máximo de tentativas</Label>
                      <Select
                        value={String(attempts.maxAttempts || 2)}
                        onValueChange={(val) => updateAttempts("maxAttempts", Number(val))}
                      >
                        <SelectTrigger className="rounded-xl border-slate-200 bg-background text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="rounded-xl border-slate-200">
                          <SelectItem value="1" className="rounded-lg m-0.5">1 tentativa (Sem retentar)</SelectItem>
                          <SelectItem value="2" className="rounded-lg m-0.5">2 tentativas</SelectItem>
                          <SelectItem value="3" className="rounded-lg m-0.5">3 tentativas</SelectItem>
                          <SelectItem value="4" className="rounded-lg m-0.5">4 tentativas</SelectItem>
                          <SelectItem value="5" className="rounded-lg m-0.5">5 tentativas</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Intervalo entre tentativas (Minutos)</Label>
                      <Input
                        type="number"
                        value={Math.round((attempts.retryDelayMs || 3600000) / 60000)}
                        onChange={(e) => updateAttempts("retryDelayMs", Number(e.target.value) * 60000)}
                        min={1}
                        max={1440}
                        className="rounded-xl border-slate-200"
                      />
                    </div>

                    <div className="col-span-2 space-y-2">
                      <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider block mb-1">Tentar novamente quando:</Label>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { id: "no_answer", label: "Não Atendeu" },
                          { id: "busy", label: "Ocupado" },
                          { id: "failed", label: "Falhou" }
                        ].map((cond) => {
                          const activeOn = attempts.retryOn || [];
                          const isActive = activeOn.includes(cond.id);
                          return (
                            <div key={cond.id} className="flex items-center gap-2">
                              <Checkbox
                                id={`retry-${cond.id}`}
                                checked={isActive}
                                onCheckedChange={(checked) => {
                                  const newRetryOn = checked
                                    ? [...activeOn, cond.id]
                                    : activeOn.filter((c: string) => c !== cond.id);
                                  updateAttempts("retryOn", newRetryOn);
                                }}
                              />
                              <label htmlFor={`retry-${cond.id}`} className="text-xs font-semibold text-slate-700 cursor-pointer">{cond.label}</label>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Outputs Section */}
              <div className="space-y-4 border-t pt-4">
                <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">Outputs</Label>
                <div className="grid grid-cols-2 gap-4">
                  {[
                    { id: "no_digit", label: "Não digitou" },
                    { id: "no_answer", label: "Não atendeu" },
                    { id: "busy", label: "Ocupado" },
                    { id: "failed", label: "Falhou" },
                    { id: "attempts_exhausted", label: "Tentativas encerradas" },
                    { id: "error", label: "Erro" }
                  ].map((item) => {
                    const isEnabled = outputs[item.id] !== false;
                    return (
                      <div key={item.id} className="flex items-center gap-2 p-3 border border-slate-100 bg-slate-50/20 rounded-xl">
                        <Checkbox
                          id={`out-${item.id}`}
                          checked={isEnabled}
                          onCheckedChange={(checked) => updateOutputs(item.id, !!checked)}
                        />
                        <label htmlFor={`out-${item.id}`} className="text-xs font-semibold text-slate-700 cursor-pointer">{item.label}</label>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <DialogFooter className="border-t pt-4 mt-6">
              <Button
                type="button"
                className="bg-purple-600 hover:bg-purple-700 text-white font-semibold px-6 rounded-xl text-xs h-9 shadow-sm"
                onClick={() => {
                  setIsPopupOpen(false);
                  onClose();
                }}
              >
                Salvar Configurações
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  if (resolvedNodeType === "phone_call") {
    const script = currentConfig.script || { enabled: true, title: "Roteiro da ligação", content: "", showLeadVariables: true, type: "simple", quiz: [] };
    const assignment = currentConfig.assignment || { mode: "queue", queueId: null, operatorId: null, departmentId: null, distributionStrategy: "round-robin" };
    const attempts = currentConfig.attempts || { enabled: true, maxAttempts: 3, retryDelayMs: 3600000, retryOn: ["no_answer", "busy", "failed"], businessHoursOnly: true };
    const actions = (currentConfig.actions || [
      { id: "success", label: "Sucesso", type: "success", color: "green", output: "success", requiresNote: false, finalizesCall: true, scheduleRetry: false },
      { id: "no_success", label: "Sem Sucesso", type: "no_success", color: "red", output: "no_success", requiresNote: true, finalizesCall: true, scheduleRetry: false }
    ]).map((act: any) => {
      if (act.output !== act.id) {
        return { ...act, output: act.id };
      }
      return act;
    });
    const quiz = script.quiz || [];

    const updateScript = (key: string, val: any) => {
      updateConfig("script", { ...script, [key]: val });
    };
    const updateAssignment = (key: string, val: any) => {
      updateConfig("assignment", { ...assignment, [key]: val });
    };
    const updateAttempts = (key: string, val: any) => {
      updateConfig("attempts", { ...attempts, [key]: val });
    };
    const addCustomAction = () => {
      const newId = Math.random().toString(36).substring(2, 9);
      const newAction = {
        id: newId,
        label: "Nova Ação",
        type: "other",
        color: "blue",
        output: newId,
        requiresNote: false,
        finalizesCall: true,
        scheduleRetry: false
      };
      updateConfig("actions", [...actions, newAction]);
    };
    const removeAction = (index: number) => {
      const updated = actions.filter((_: any, idx: number) => idx !== index);
      updateConfig("actions", updated);
    };
    const updateActionField = (index: number, key: string, val: any) => {
      const updated = actions.map((act: any, idx: number) => {
        if (idx === index) {
          const u = { ...act, [key]: val };
          if (key === "id") {
            u.output = val;
          }
          return u;
        }
        return act;
      });
      updateConfig("actions", updated);
    };

    // Quiz Helper functions
    const updateQuiz = (newQuiz: any[]) => {
      updateScript("quiz", newQuiz);
    };
    const addQuestion = () => {
      const newQuestion = {
        id: Math.random().toString(36).substring(2, 9),
        questionText: "Nova Pergunta",
        alternatives: []
      };
      updateQuiz([...quiz, newQuestion]);
    };
    const removeQuestion = (qId: string) => {
      const updated = quiz.filter((q: any) => q.id !== qId);
      updateQuiz(updated);
    };
    const updateQuestionText = (qId: string, text: string) => {
      const updated = quiz.map((q: any) => 
        q.id === qId ? { ...q, questionText: text } : q
      );
      updateQuiz(updated);
    };
    const addAlternative = (qId: string) => {
      const newAlt = {
        id: Math.random().toString(36).substring(2, 9),
        text: "Opção",
        nextQuestionId: "end"
      };
      const updated = quiz.map((q: any) => 
        q.id === qId ? { ...q, alternatives: [...(q.alternatives || []), newAlt] } : q
      );
      updateQuiz(updated);
    };
    const removeAlternative = (qId: string, altId: string) => {
      const updated = quiz.map((q: any) => 
        q.id === qId ? { ...q, alternatives: (q.alternatives || []).filter((a: any) => a.id !== altId) } : q
      );
      updateQuiz(updated);
    };
    const updateAlternativeField = (qId: string, altId: string, key: string, val: any) => {
      const updated = quiz.map((q: any) => 
        q.id === qId ? {
          ...q,
          alternatives: (q.alternatives || []).map((a: any) => 
            a.id === altId ? { ...a, [key]: val } : a
          )
        } : q
      );
      updateQuiz(updated);
    };

    return (
      <>
        {/* Placeholder in sidebar */}
        <div className="flex flex-col p-5 text-center space-y-4">
          <div className="mx-auto p-3 rounded-full bg-pink-50 border border-pink-100 text-pink-600">
            <PhoneCall className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-slate-800">Parâmetros de Ligação</h4>
            <p className="text-xs text-muted-foreground leading-relaxed">
              O nó de ligação possui configurações avançadas de Roteiro Quiz e Ações.
            </p>
          </div>
          <Button
            type="button"
            className="w-full text-xs h-9 rounded-xl bg-pink-600 hover:bg-pink-700 text-white font-semibold flex items-center justify-center gap-1.5 shadow-sm"
            onClick={() => setIsPopupOpen(true)}
          >
            <Sliders className="h-3.5 w-3.5" /> Configurar no Pop-up
          </Button>
        </div>

        {/* Dialog Pop-up */}
        <Dialog open={isPopupOpen} onOpenChange={(v) => { if (!v) { setIsPopupOpen(false); onClose(); } }}>
          <DialogContent className="max-w-4xl w-[90vw] p-6 rounded-2xl bg-white border border-slate-100 shadow-2xl overflow-y-auto max-h-[90vh]">
            <DialogHeader className="border-b pb-4 mb-4 flex flex-row items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-pink-600 text-white shadow-sm">
                  <PhoneCall className="h-5 w-5" />
                </div>
                <div>
                  <DialogTitle className="text-lg font-bold text-slate-800">Configurar Bloco de Ligação (Call Panel)</DialogTitle>
                  <p className="text-xs text-muted-foreground">Configure o roteiro interativo (quiz), distribuição de fila, retentativas e caminhos de desfecho do workflow.</p>
                </div>
              </div>
            </DialogHeader>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
              {/* Left Column: Basic Node details */}
              <div className="md:col-span-1 space-y-4 border-r pr-6">
                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Identificação do Nó</Label>
                  <Input
                    placeholder="Ligação"
                    value={(currentConfig.label as string) || ""}
                    onChange={e => updateConfig("label", e.target.value)}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>
                
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-2">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Resumo Visual</span>
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-slate-500">Ações (Outputs):</span>
                    <span className="font-semibold text-slate-800">{actions.length}</span>
                  </div>
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-slate-500">Perguntas no Quiz:</span>
                    <span className="font-semibold text-slate-800">{script.type === "quiz" ? quiz.length : "0 (Texto simples)"}</span>
                  </div>
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-slate-500">Retentativas:</span>
                    <span className="font-semibold text-slate-800">{attempts.enabled !== false ? `${attempts.maxAttempts}x` : "Desativado"}</span>
                  </div>
                </div>
              </div>

              {/* Right Column: Tab Panels */}
              <div className="md:col-span-3">
                <Tabs defaultValue="script" className="w-full">
                  <TabsList className="grid grid-cols-4 w-full mb-6 bg-slate-50 p-1 rounded-xl border border-slate-100">
                    <TabsTrigger value="script" className="rounded-lg py-1.5 text-xs font-semibold">Roteiro</TabsTrigger>
                    <TabsTrigger value="dist" className="rounded-lg py-1.5 text-xs font-semibold">Distribuição</TabsTrigger>
                    <TabsTrigger value="attempts" className="rounded-lg py-1.5 text-xs font-semibold">Retentativas</TabsTrigger>
                    <TabsTrigger value="actions" className="rounded-lg py-1.5 text-xs font-semibold">Ações</TabsTrigger>
                  </TabsList>

                  {/* SCRIPT TAB */}
                  <TabsContent value="script" className="space-y-4">
                    <div className="flex items-center justify-between border-b pb-3 mb-2">
                      <div>
                        <Label className="text-sm font-bold text-slate-800 block">Roteiro para o Operador</Label>
                        <p className="text-xs text-muted-foreground">Escolha o formato do roteiro que o operador seguirá durante a chamada.</p>
                      </div>
                      <div className="flex gap-1.5 bg-slate-50 p-1 rounded-xl border border-slate-100">
                        <Button
                          type="button"
                          size="sm"
                          variant={script.type === "quiz" ? "secondary" : "ghost"}
                          onClick={() => updateScript("type", "quiz")}
                          className="text-xs h-7 rounded-lg"
                        >
                          Quiz Interativo
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={script.type !== "quiz" ? "secondary" : "ghost"}
                          onClick={() => updateScript("type", "simple")}
                          className="text-xs h-7 rounded-lg"
                        >
                          Texto Simples
                        </Button>
                      </div>
                    </div>

                    {script.type !== "quiz" ? (
                      <div className="space-y-4">
                        <div className="space-y-2">
                          <Label className="text-xs font-semibold text-slate-500">Título do roteiro</Label>
                          <Input
                            value={script.title || ""}
                            onChange={e => updateScript("title", e.target.value)}
                            placeholder="Ex: Roteiro de apresentação"
                            className="rounded-xl h-9 text-xs"
                          />
                        </div>
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <Label className="text-xs font-semibold text-slate-500">Conteúdo do Roteiro</Label>
                            <VariablePicker
                              isGroup={isGroup}
                              onSelect={(val) => {
                                updateScript("content", (script.content || "") + val);
                              }}
                            />
                          </div>
                          <Textarea
                            value={script.content || ""}
                            onChange={e => updateScript("content", e.target.value)}
                            placeholder="Olá {{lead.name}}, tudo bem? Vi que você se cadastrou na nossa página..."
                            rows={8}
                            className="rounded-xl font-sans text-xs leading-relaxed"
                          />
                        </div>
                      </div>
                    ) : (
                      // QUIZ BUILDER
                      <div className="space-y-6">
                        <div className="flex items-center justify-between">
                          <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Perguntas do Quiz</Label>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs rounded-xl bg-pink-600 hover:bg-pink-700 text-white font-semibold gap-1"
                            onClick={addQuestion}
                          >
                            <Plus className="h-3.5 w-3.5" /> Adicionar Pergunta
                          </Button>
                        </div>

                        {quiz.length === 0 ? (
                          <div className="p-8 text-center border border-dashed border-slate-200 bg-slate-50 rounded-2xl space-y-2">
                            <Sliders className="h-8 w-8 text-slate-300 mx-auto" />
                            <p className="text-xs text-muted-foreground">Nenhuma pergunta criada ainda. Adicione a primeira pergunta do quiz.</p>
                          </div>
                        ) : (
                          <div className="space-y-4 max-h-[50vh] overflow-y-auto pr-2">
                            {quiz.map((q: any, qIdx: number) => (
                              <div key={q.id || qIdx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-4 relative">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => removeQuestion(q.id)}
                                  className="h-7 w-7 text-destructive hover:bg-destructive/10 absolute top-2 right-2 rounded-lg"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>

                                <div className="space-y-2">
                                  <span className="text-[10px] font-bold text-pink-600 uppercase tracking-wider">Pergunta #{qIdx + 1}</span>
                                  <Input
                                    value={q.questionText || ""}
                                    onChange={e => updateQuestionText(q.id, e.target.value)}
                                    placeholder="Ex: Você trabalha com o quê?"
                                    className="h-9 text-xs rounded-xl bg-white"
                                  />
                                </div>

                                <div className="space-y-3 pl-4 border-l-2 border-slate-200/80">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Alternativas de Resposta</span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-6 text-[10px] rounded-lg gap-1 border-slate-200"
                                      onClick={() => addAlternative(q.id)}
                                    >
                                      <Plus className="h-2.5 w-2.5" /> Add Opção
                                    </Button>
                                  </div>

                                  {(q.alternatives || []).length === 0 ? (
                                    <p className="text-[10px] text-muted-foreground italic">Nenhuma opção de resposta adicionada.</p>
                                  ) : (
                                    <div className="space-y-2">
                                      {(q.alternatives || []).map((alt: any, altIdx: number) => (
                                        <div key={alt.id || altIdx} className="flex items-center gap-2 bg-white p-2 rounded-lg border border-slate-100">
                                          <div className="flex-1">
                                            <Input
                                              value={alt.text || ""}
                                              onChange={e => updateAlternativeField(q.id, alt.id, "text", e.target.value)}
                                              placeholder="Texto da opção"
                                              className="h-8 text-xs rounded-lg"
                                            />
                                          </div>
                                          <div className="w-[180px]">
                                            <Select
                                              value={alt.nextQuestionId || "end"}
                                              onValueChange={v => updateAlternativeField(q.id, alt.id, "nextQuestionId", v)}
                                            >
                                              <SelectTrigger className="h-8 text-xs rounded-lg">
                                                <SelectValue />
                                              </SelectTrigger>
                                              <SelectContent className="rounded-xl">
                                                <SelectItem value="end">Finalizar Quiz</SelectItem>
                                                {quiz
                                                  .filter((otherQ: any) => otherQ.id !== q.id)
                                                  .map((otherQ: any, otherIdx: number) => (
                                                    <SelectItem key={otherQ.id} value={otherQ.id}>
                                                      Ir para Pág. {quiz.findIndex((qq: any) => qq.id === otherQ.id) + 1}
                                                    </SelectItem>
                                                  ))
                                                }
                                              </SelectContent>
                                            </Select>
                                          </div>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => removeAlternative(q.id, alt.id)}
                                            className="h-7 w-7 text-destructive hover:bg-destructive/10 rounded-lg shrink-0"
                                          >
                                            <Trash2 className="h-3.5 w-3.5" />
                                          </Button>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </TabsContent>

                  {/* DISTRIBUTION TAB */}
                  <TabsContent value="dist" className="space-y-4">
                    <div className="space-y-2">
                      <Label className="text-xs font-semibold text-slate-500">Atribuir chamada para</Label>
                      <Select
                        value={assignment.mode || "queue"}
                        onValueChange={v => {
                          updateAssignment("mode", v);
                          updateAssignment("queueId", null);
                          updateAssignment("operatorId", null);
                          updateAssignment("departmentId", null);
                        }}
                      >
                        <SelectTrigger className="w-full rounded-xl">
                          <SelectValue placeholder="Selecione o destino..." />
                        </SelectTrigger>
                        <SelectContent className="rounded-xl">
                          <SelectItem value="queue">Campanha / Fila</SelectItem>
                          <SelectItem value="operator">Operador específico</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {assignment.mode === "queue" && (
                      <div className="space-y-2 animate-in fade-in duration-100">
                        <Label className="text-xs font-semibold text-slate-500">Campanha / Fila de destino</Label>
                        <Select
                          value={assignment.queueId || "none"}
                          onValueChange={v => updateAssignment("queueId", v === "none" ? null : v)}
                        >
                          <SelectTrigger className="w-full rounded-xl">
                            <SelectValue placeholder="Selecione a campanha..." />
                          </SelectTrigger>
                          <SelectContent className="rounded-xl">
                            <SelectItem value="none">Selecione uma campanha...</SelectItem>
                            {campaigns.map((c: any) => (
                              <SelectItem key={c.id} value={c.id}>
                                {c.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[10px] text-muted-foreground leading-normal">
                          A chamada será colocada na fila da campanha escolhida, e os operadores associados a ela poderão atendê-la.
                        </p>
                      </div>
                    )}

                    {assignment.mode === "operator" && (
                      <div className="space-y-2 animate-in fade-in duration-100">
                        <Label className="text-xs font-semibold text-slate-500">Operador específico</Label>
                        <Select
                          value={assignment.operatorId || "none"}
                          onValueChange={v => updateAssignment("operatorId", v === "none" ? null : v)}
                        >
                          <SelectTrigger className="w-full rounded-xl">
                            <SelectValue placeholder="Selecione o operador..." />
                          </SelectTrigger>
                          <SelectContent className="rounded-xl">
                            <SelectItem value="none">Selecione um operador...</SelectItem>
                            {operators.map((op: any) => (
                              <SelectItem key={op.id} value={op.id}>
                                {op.operatorName} ({op.extension || "sem ramal"})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[10px] text-muted-foreground leading-normal">
                          A chamada será direcionada diretamente para a fila particular do operador selecionado.
                        </p>
                      </div>
                    )}
                  </TabsContent>

                  {/* ATTEMPTS TAB */}
                  <TabsContent value="attempts" className="space-y-4">
                    <div className="flex items-center justify-between border-b pb-2 mb-2">
                      <div className="space-y-0.5">
                        <Label className="text-sm font-semibold text-slate-800">Habilitar Retentativas</Label>
                        <p className="text-xs text-muted-foreground">Repetir chamadas sem resposta automaticamente</p>
                      </div>
                      <Switch
                        checked={attempts.enabled !== false}
                        onCheckedChange={checked => updateAttempts("enabled", checked)}
                      />
                    </div>

                    {attempts.enabled !== false && (
                      <div className="space-y-4 animate-in fade-in duration-100">
                        <div className="space-y-2">
                          <Label className="text-xs font-semibold text-slate-500">Quantidade máxima de tentativas</Label>
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            value={attempts.maxAttempts || 3}
                            onChange={e => updateAttempts("maxAttempts", parseInt(e.target.value) || 1)}
                            className="rounded-xl h-9 text-xs"
                          />
                        </div>

                        <div className="space-y-2">
                          <Label className="text-xs font-semibold text-slate-500">Intervalo entre tentativas</Label>
                          <Select
                            value={String(attempts.retryDelayMs || 3600000)}
                            onValueChange={v => updateAttempts("retryDelayMs", parseInt(v))}
                          >
                            <SelectTrigger className="w-full rounded-xl">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="rounded-xl">
                              <SelectItem value="300000">5 minutos</SelectItem>
                              <SelectItem value="1800000">30 minutos</SelectItem>
                              <SelectItem value="3600000">1 hora</SelectItem>
                              <SelectItem value="14400000">4 horas</SelectItem>
                              <SelectItem value="86400000">1 dia</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t">
                          <div className="space-y-0.5">
                            <Label className="text-xs font-semibold text-slate-800">Apenas horário comercial</Label>
                            <p className="text-[10px] text-muted-foreground">Evita agendamentos fora do horário comercial (08h às 18h)</p>
                          </div>
                          <Switch
                            checked={attempts.businessHoursOnly !== false}
                            onCheckedChange={checked => updateAttempts("businessHoursOnly", checked)}
                          />
                        </div>
                      </div>
                    )}
                  </TabsContent>

                  {/* ACTIONS TAB */}
                  <TabsContent value="actions" className="space-y-4">
                    <div className="flex items-center justify-between border-b pb-3">
                      <div>
                        <Label className="text-sm font-bold text-slate-800 block">Botões do Operador</Label>
                        <p className="text-xs text-muted-foreground">Defina os botões de ação que o operador terá para finalizar o atendimento.</p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={addCustomAction}
                        className="h-8 text-xs rounded-xl bg-pink-600 hover:bg-pink-700 text-white font-semibold gap-1"
                      >
                        <Plus className="h-3.5 w-3.5" /> Adicionar Ação
                      </Button>
                    </div>

                    <div className="space-y-3 max-h-[50vh] overflow-y-auto pr-2">
                      {actions.map((act: any, idx: number) => (
                        <div key={act.id || idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3 relative">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => removeAction(idx)}
                            className="h-7 w-7 text-destructive hover:bg-destructive/10 absolute top-2 right-2 rounded-lg"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>

                          <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-1">
                              <Label className="text-xs font-semibold text-slate-500">Nome do Botão</Label>
                              <Input
                                value={act.label || ""}
                                onChange={e => updateActionField(idx, "label", e.target.value)}
                                className="h-9 text-xs rounded-xl bg-white"
                              />
                            </div>

                            <div className="space-y-1">
                              <Label className="text-xs font-semibold text-slate-500">Cor do Botão</Label>
                              <Select
                                value={act.color || "blue"}
                                onValueChange={v => updateActionField(idx, "color", v)}
                              >
                                <SelectTrigger className="h-9 text-xs rounded-xl bg-white">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="rounded-xl">
                                  <SelectItem value="blue">Azul</SelectItem>
                                  <SelectItem value="green">Verde</SelectItem>
                                  <SelectItem value="red">Vermelho</SelectItem>
                                  <SelectItem value="amber">Amarelo</SelectItem>
                                  <SelectItem value="indigo">Roxo</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t border-slate-200/55">
                            <div className="space-y-0.5">
                              <Label className="text-xs font-medium text-slate-700">Exigir observação</Label>
                              <p className="text-[10px] text-muted-foreground">O operador é obrigado a preencher anotações de texto ao clicar</p>
                            </div>
                            <Switch
                              id={`note-${act.id}`}
                              checked={act.requiresNote === true}
                              onCheckedChange={checked => updateActionField(idx, "requiresNote", checked)}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </TabsContent>
                </Tabs>
              </div>
            </div>

            <DialogFooter className="mt-6 pt-4 border-t gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIsPopupOpen(false);
                  onClose();
                }}
                className="h-9 rounded-xl text-xs"
              >
                Fechar e Salvar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  
  const renderMessageSpecificFields = (
    type: string,
    currentConfig: any,
    updateConfig: (key: string, value: unknown) => void,
    updateMultipleConfigs: (updates: Record<string, unknown>) => void
  ) => {
    return (
      <>
          {/* MESSAGE */}
          {type === "message" && (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Conteúdo da Mensagem</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.content as string) || "";
                      updateConfig("content", current + val);
                    }}
                  />
                </div>
                <Textarea value={(currentConfig.content as string) || ""} onChange={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight + 2}px`; updateConfig("content", e.target.value); }} onFocus={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight + 2}px`; }} placeholder="Digite a mensagem (Use *negrito*, _itálico_, ~riscado~)..." className="resize-none font-mono text-sm overflow-hidden" rows={isGroup ? 6 : 8} />
                <p className="text-xs text-muted-foreground">
                  {isGroup
                    ? <>Variáveis: {"{{name}}"}, {"{{phone}}"}, {"{{group_name}}"}</>
                    : <>Variáveis: {"{nome}"}, {"{telefone}"}, {"{email}"}</>
                  }
                </p>
              </div>
              {isGroup && (
                <>
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label>Visualização Única</Label>
                      <p className="text-xs text-muted-foreground">Mensagem desaparece após ser lida</p>
                    </div>
                    <Switch
                      checked={(currentConfig.viewOnce as boolean) || false}
                      onCheckedChange={checked => updateConfig("viewOnce", checked)}
                    />
                  </div>
                  {isGroup && (
                    <>
                      <div className="flex items-center justify-between">
                        <Label>Enviar no privado</Label>
                        <Switch
                          checked={(currentConfig.sendPrivate as boolean) || false}
                          onCheckedChange={checked => updateConfig("sendPrivate", checked)}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <Label>Mencionar membro</Label>
                        <Switch
                          checked={(currentConfig.mentionMember as boolean) || false}
                          onCheckedChange={checked => updateConfig("mentionMember", checked)}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label>Mencionar todos os membros</Label>
                          <p className="text-xs text-muted-foreground">Menciona todos os participantes do grupo (@todos)</p>
                        </div>
                        <Switch
                          checked={Boolean(currentConfig.mention_all ?? currentConfig.mentionAll ?? false)}
                          onCheckedChange={checked => {
                            updateConfig("mention_all", checked);
                            updateMultipleConfigs({ mention_all: checked, mentionAll: checked });
                          }}
                        />
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}

          {/* IMAGE */}
          {type === "image" && (
            <>
              <div className="space-y-2">
                <Label>{isGroup ? "Mídia" : "URL da Mídia"}</Label>
                {renderMediaField("image", "https://exemplo.com/imagem.jpg", currentConfig, updateConfig, updateMultipleConfigs)}
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{isGroup ? "Legenda (opcional)" : "Legenda / Mensagem"}</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  placeholder={isGroup ? "Descrição da mídia..." : "Texto que acompanha a mídia..."}
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  rows={isGroup ? 2 : 3}
                />
                {!isGroup && (
                  <p className="text-xs text-muted-foreground">
                    Variáveis: {"{nome}"}, {"{telefone}"}, {"{email}"}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Visualização Única</Label>
                  <p className="text-xs text-muted-foreground">Mídia desaparece após ser vista</p>
                </div>
                <Switch
                  checked={(currentConfig.viewOnce as boolean) || false}
                  onCheckedChange={checked => updateConfig("viewOnce", checked)}
                />
              </div>
              {isGroup && (
                <>
                  <div className="flex items-center justify-between">
                    <Label>Enviar no privado</Label>
                    <Switch
                      checked={(currentConfig.sendPrivate as boolean) || false}
                      onCheckedChange={checked => updateConfig("sendPrivate", checked)}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Mencionar membro</Label>
                    <Switch
                      checked={(currentConfig.mentionMember as boolean) || false}
                      onCheckedChange={checked => updateConfig("mentionMember", checked)}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label>Mencionar todos os membros</Label>
                      <p className="text-xs text-muted-foreground">Menciona todos os participantes do grupo (@todos)</p>
                    </div>
                    <Switch
                      checked={Boolean(currentConfig.mention_all ?? currentConfig.mentionAll ?? false)}
                      onCheckedChange={checked => {
                        updateConfig("mention_all", checked);
                        updateMultipleConfigs({ mention_all: checked, mentionAll: checked });
                      }}
                    />
                  </div>
                </>
              )}
            </>
          )}

          {/* VIDEO */}
          {type === "video" && (
            <>
              <div className="space-y-2">
                <Label>{isGroup ? "Mídia" : "URL da Mídia"}</Label>
                {renderMediaField("video", "https://exemplo.com/video.mp4", currentConfig, updateConfig, updateMultipleConfigs)}
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{isGroup ? "Legenda (opcional)" : "Legenda / Mensagem"}</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  placeholder={isGroup ? "Descrição da mídia..." : "Texto que acompanha a mídia..."}
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  rows={isGroup ? 2 : 3}
                />
                {!isGroup && (
                  <p className="text-xs text-muted-foreground">
                    Variáveis: {"{nome}"}, {"{telefone}"}, {"{email}"}
                  </p>
                )}
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label>Recado (Video Note)</Label>
                    <p className="text-xs text-muted-foreground">Envia como bolinha circular flutuante</p>
                  </div>
                  <Switch
                    checked={(currentConfig.isVideoNote as boolean) || false}
                    onCheckedChange={checked => updateConfig("isVideoNote", checked)}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Visualização Única</Label>
                  <p className="text-xs text-muted-foreground">Mídia desaparece após ser vista</p>
                </div>
                <Switch
                  checked={(currentConfig.viewOnce as boolean) || false}
                  onCheckedChange={checked => updateConfig("viewOnce", checked)}
                />
              </div>
              {isGroup && (
                <>
                  <div className="flex items-center justify-between">
                    <Label>Enviar no privado</Label>
                    <Switch
                      checked={(currentConfig.sendPrivate as boolean) || false}
                      onCheckedChange={checked => updateConfig("sendPrivate", checked)}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Mencionar membro</Label>
                    <Switch
                      checked={(currentConfig.mentionMember as boolean) || false}
                      onCheckedChange={checked => updateConfig("mentionMember", checked)}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label>Mencionar todos os membros</Label>
                      <p className="text-xs text-muted-foreground">Menciona todos os participantes do grupo (@todos)</p>
                    </div>
                    <Switch
                      checked={Boolean(currentConfig.mention_all ?? currentConfig.mentionAll ?? false)}
                      onCheckedChange={checked => {
                        updateConfig("mention_all", checked);
                        updateMultipleConfigs({ mention_all: checked, mentionAll: checked });
                      }}
                    />
                  </div>
                </>
              )}
            </>
          )}

          {/* AUDIO */}
          {type === "audio" && (
            <>
              <div className="space-y-2">
                <Label>{isGroup ? "Áudio" : "URL da Mídia"}</Label>
                {renderMediaField("audio", "https://exemplo.com/audio.ogg", currentConfig, updateConfig, updateMultipleConfigs)}
              </div>
              {!isGroup && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Legenda / Mensagem</Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        const current = (currentConfig.caption as string) || "";
                        updateConfig("caption", current + val);
                      }}
                    />
                  </div>
                  <Textarea
                    placeholder="Texto que acompanha a mídia..."
                    value={(currentConfig.caption as string) || ""}
                    onChange={e => updateConfig("caption", e.target.value)}
                    rows={3}
                  />
                  <p className="text-xs text-muted-foreground">
                    Variáveis: {"{nome}"}, {"{telefone}"}, {"{email}"}
                  </p>
                </div>
              )}
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Waveform</Label>
                  <p className="text-xs text-muted-foreground">Enviar como mensagem de voz (ondinhas)</p>
                </div>
                <Switch
                  checked={(currentConfig.waveform as boolean) ?? true}
                  onCheckedChange={checked => updateConfig("waveform", checked)}
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Visualização Única</Label>
                  <p className="text-xs text-muted-foreground">Áudio desaparece após ser ouvido</p>
                </div>
                <Switch
                  checked={(currentConfig.viewOnce as boolean) || false}
                  onCheckedChange={checked => updateConfig("viewOnce", checked)}
                />
              </div>
              {isGroup && (
                <div className="flex items-center justify-between">
                  <Label>Enviar no privado</Label>
                  <Switch
                    checked={(currentConfig.sendPrivate as boolean) || false}
                    onCheckedChange={checked => updateConfig("sendPrivate", checked)}
                  />
                </div>
              )}
            </>
          )}

          {/* DOCUMENT */}
          {type === "document" && (
            <>
              <div className="space-y-2">
                <Label>{isGroup ? "Documento" : "URL da Mídia"}</Label>
                {renderMediaField("document", "https://exemplo.com/documento.pdf", currentConfig, updateConfig, updateMultipleConfigs)}
              </div>
              <div className="space-y-2">
                <Label>Nome do Arquivo</Label>
                <Input
                  placeholder="contrato.pdf"
                  value={(currentConfig.filename as string) || ""}
                  onChange={e => updateConfig("filename", e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{isGroup ? "Legenda (opcional)" : "Legenda / Mensagem"}</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  placeholder={isGroup ? "Descrição do documento..." : "Texto que acompanha a mídia..."}
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  rows={2}
                />
                {!isGroup && (
                  <p className="text-xs text-muted-foreground">
                    Variáveis: {"{nome}"}, {"{telefone}"}, {"{email}"}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Visualização Única</Label>
                  <p className="text-xs text-muted-foreground">Documento desaparece após ser visto</p>
                </div>
                <Switch
                  checked={(currentConfig.viewOnce as boolean) || false}
                  onCheckedChange={checked => updateConfig("viewOnce", checked)}
                />
              </div>
              {isGroup && (
                <div className="flex items-center justify-between">
                  <Label>Enviar no privado</Label>
                  <Switch
                    checked={(currentConfig.sendPrivate as boolean) || false}
                    onCheckedChange={checked => updateConfig("sendPrivate", checked)}
                  />
                </div>
              )}
            </>
          )}

          {/* STICKER */}
          {type === "sticker" && (
            <>
              <div className="space-y-2">
                <Label>Sticker</Label>
                {renderMediaField("sticker", "https://exemplo.com/sticker.webp", currentConfig, updateConfig, updateMultipleConfigs)}
                <p className="text-xs text-muted-foreground">WebP 512x512px recomendado</p>
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Visualização Única</Label>
                  <p className="text-xs text-muted-foreground">Sticker desaparece após ser visto</p>
                </div>
                <Switch
                  checked={(currentConfig.viewOnce as boolean) || false}
                  onCheckedChange={checked => updateConfig("viewOnce", checked)}
                />
              </div>
            </>
          )}

          {/* POLL */}
          {type === "poll" && (() => {
            const rawOptions = (currentConfig.options as unknown[]) || [];
            const options = normalizePollOptions(rawOptions);

            const handleDeleteOption = (index: number) => {
              const opt = options[index];
              if (connections && onDeleteConnection && opt.id) {
                const hasConnection = connections.some(c => c.sourceNodeId === node.id && c.conditionPath === opt.id);
                if (hasConnection) {
                  setOptionToDelete({ index, id: opt.id, label: opt.label || `Opção ${index + 1}` });
                  return;
                }
              }
              const updated = options.filter((_, idx) => idx !== index);
              updateConfig("options", updated);
            };

            return (
              <>
                <div className="space-y-2">
                  <Label>Pergunta da Enquete</Label>
                  <Textarea
                    placeholder="Ex: Qual o seu nível de interesse?"
                    value={(currentConfig.question as string) || (currentConfig.title as string) || ""}
                    onChange={e => updateConfig("question", e.target.value)}
                    className="resize-none"
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Opções (até 12)</Label>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6"
                      onClick={() => {
                        if (options.length < 12) {
                          const newOpt: PollOption = {
                            id: `poll_opt_${options.length + 1}_${crypto.randomUUID().slice(0, 8)}`,
                            label: ""
                          };
                          updateConfig("options", [...options, newOpt]);
                        }
                      }}
                      disabled={options.length >= 12}
                    >
                      <Plus className="h-3 w-3 mr-1" /> Adicionar
                    </Button>
                  </div>
                  {options.map((opt, i) => (
                    <div key={opt.id || i} className="flex gap-1.5 items-center">
                      <Input
                        placeholder={`Opção ${i + 1}`}
                        value={opt.label}
                        onChange={e => {
                          const updated = [...options];
                          updated[i] = { ...updated[i], label: e.target.value };
                          updateConfig("options", updated);
                        }}
                        className="flex-1"
                      />
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="h-9 px-2 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-bold flex items-center gap-1 shrink-0 select-none cursor-default">
                              <GitBranch className="h-3 w-3" />
                              Saída {i + 1}
                            </div>
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            Cada opção cria uma saída no Workflow Builder.
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>

                      {options.length > 2 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-9 w-9 shrink-0 text-destructive hover:bg-destructive/10"
                          onClick={() => handleDeleteOption(i)}
                          title="Remover opção"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 leading-relaxed font-normal space-y-1">
                  <p className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <GitBranch className="h-3.5 w-3.5 text-[#8A3CFF]" />
                    Saídas dinâmicas no Workflow
                  </p>
                  <p>
                    Cada opção cria uma saída independente no canvas. Conecte cada saída ao nó que deseja executar quando o usuário selecionar a opção.
                  </p>
                </div>
                <div className="flex items-center justify-between">
                  <Label>Múltipla escolha</Label>
                  <Switch
                    checked={(currentConfig.multiSelect as boolean) || false}
                    onCheckedChange={checked => updateConfig("multiSelect", checked)}
                  />
                </div>
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  ⚠️ Enquetes funcionam apenas em grupos
                </p>

                {optionToDelete && (
                  <AlertDialog open={!!optionToDelete} onOpenChange={(o) => !o && setOptionToDelete(null)}>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Remover opção com conexão</AlertDialogTitle>
                        <AlertDialogDescription>
                          Esta opção possui uma conexão no Workflow. Ao remover "{optionToDelete.label}", a conexão correspondente também será removida. Deseja continuar?
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel onClick={() => setOptionToDelete(null)}>Cancelar</AlertDialogCancel>
                        <AlertDialogAction
                          className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                          onClick={() => {
                            const updated = options.filter((_, idx) => idx !== optionToDelete.index);
                            updateConfig("options", updated);
                            if (onDeleteConnection) {
                              onDeleteConnection(node.id, optionToDelete.id);
                            }
                            setOptionToDelete(null);
                          }}
                        >
                          Remover Conexão e Opção
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </>
            );
          })()}

          {/* BUTTONS */}
          {type === "buttons" && (() => {
            if (isGroup) {
              type ButtonAction = { id: string; label: string; type: "REPLY" | "CALL" | "URL"; phone?: string; url?: string; };
              const buttons = (currentConfig.buttons as ButtonAction[]) || [];
              const updateButton = (index: number, field: keyof ButtonAction, value: string) => {
                const updated = [...buttons];
                updated[index] = { ...updated[index], [field]: value };
                updateConfig("buttons", updated);
              };
              const addButton = () => {
                if (buttons.length < 3) updateConfig("buttons", [...buttons, { id: String(buttons.length + 1), label: "", type: "REPLY" }]);
              };
              const removeButton = (index: number) => {
                const updated = [...buttons]; updated.splice(index, 1); updateConfig("buttons", updated);
              };
              return (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Título (opcional)</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.title as string) || ""; updateConfig("title", current + val); }} />
                    </div>
                    <Input placeholder="Título da mensagem" value={(currentConfig.title as string) || ""} onChange={e => updateConfig("title", e.target.value)} maxLength={60} />
                    <p className="text-xs text-muted-foreground">Até 60 caracteres</p>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Texto da Mensagem</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.text as string) || ""; updateConfig("text", current + val); }} />
                    </div>
                    <Textarea placeholder="Escolha uma opção:" value={(currentConfig.text as string) || ""} onChange={e => updateConfig("text", e.target.value)} rows={2} />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Rodapé (opcional)</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.footer as string) || ""; updateConfig("footer", current + val); }} />
                    </div>
                    <Input placeholder="Texto do rodapé" value={(currentConfig.footer as string) || ""} onChange={e => updateConfig("footer", e.target.value)} maxLength={60} />
                    <p className="text-xs text-muted-foreground">Até 60 caracteres</p>
                  </div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <Label>Botões (até 3)</Label>
                      <Button variant="ghost" size="sm" className="h-6" onClick={addButton} disabled={buttons.length >= 3}>
                        <Plus className="h-3 w-3 mr-1" /> Adicionar
                      </Button>
                    </div>
                    {buttons.map((btn, i) => (
                      <div key={i} className="border rounded-lg p-3 space-y-3">
                        <div className="flex gap-2">
                          <Input placeholder={`Botão ${i + 1}`} value={btn.label || ""} onChange={e => updateButton(i, "label", e.target.value)} />
                          {buttons.length > 1 && (
                            <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={() => removeButton(i)}>
                              <Trash2 className="h-3 w-3 text-destructive" />
                            </Button>
                          )}
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Tipo de Ação</Label>
                          <Select value={btn.type || "REPLY"} onValueChange={v => updateButton(i, "type", v)}>
                            <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="REPLY">Resposta Rápida</SelectItem>
                              <SelectItem value="CALL">Ligar</SelectItem>
                              <SelectItem value="URL">Abrir Link</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {btn.type === "CALL" && (
                          <div className="space-y-1">
                            <Label className="text-xs">Número de Telefone</Label>
                            <Input placeholder="+55 11 99999-9999" value={btn.phone || ""} onChange={e => updateButton(i, "phone", e.target.value)} />
                          </div>
                        )}
                        {btn.type === "URL" && (
                          <div className="space-y-1">
                            <Label className="text-xs">URL do Link</Label>
                            <Input placeholder="https://exemplo.com" value={btn.url || ""} onChange={e => updateButton(i, "url", e.target.value)} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              );
            } else {
              const buttons = (currentConfig.buttons as { id: string; label: string }[]) || [];
              return (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Texto da Mensagem</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.text as string) || ""; updateConfig("text", current + val); }} />
                    </div>
                    <Textarea placeholder="Texto exibido acima dos botões..." value={(currentConfig.text as string) || ""} onChange={e => updateConfig("text", e.target.value)} rows={3} />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Botões (até 3)</Label>
                      <Button variant="ghost" size="sm" className="h-6" onClick={() => {
                        if (buttons.length < 3) updateConfig("buttons", [...buttons, { id: String(buttons.length + 1), label: "" }]);
                      }} disabled={buttons.length >= 3}>
                        <Plus className="h-3 w-3 mr-1" /> Adicionar
                      </Button>
                    </div>
                    {buttons.map((btn, i) => (
                      <div key={i} className="flex gap-1">
                        <Input placeholder={`Botão ${i + 1}`} value={btn.label} onChange={e => {
                          const updated = [...buttons]; updated[i] = { ...updated[i], label: e.target.value }; updateConfig("buttons", updated);
                        }} className="flex-1" />
                        <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={() => {
                          updateConfig("buttons", buttons.filter((_, idx) => idx !== i));
                        }}>
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </>
              );
            }
          })()}

          {/* LIST */}
          {type === "list" && (() => {
            if (isGroup) {
              return (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Título</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.title as string) || ""; updateConfig("title", current + val); }} />
                    </div>
                    <Input placeholder="Menu Principal" value={(currentConfig.title as string) || ""} onChange={e => updateConfig("title", e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Texto do Botão</Label>
                      <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.buttonText as string) || ""; updateConfig("buttonText", current + val); }} />
                    </div>
                    <Input placeholder="Ver opções" value={(currentConfig.buttonText as string) || ""} onChange={e => updateConfig("buttonText", e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label>Seções</Label>
                    {((currentConfig.sections as { title: string; rows: { id: string; title: string; description: string }[] }[]) || []).map((section, sIdx) => (
                      <div key={sIdx} className="border rounded-lg p-2 space-y-2">
                        <Input placeholder="Título da seção" value={section.title} onChange={e => {
                          const sections = JSON.parse(JSON.stringify(currentConfig.sections || []));
                          sections[sIdx].title = e.target.value;
                          updateConfig("sections", sections);
                        }} />
                        {section.rows.map((row, rIdx) => (
                          <div key={rIdx} className="ml-2 space-y-1">
                            <Input placeholder="Título do item" value={row.title} className="h-8 text-xs" onChange={e => {
                              const sections = JSON.parse(JSON.stringify(currentConfig.sections || []));
                              sections[sIdx].rows[rIdx].title = e.target.value;
                              updateConfig("sections", sections);
                            }} />
                            <Input placeholder="Descrição (opcional)" value={row.description} className="h-8 text-xs" onChange={e => {
                              const sections = JSON.parse(JSON.stringify(currentConfig.sections || []));
                              sections[sIdx].rows[rIdx].description = e.target.value;
                              updateConfig("sections", sections);
                            }} />
                          </div>
                        ))}
                        <Button variant="ghost" size="sm" className="h-6 w-full" onClick={() => {
                          const sections = JSON.parse(JSON.stringify(currentConfig.sections || []));
                          sections[sIdx].rows.push({ id: String(Date.now()), title: "", description: "" });
                          updateConfig("sections", sections);
                        }}>
                          <Plus className="h-3 w-3 mr-1" /> Adicionar item
                        </Button>
                      </div>
                    ))}
                    <Button variant="outline" size="sm" className="w-full" onClick={() => {
                      const sections = JSON.parse(JSON.stringify(currentConfig.sections || []));
                      sections.push({ title: "", rows: [{ id: String(Date.now()), title: "", description: "" }] });
                      updateConfig("sections", sections);
                    }}>
                      <Plus className="h-3 w-3 mr-1" /> Adicionar seção
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">Configure seções e até 10 opções</p>
                </>
              );
            } else {
              return (
                <>
                  <div className="space-y-2">
                    <Label>Título</Label>
                    <Input placeholder="Título da lista" value={(currentConfig.title as string) || ""} onChange={e => updateConfig("title", e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label>Texto do Botão</Label>
                    <Input placeholder="Selecionar" value={(currentConfig.buttonText as string) || "Selecionar"} onChange={e => updateConfig("buttonText", e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label>Corpo da Mensagem</Label>
                    <Textarea placeholder="Texto exibido antes da lista..." value={(currentConfig.body as string) || ""} onChange={e => updateConfig("body", e.target.value)} rows={3} />
                  </div>
                </>
              );
            }
          })()}

          {/* LOCATION - Group only */}
          {type === "location" && isGroup && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-2">
                  <Label>Latitude</Label>
                  <Input type="number" step="any" placeholder="-23.5505" value={(currentConfig.latitude as string) || ""} onChange={e => updateConfig("latitude", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Longitude</Label>
                  <Input type="number" step="any" placeholder="-46.6333" value={(currentConfig.longitude as string) || ""} onChange={e => updateConfig("longitude", e.target.value)} />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Nome do Local</Label>
                <Input placeholder="Escritório Central" value={(currentConfig.name as string) || ""} onChange={e => updateConfig("name", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Endereço</Label>
                <Input placeholder="Av. Paulista, 1000" value={(currentConfig.address as string) || ""} onChange={e => updateConfig("address", e.target.value)} />
              </div>
            </>
          )}

          {/* CONTACT - Group only */}
          {type === "contact" && isGroup && (
            <>
              <div className="space-y-2">
                <Label>Nome Completo</Label>
                <Input placeholder="João Silva" value={(currentConfig.fullName as string) || ""} onChange={e => updateConfig("fullName", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Telefone</Label>
                <Input placeholder="5511999999999" value={(currentConfig.phone as string) || ""} onChange={e => updateConfig("phone", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Email (opcional)</Label>
                <Input type="email" placeholder="joao@empresa.com" value={(currentConfig.email as string) || ""} onChange={e => updateConfig("email", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Organização (opcional)</Label>
                <Input placeholder="Empresa LTDA" value={(currentConfig.organization as string) || ""} onChange={e => updateConfig("organization", e.target.value)} />
              </div>
            </>
          )}

          {/* EVENT - Group only */}
          {type === "event" && isGroup && (
            <>
              <div className="space-y-2">
                <Label>Nome do Evento</Label>
                <Input placeholder="Reunião de Equipe" value={(currentConfig.name as string) || ""} onChange={e => updateConfig("name", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Descrição</Label>
                <Textarea placeholder="Detalhes do evento..." value={(currentConfig.description as string) || ""} onChange={e => updateConfig("description", e.target.value)} rows={2} />
              </div>
              <div className="space-y-2">
                <Label>Data/Hora Início</Label>
                <Input type="datetime-local" value={(currentConfig.startDate as string) || ""} onChange={e => updateConfig("startDate", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Data/Hora Fim</Label>
                <Input type="datetime-local" value={(currentConfig.endDate as string) || ""} onChange={e => updateConfig("endDate", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Local (opcional)</Label>
                <Input placeholder="Sala de Reuniões" value={(currentConfig.location as string) || ""} onChange={e => updateConfig("location", e.target.value)} />
              </div>
            </>
          )}

          {/* DYNAMIC URL */}
          {type === "dynamic_url" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>URL Base</Label>
                <VariablePicker
                  isGroup={isGroup}
                  onSelect={(val) => {
                    const current = (currentConfig.url as string) || "";
                    updateConfig("url", current + val);
                  }}
                />
                <Input
                  placeholder="https://exemplo.com/arquivo.pdf?email={{email}}"
                  value={(currentConfig.url as string) || ""}
                  onChange={e => updateConfig("url", e.target.value)}
                />
                <p className="text-xs text-muted-foreground">O arquivo será baixado e enviado no momento do disparo.</p>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Legenda (opcional)</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  placeholder="Texto que acompanha o arquivo..."
                  className="resize-none font-mono text-sm"
                  rows={4}
                />
              </div>
            </div>
          )}

          {/* USER INPUT */}
          {type === "user_input" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Mensagem com Pergunta</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.question as string) || "";
                      updateConfig("question", current + val);
                    }}
                  />
                </div>
                <Textarea 
                  value={(currentConfig.question as string) || ""} 
                  onChange={(e) => updateConfig("question", e.target.value)} 
                  placeholder="Digite a pergunta que será enviada ao usuário..." 
                  className="resize-none font-mono text-sm" 
                  rows={4} 
                />
                <p className="text-xs text-muted-foreground">
                  Dica: Deixe em branco se a pergunta já foi feita na mensagem ou áudio anterior. O fluxo apenas aguardará a resposta do usuário sem enviar mensagem de texto adicional.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Salvar resposta em</Label>
                <Select
                  value={(currentConfig.targetField as string) || ""}
                  onValueChange={(val) => updateConfig("targetField", val)}
                >
                  <SelectTrigger className="w-full bg-white">
                    <SelectValue placeholder="Selecione o campo" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>Campos Padrões</SelectLabel>
                      <SelectItem value="name">Nome Completo (text)</SelectItem>
                      <SelectItem value="email">E-mail (text)</SelectItem>
                      <SelectItem value="document">CPF/CNPJ (text)</SelectItem>
                      <SelectItem value="company_name">Empresa (text)</SelectItem>
                      <SelectItem value="website">Site (text)</SelectItem>
                    </SelectGroup>
                    {customFieldsMetadata.length > 0 && (
                      <>
                        <SelectSeparator />
                        <SelectGroup>
                          <SelectLabel>Campos Personalizados</SelectLabel>
                          {customFieldsMetadata.map(field => (
                            <SelectItem key={field.id} value={field.name}>
                              {field.label} ({field.type})
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </>
                    )}
                  </SelectContent>
                </Select>
              </div>
              {(() => {
                let unit = (currentConfig.timeoutUnit as DelayUnit) || "";
                let value = typeof currentConfig.timeoutValue === "number" ? currentConfig.timeoutValue : undefined;

                if (!unit || value === undefined) {
                  // Legacy config fallback: previously the field was in minutes (e.g. 60 -> 3600000 ms)
                  const ms = typeof currentConfig.timeoutMs === "number" && currentConfig.timeoutMs > 0 ? currentConfig.timeoutMs : 3600000;
                  if (ms % 60000 === 0) {
                    unit = "minutes";
                    value = Math.max(1, Math.round(ms / 60000));
                  } else {
                    const derived = fromDelayMs(ms);
                    unit = derived.unit;
                    value = derived.value;
                  }
                }

                const handleTimeoutValueChange = (newVal: number) => {
                  const val = Math.max(1, newVal || 1);
                  const ms = toDelayMs(val, unit);
                  updateMultipleConfigs({
                    timeoutValue: val,
                    timeoutUnit: unit,
                    timeoutMs: ms,
                  });
                };

                const handleTimeoutUnitChange = (newUnit: DelayUnit) => {
                  const val = Math.max(1, value || 1);
                  const ms = toDelayMs(val, newUnit);
                  updateMultipleConfigs({
                    timeoutValue: val,
                    timeoutUnit: newUnit,
                    timeoutMs: ms,
                  });
                };

                return (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">Tempo de Espera Máximo</Label>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        type="number"
                        min="1"
                        value={value}
                        onChange={(e) => handleTimeoutValueChange(parseInt(e.target.value) || 1)}
                        className="h-9 rounded-xl bg-white"
                        placeholder="Ex: 60"
                      />
                      <Select
                        value={unit}
                        onValueChange={(val) => handleTimeoutUnitChange(val as DelayUnit)}
                      >
                        <SelectTrigger className="h-9 rounded-xl bg-white border-border/40">
                          <SelectValue placeholder="Selecione a unidade" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="seconds">Segundos</SelectItem>
                          <SelectItem value="minutes">Minutos</SelectItem>
                          <SelectItem value="hours">Horas</SelectItem>
                          <SelectItem value="days">Dias</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                );
              })()}
              <div className="flex items-center justify-between">
                <Label>Salvar mídia recebida?</Label>
                <Switch
                  checked={(currentConfig.saveMedia as boolean) || false}
                  onCheckedChange={checked => updateConfig("saveMedia", checked)}
                />
              </div>
            </div>
          )}

          {/* DELAY */}
          {type === "delay" && (() => {
            const normalized = normalizeDelayConfig(currentConfig);

            const handleValueChange = (newVal: number) => {
              const updatedValue = Math.max(0, newVal);
              const updatedDelayMs = toDelayMs(updatedValue, normalized.unit);
              updateMultipleConfigs({
                value: updatedValue,
                unit: normalized.unit,
                delayMs: updatedDelayMs
              });
            };

            const handleUnitChange = (newUnit: string) => {
              const updatedDelayMs = toDelayMs(normalized.value, newUnit);
              updateMultipleConfigs({
                value: normalized.value,
                unit: newUnit,
                delayMs: updatedDelayMs
              });
            };

            const handlePresetClick = (presetVal: number, presetUnit: string) => {
              const updatedDelayMs = toDelayMs(presetVal, presetUnit);
              updateMultipleConfigs({
                value: presetVal,
                unit: presetUnit,
                delayMs: updatedDelayMs
              });
            };

            return (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Tempo</Label>
                  <Input
                    type="number"
                    min={1}
                    value={normalized.value}
                    onChange={(e) => handleValueChange(Number(e.target.value))}
                    className="h-9 rounded-xl bg-white"
                  />
                </div>
                
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Unidade</Label>
                  <Select value={normalized.unit} onValueChange={handleUnitChange}>
                    <SelectTrigger className="h-9 rounded-xl bg-white border-border/40">
                      <SelectValue placeholder="Selecione a unidade" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="seconds">Segundos</SelectItem>
                      <SelectItem value="minutes">Minutos</SelectItem>
                      <SelectItem value="hours">Horas</SelectItem>
                      <SelectItem value="days">Dias</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground font-semibold">Presets rápidos</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_DELAYS.map((qd) => (
                      <Button
                        key={qd.label}
                        variant="outline"
                        size="sm"
                        type="button"
                        onClick={() => handlePresetClick(qd.value, qd.unit)}
                        className={cn(
                          "h-7 text-[11px] px-2.5 rounded-lg border-slate-200 hover:bg-[#8A3CFF]/5 hover:text-[#8A3CFF] hover:border-[#8A3CFF]/30 transition-colors",
                          normalized.value === qd.value && normalized.unit === qd.unit && "bg-[#8A3CFF]/10 text-[#8A3CFF] border-[#8A3CFF]/30 font-bold"
                        )}
                      >
                        {qd.label}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/60 mt-2 space-y-1.5">
                  <span className="text-xs font-bold text-slate-700 block">Preview</span>
                  <p className="text-[11px] text-muted-foreground leading-normal">
                    {!editingMessageId
                      ? `Este fluxo aguardará ${formatDelayLabel(normalized.delayMs)} antes de seguir.`
                      : `A próxima mensagem será enviada após ${formatDelayLabel(normalized.delayMs)}.`}
                  </p>
                </div>
              </div>
            );
          })()}

          {/* CONDITION - Novo Motor Extensível de Condições Múltiplas */}
          {node.nodeType === "condition" && (() => {
            const rules = (Array.isArray(currentConfig.rules) && currentConfig.rules.length > 0)
              ? (currentConfig.rules as any[])
              : currentConfig.conditionType
              ? [{
                  id: "yes",
                  category: (currentConfig.category as string) || "lead",
                  conditionType: currentConfig.conditionType as string,
                  parameters: (currentConfig.parameters as Record<string, unknown>) || {},
                }]
              : [];

            const updateRuleParameters = (ruleId: string, newParams: Record<string, unknown>) => {
              const updatedRules = rules.map((r) =>
                r.id === ruleId ? { ...r, parameters: newParams } : r
              );
              const first = updatedRules[0];
              onUpdate({
                ...currentConfig,
                category: first?.category || currentConfig.category,
                conditionType: first?.conditionType || currentConfig.conditionType,
                parameters: first?.parameters || currentConfig.parameters,
                rules: updatedRules,
              });
            };

            const removeRule = (ruleId: string) => {
              const filtered = rules.filter((r) => r.id !== ruleId);
              const first = filtered[0];
              onUpdate({
                ...currentConfig,
                category: first ? first.category : "",
                conditionType: first ? first.conditionType : "",
                parameters: first ? first.parameters : {},
                rules: filtered,
              });
            };

            return (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold text-slate-800">Regras da Condição</h3>
                    <p className="text-[11px] text-slate-500">Cada regra criará uma saída "Se esta condição for verdadeira".</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConditionModalOpen(true)}
                    className="rounded-xl text-xs shrink-0 font-semibold border-purple-200 text-purple-700 hover:bg-purple-50"
                  >
                    + Adicionar Condição
                  </Button>
                </div>

                {rules.length === 0 ? (
                  <div className="text-center py-8 px-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/30">
                    <p className="text-xs font-medium text-slate-600">Nenhuma condição selecionada</p>
                    <p className="text-[11px] text-slate-400 mt-1 mb-4">
                      Clique no botão abaixo para abrir o catálogo e selecionar uma regra para este bloco.
                    </p>
                    <Button
                      type="button"
                      onClick={() => setConditionModalOpen(true)}
                      className="rounded-xl bg-purple-600 text-white hover:bg-purple-700 text-xs shadow-sm font-semibold"
                    >
                      Abrir Catálogo de Condições
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {rules.map((rule, idx) => {
                      const activeDef = getConditionDefinition(rule.conditionType);
                      return (
                        <div key={rule.id || idx} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm relative">
                          <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
                            <div>
                              <span className="text-[9px] font-bold text-purple-600 uppercase tracking-wider">
                                {activeDef ? `Regra #${idx + 1} — ${activeDef.category.toUpperCase()}` : `Regra #${idx + 1}`}
                              </span>
                              <h4 className="text-xs font-bold text-slate-800">
                                {activeDef ? activeDef.label : "Condição"}
                              </h4>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => removeRule(rule.id)}
                              className="h-6 w-6 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                              title="Remover regra"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>

                          {activeDef && (
                            <ConditionEditors
                              conditionDef={activeDef}
                              config={{ parameters: rule.parameters }}
                              onChangeConfig={(newCfg) => {
                                updateRuleParameters(rule.id, (newCfg.parameters as Record<string, unknown>) || {});
                              }}
                              activeCompanyId={activeCompanyId}
                              customFieldsMetadata={customFieldsMetadata}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Condition Selector Modal */}
                <ConditionSelectorModal
                  open={conditionModalOpen}
                  onOpenChange={setConditionModalOpen}
                  onSelectCondition={(selectedCond) => {
                    const newRule = {
                      id: "rule_" + crypto.randomUUID().substring(0, 8),
                      category: selectedCond.category,
                      conditionType: selectedCond.type,
                      parameters: {
                        ...(selectedCond.defaultParameters || {}),
                      },
                    };
                    const updatedRules = [...rules, newRule];
                    const first = updatedRules[0];
                    onUpdate({
                      ...currentConfig,
                      category: first.category,
                      conditionType: first.conditionType,
                      parameters: first.parameters,
                      rules: updatedRules,
                    });
                  }}
                />
              </div>
            );
          })()}

          {/* RANDOMIZER - weighted random or round-robin branching */}
          {node.nodeType === "randomizer" && (() => {
            const mode = (currentConfig.mode as string) || "weighted_random";
            const branches = ((currentConfig.branches as RandomizerBranch[]) || []).slice().sort((a, b) => a.position - b.position);
            const totalWeight = branches.reduce((sum, b) => sum + (Number(b.weight) || 0), 0);

            const distributeEqually = (list: RandomizerBranch[]): RandomizerBranch[] => {
              const n = list.length;
              if (n === 0) return list;
              const base = Math.floor(100 / n);
              const remainder = 100 % n;
              return list.map((b, idx) => ({
                ...b,
                weight: base + (idx < remainder ? 1 : 0),
              }));
            };

            const updateBranch = (index: number, patch: Partial<RandomizerBranch>) => {
              const updated = branches.map((b, i) => (i === index ? { ...b, ...patch } : b));
              updateConfig("branches", updated);
            };

            return (
              <>
                <div className="space-y-2">
                  <Label>Modo de distribuição</Label>
                  <Select value={mode} onValueChange={v => updateConfig("mode", v)}>
                    <SelectTrigger className="rounded-xl border-border/40"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="weighted_random">Aleatório por porcentagem</SelectItem>
                      <SelectItem value="round_robin">Rodízio sequencial</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium">Ramificações (2 a 10)</Label>
                    <div className="flex gap-2">
                      {mode === "weighted_random" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-xs text-primary font-semibold hover:bg-slate-100"
                          onClick={() => {
                            const updated = distributeEqually(branches);
                            updateConfig("branches", updated);
                          }}
                        >
                          <RefreshCw className="h-3 w-3 mr-1" /> Distribuir igualmente
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 text-xs font-semibold"
                        onClick={() => {
                          if (branches.length >= 10) return;
                          const nextLetter = String.fromCharCode(65 + branches.length);
                          const rawList = [
                            ...branches,
                            { id: crypto.randomUUID(), label: nextLetter, weight: 0, position: branches.length },
                          ];
                          const updated = distributeEqually(rawList);
                          updateConfig("branches", updated);
                        }}
                        disabled={branches.length >= 10}
                      >
                        <Plus className="h-3.5 w-3.5 mr-1" /> Adicionar
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {(() => {
                      const sliderColors = [
                        { class: "slider-blue", hex: "#3b82f6" },
                        { class: "slider-green", hex: "#22c55e" },
                        { class: "slider-yellow", hex: "#eab308" },
                        { class: "slider-red", hex: "#ef4444" },
                        { class: "slider-purple", hex: "#a855f7" },
                        { class: "slider-orange", hex: "#f97316" },
                        { class: "slider-pink", hex: "#ec4899" },
                        { class: "slider-indigo", hex: "#6366f1" },
                        { class: "slider-cyan", hex: "#06b6d4" },
                        { class: "slider-teal", hex: "#14b8a6" },
                      ];

                      return branches.map((branch, i) => {
                        const colorObj = sliderColors[i % sliderColors.length];
                        return (
                          <div key={branch.id} className="space-y-1.5 p-2 rounded-lg bg-slate-50/50 border border-slate-100">
                            <div className="flex gap-3 items-center">
                              <Input
                                value={branch.label}
                                onChange={e => updateBranch(i, { label: e.target.value })}
                                placeholder={`Ramo ${i + 1}`}
                                className="h-8 text-xs font-bold w-20 shrink-0 bg-white"
                              />

                              {mode === "weighted_random" ? (
                                <div className="flex-1 flex items-center gap-3">
                                  <style>{`
                                    .${colorObj.class}::-webkit-slider-thumb { border: 2px solid ${colorObj.hex} !important; -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%; background: white; cursor: pointer; transition: transform 0.1s; }
                                    .${colorObj.class}::-webkit-slider-thumb:hover { transform: scale(1.1); }
                                    .${colorObj.class}::-moz-range-thumb { border: 2px solid ${colorObj.hex} !important; width: 16px; height: 16px; border-radius: 50%; background: white; cursor: pointer; }
                                  `}</style>
                                  <input
                                    type="range"
                                    min="0"
                                    max="100"
                                    value={branch.weight}
                                    onChange={e => {
                                      updateBranch(i, { weight: Math.round(Number(e.target.value)) });
                                    }}
                                    className={cn("w-full h-1.5 rounded-full appearance-none cursor-pointer bg-slate-200/80 accent-transparent", colorObj.class)}
                                    style={{
                                      background: `linear-gradient(to right, ${colorObj.hex} 0%, ${colorObj.hex} ${branch.weight}%, #e2e8f0 ${branch.weight}%, #e2e8f0 100%)`
                                    }}
                                  />
                                  <div className="flex items-center gap-1 shrink-0">
                                    <Input
                                      type="number"
                                      min={0}
                                      max={100}
                                      value={branch.weight}
                                      onChange={e => {
                                        const val = Math.min(100, Math.max(0, Math.round(Number(e.target.value))));
                                        updateBranch(i, { weight: val });
                                      }}
                                      className="w-14 h-8 text-center text-xs font-bold bg-white"
                                    />
                                    <span className="text-xs text-muted-foreground font-semibold">%</span>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex-1 text-xs text-muted-foreground font-medium">
                                  Será selecionado em rodízio sequencial
                                </div>
                              )}

                              {branches.length > 2 && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 shrink-0 hover:bg-slate-100"
                                  onClick={() => {
                                    const rawList = branches.filter((_, j) => j !== i);
                                    const updated = distributeEqually(rawList).map((b, j) => ({ ...b, position: j }));
                                    updateConfig("branches", updated);
                                  }}
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>

                  {mode === "weighted_random" && (
                    <div className="space-y-1 mt-1">
                      <p className={cn(
                        "text-xs font-semibold",
                        totalWeight === 100 ? "text-emerald-600" : totalWeight > 100 ? "text-destructive" : "text-amber-600"
                      )}>
                        Total: {totalWeight}% {totalWeight !== 100 && "— os percentuais precisam totalizar 100% para salvar"}
                      </p>
                      {branches.some(b => Number(b.weight) === 0) && (
                        <p className="text-xs text-amber-600 font-medium">Ramo(s) com 0% nunca serão escolhidos.</p>
                      )}
                    </div>
                  )}
                </div>
              </>
            );
          })()}

          {/* ACTION - Novo Motor Extensível de Ações CRM */}
          {(isActionNode || node.nodeType === "action" || type === "action" || isActionSubType(type) || isActionSubType(node.nodeType)) && (() => {
            const actionType = (currentConfig.actionType as string) || (isActionSubType(node.nodeType) && node.nodeType !== "action" ? node.nodeType : undefined) || (isActionSubType(type) && type !== "action" ? type : undefined) || "create_lead";
            const activeDef = getActionDefinition(actionType);

            return (
              <div className="space-y-5">
                {/* Header card for selected action */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="text-[10px] font-bold text-amber-600 uppercase tracking-wider">
                        {activeDef ? `Categoria: ${activeDef.category.toUpperCase()}` : "Ação Nenhuma"}
                      </span>
                      <h3 className="text-sm font-bold text-slate-800 mt-0.5">
                        {activeDef ? activeDef.label : "Selecione uma Ação"}
                      </h3>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        {activeDef ? activeDef.description : "Escolha qual mutação de CRM este bloco executará."}
                      </p>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setActionModalOpen(true)}
                      className="rounded-xl text-xs shrink-0 font-semibold border-amber-200 text-amber-700 hover:bg-amber-50"
                    >
                      {activeDef ? "Alterar Ação" : "Selecionar Ação"}
                    </Button>
                  </div>
                </div>

                {/* Action Specific Form */}
                {activeDef ? (
                  <ActionEditors
                    actionDef={activeDef}
                    config={currentConfig}
                    onChangeConfig={(newConfig) => {
                      onUpdate(newConfig);
                    }}
                    activeCompanyId={activeCompanyId}
                    customFieldsMetadata={customFieldsMetadata}
                  />
                ) : (
                  <div className="text-center py-8 px-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/30">
                    <p className="text-xs font-medium text-slate-600">Nenhuma ação selecionada</p>
                    <p className="text-[11px] text-slate-400 mt-1 mb-4">
                      Clique no botão abaixo para abrir o catálogo e selecionar uma ação para este bloco.
                    </p>
                    <Button
                      type="button"
                      onClick={() => setActionModalOpen(true)}
                      className="rounded-xl bg-amber-500 text-white hover:bg-amber-600 text-xs shadow-sm font-semibold"
                    >
                      Abrir Catálogo de Ações
                    </Button>
                  </div>
                )}

                {/* Action Selector Modal */}
                <ActionSelectorModal
                  open={actionModalOpen}
                  onOpenChange={setActionModalOpen}
                  onSelectAction={(selectedAction) => {
                    const updated = {
                      ...currentConfig,
                      category: selectedAction.category,
                      actionType: selectedAction.type,
                      parameters: {
                        ...(selectedAction.defaultParameters || {}),
                      },
                    };
                    onUpdate(updated);
                  }}
                />
              </div>
            );
          })()}

          {type === "channel_select" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Selecionar Instância de Envio (WhatsApp)</Label>
                <Select value={(currentConfig.instanceId as string) || ""} onValueChange={v => updateConfig("instanceId", v)}>
                  <SelectTrigger className="rounded-xl border-border/40"><SelectValue placeholder="Selecione a instância..." /></SelectTrigger>
                  <SelectContent>
                    {activeInstances.map(i => (
                      <SelectItem key={i.id} value={i.id}>
                        {i.name} ({i.phone || "Sem número"})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Caso a instância falhe (Fallback)</Label>
                <Select value={(currentConfig.fallbackType as string) || "last_sender"} onValueChange={v => updateConfig("fallbackType", v)}>
                  <SelectTrigger className="rounded-xl border-border/40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="last_sender">🔄 Usar o último canal que enviou com sucesso</SelectItem>
                    <SelectItem value="default_campaign">🏢 Usar canal padrão da campanha</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {/* BULK_DISPATCH - Disparo em massa */}
          {node.nodeType === "bulk_dispatch" && (
            <BulkDispatchConfig config={currentConfig} onChange={updateMultipleConfigs} />
          )}

          {/* TRIGGER_WORKFLOW - Ativar outro fluxo */}
          {node.nodeType === "trigger_workflow" && (() => {
            const filteredWorkflows = workflows
              .filter((w) => {
                const isCurrentlySelected = 
                  w.id === currentConfig.targetWorkflowId || 
                  w.sourceId === currentConfig.targetWorkflowId ||
                  w.id === currentConfig.workflowId ||
                  w.sourceId === currentConfig.workflowId ||
                  w.id === currentConfig.sequenceId ||
                  w.sourceId === currentConfig.sequenceId;
                return isCurrentlySelected || isActionTriggerWorkflow(w);
              })
              .sort((a, b) => (a.name || "").localeCompare(b.name || "", "pt-BR", { numeric: true, sensitivity: "base" }));

            const selectedWf = workflows.find(
              (w) => w.id === currentConfig.targetWorkflowId || w.sourceId === currentConfig.targetWorkflowId ||
                     w.id === currentConfig.workflowId || w.sourceId === currentConfig.workflowId ||
                     w.id === currentConfig.sequenceId || w.sourceId === currentConfig.sequenceId
            );
            const hasAction = selectedWf ? isActionTriggerWorkflow(selectedWf) : false;

            return (
              <div className="space-y-4">
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-50/50 p-3.5 space-y-2">
                  <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
                    <Workflow className="h-4 w-4 text-emerald-600" />
                    <span>Ativar outro fluxo</span>
                  </div>
                  <p className="text-xs text-emerald-700/90 leading-relaxed">
                    Quando o contato chegar neste bloco, a automação selecionada abaixo será iniciada para ele, repassando o contato, variáveis e histórico.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-slate-700">Fluxo a ser ativado</Label>
                    <span className="text-[10px] text-muted-foreground font-medium">
                      {filteredWorkflows.length} {filteredWorkflows.length === 1 ? "fluxo disponível" : "fluxos disponíveis"}
                    </span>
                  </div>
                  <Select
                    value={(currentConfig.targetWorkflowId as string) || (currentConfig.workflowId as string) || (currentConfig.sequenceId as string) || ""}
                    onValueChange={(val) => {
                      const selected = workflows.find((w) => w.id === val || w.sourceId === val);
                      const name = selected?.name || "Workflow";
                      updateMultipleConfigs({
                        targetWorkflowId: val,
                        targetWorkflowName: name,
                        targetWorkflowSourceId: selected?.sourceId || val,
                        workflowId: val,
                        workflowName: name,
                        sequenceId: val,
                        sequenceName: name,
                      });
                    }}
                  >
                    <SelectTrigger className="rounded-xl border-border/60 h-10">
                      <SelectValue placeholder="Selecione o fluxo a ser disparado..." />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {filteredWorkflows.length === 0 ? (
                        <div className="p-4 text-xs text-muted-foreground text-center space-y-1.5">
                          <p className="font-semibold text-slate-700">Nenhum fluxo com gatilho "Outra automação" encontrado</p>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Adicione o gatilho de sistema <strong>"Outra automação"</strong> no início do fluxo que deseja acionar.
                          </p>
                        </div>
                      ) : (
                        filteredWorkflows.map((wf) => {
                          const wfHasAction = isActionTriggerWorkflow(wf);
                          return (
                            <SelectItem key={wf.id} value={wf.id}>
                              <div className="flex items-center gap-2">
                                <Workflow className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                <span className="font-medium text-slate-800">{wf.name}</span>
                                {wfHasAction && (
                                  <Badge
                                    variant="outline"
                                    className="text-[9px] h-4 px-1.5 font-normal bg-purple-50 text-purple-700 border-purple-200 gap-0.5"
                                  >
                                    <Zap className="h-2.5 w-2.5 text-purple-600" /> Outra automação
                                  </Badge>
                                )}
                                {wf.status && (
                                  <Badge
                                    variant="outline"
                                    className={cn(
                                      "text-[10px] h-5 px-1.5 ml-1 font-normal",
                                      wf.status === "active"
                                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                        : "bg-slate-50 text-slate-500 border-slate-200"
                                    )}
                                  >
                                    {wf.status === "active" ? "Ativo" : wf.status}
                                  </Badge>
                                )}
                              </div>
                            </SelectItem>
                          );
                        })
                      )}
                    </SelectContent>
                  </Select>
                </div>

                {Boolean((currentConfig.targetWorkflowId as string) || (currentConfig.workflowId as string)) && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Fluxo Vinculado</span>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-800">
                        {(currentConfig.targetWorkflowName as string) || (currentConfig.workflowName as string) || selectedWf?.name || "Automação vinculada"}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {hasAction ? (
                          <Badge variant="secondary" className="text-[10px] bg-purple-100 text-purple-800 border-purple-200 gap-1">
                            <Zap className="h-2.5 w-2.5 text-purple-600" /> Gatilho Sistema
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px] bg-emerald-100 text-emerald-800">
                            Pronto para disparar
                          </Badge>
                        )}
                      </div>
                    </div>
                    {selectedWf && !hasAction && (
                      <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 leading-relaxed">
                        ⚠️ <strong>Atenção:</strong> O fluxo selecionado não possui o gatilho <em>"Outra automação"</em> configurado em seus gatilhos de início.
                      </p>
                    )}
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Ao executar este nó, o contato será direcionado para o fluxo selecionado. O fluxo atual continuará normalmente caso haja novos blocos conectados à saída.
                    </p>
                  </div>
                )}
              </div>
            );
          })()}

          {/* FIELD_OP - Removido daqui, agora é renderizado via FieldMappingEditor no NodeEditorModal */}


          {/* NOTIFICATION NODE */}
          {node.nodeType === "notification" && (() => {
            const recipientType = (currentConfig.recipientType as string) || "all";
            const departmentId = (currentConfig.departmentId as string) || "";
            const userId = (currentConfig.userId as string) || "";
            const title = (currentConfig.title as string) || "";
            const message = (currentConfig.message as string) || "";
            const openChatOnClick = (currentConfig.openChatOnClick as boolean) ?? true;

            return (
              <div className="space-y-4">
                <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-start gap-2.5">
                  <Bell className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                  <div className="text-xs text-amber-800 leading-relaxed">
                    Este nó enviará uma notificação no <strong>Sininho do Sistema</strong> e um <strong>Push Mobile</strong> para os usuários selecionados. Ao clicar, a tela do chat com o lead será aberta diretamente.
                  </div>
                </div>

                {/* Tipo de Destinatário */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Quem deve receber a notificação?
                  </Label>
                  <Select
                    value={recipientType}
                    onValueChange={(val) => {
                      updateConfig("recipientType", val);
                      if (val === "all" || val === "lead_owner") {
                        updateConfig("departmentId", null);
                        updateConfig("userId", null);
                      }
                    }}
                  >
                    <SelectTrigger className="text-xs">
                      <SelectValue placeholder="Selecione o destinatário" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">
                        🏢 Todos os membros da empresa
                      </SelectItem>
                      <SelectItem value="department" className="text-xs">
                        👥 Todos os membros de um departamento
                      </SelectItem>
                      <SelectItem value="user" className="text-xs">
                        👤 Usuário específico
                      </SelectItem>
                      <SelectItem value="lead_owner" className="text-xs">
                        🎯 Responsável atual pelo Lead
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Selecionar Departamento se tipo for department */}
                {recipientType === "department" && (
                  <div className="space-y-1.5 pl-3 border-l-2 border-amber-500">
                    <Label className="text-xs font-semibold text-slate-700">Selecione o Departamento *</Label>
                    <Select
                      value={departmentId}
                      onValueChange={(val) => updateConfig("departmentId", val)}
                    >
                      <SelectTrigger className="text-xs">
                        <SelectValue placeholder="Escolha um departamento..." />
                      </SelectTrigger>
                      <SelectContent>
                        {departments.length === 0 ? (
                          <div className="p-2 text-xs text-slate-400 text-center">
                            Nenhum departamento cadastrado. Crie no painel Super Admin.
                          </div>
                        ) : (
                          departments.map((d) => (
                            <SelectItem key={d.id} value={d.id} className="text-xs">
                              {d.name} {d.member_count !== undefined ? `(${d.member_count} membros)` : ""}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Selecionar Usuário se tipo for user */}
                {recipientType === "user" && (
                  <div className="space-y-1.5 pl-3 border-l-2 border-amber-500">
                    <Label className="text-xs font-semibold text-slate-700">Selecione o Usuário *</Label>
                    <Select
                      value={userId}
                      onValueChange={(val) => updateConfig("userId", val)}
                    >
                      <SelectTrigger className="text-xs">
                        <SelectValue placeholder="Escolha um usuário..." />
                      </SelectTrigger>
                      <SelectContent>
                        {companyMembers.length === 0 ? (
                          <div className="p-2 text-xs text-slate-400 text-center">
                            Nenhum usuário encontrado na empresa
                          </div>
                        ) : (
                          companyMembers.map((m) => (
                            <SelectItem key={m.user_id} value={m.user_id} className="text-xs">
                              {m.full_name || m.email || m.user_id}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Título da Notificação */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Título / Assunto *
                    </Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        updateConfig("title", title + val);
                      }}
                    />
                  </div>
                  <Input
                    placeholder="Ex: Novo lead atribuído: {{lead.name}}"
                    value={title}
                    onChange={(e) => updateConfig("title", e.target.value)}
                    className="text-xs"
                  />
                </div>

                {/* Mensagem da Notificação */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Mensagem da Notificação *
                    </Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        updateConfig("message", message + val);
                      }}
                    />
                  </div>
                  <Textarea
                    placeholder="Ex: O lead {{lead.name}} ({{lead.phone}}) acabou de entrar e precisa de atendimento imediato."
                    value={message}
                    onChange={(e) => updateConfig("message", e.target.value)}
                    rows={3}
                    className="text-xs"
                  />
                </div>

                {/* Abrir Chat ao clicar */}
                <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <div className="space-y-0.5">
                    <Label className="text-xs font-medium text-slate-800">Abrir Chat do Lead ao Clicar</Label>
                    <p className="text-[11px] text-slate-500">
                      Redireciona diretamente para a conversa de atendimento do lead.
                    </p>
                  </div>
                  <Switch
                    checked={openChatOnClick}
                    onCheckedChange={(checked) => updateConfig("openChatOnClick", checked)}
                  />
                </div>
              </div>
            );
          })()}

          {/* CREATE GROUP NODE (Criar Grupo) */}
          {node.nodeType === "create_group" && (() => {
            const groupName = (currentConfig.groupName as string) || "";
            const photoUrl = (currentConfig.photoUrl as string) || "";
            const description = (currentConfig.description as string) || "";
            const phones = Array.isArray(currentConfig.phones) ? (currentConfig.phones as string[]) : [];
            const folderId = (currentConfig.folderId as string) || "none";
            const autoSetWebhookResponse = (currentConfig.autoSetWebhookResponse as boolean) ?? true;

            const handleAddPhone = () => {
              updateConfig("phones", [...phones, ""]);
            };

            const handleUpdatePhone = (idx: number, val: string) => {
              const updated = [...phones];
              updated[idx] = val;
              updateConfig("phones", updated);
            };

            const handleRemovePhone = (idx: number) => {
              const updated = phones.filter((_, i) => i !== idx);
              updateConfig("phones", updated);
            };

            return (
              <div className="space-y-4">
                <div className="p-3 bg-indigo-500/10 border border-indigo-500/20 rounded-xl flex items-start gap-2.5">
                  <FolderPlus className="h-4 w-4 text-indigo-600 mt-0.5 shrink-0" />
                  <div className="text-xs text-indigo-800 leading-relaxed">
                    Este nó é dedicado à <strong>criação de um novo grupo</strong>. Ele cria o grupo no WhatsApp com foto, descrição e participantes, cadastra-o no sistema e o organiza na pasta selecionada.
                  </div>
                </div>

                {/* Seleção de Múltiplas Instâncias / Rotação */}
                <div className="space-y-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5 text-indigo-600" />
                      Instâncias para Criação do Grupo
                    </Label>
                    <Badge variant="outline" className="text-[10px] font-normal">
                      {((currentConfig.instanceIds as string[]) || []).length > 0
                        ? `${((currentConfig.instanceIds as string[]) || []).length} de ${activeInstances.length} selecionada(s)`
                        : "Padrão"}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Selecione uma ou mais instâncias. Se marcar mais de uma, o sistema alternará entre elas dinamicamente na criação dos grupos.
                  </p>

                  <div className="space-y-1.5 pt-1 max-h-48 overflow-y-auto pr-1">
                    {activeInstances.length === 0 ? (
                      <p className="text-xs text-slate-400 italic">Nenhuma instância WhatsApp encontrada.</p>
                    ) : (
                      activeInstances.map((inst) => {
                        const selectedList: string[] = Array.isArray(currentConfig.instanceIds)
                          ? (currentConfig.instanceIds as string[])
                          : (currentConfig.instanceId ? [currentConfig.instanceId as string] : []);
                        const isChecked = selectedList.includes(inst.id);

                        const toggleInstance = (e?: React.MouseEvent) => {
                          if (e) e.stopPropagation();
                          const next = isChecked
                            ? selectedList.filter((id) => id !== inst.id)
                            : [...selectedList, inst.id];
                          
                          updateMultipleConfigs({
                            instanceIds: next,
                            instanceId: next[0] || "",
                          });
                        };

                        return (
                          <div
                            key={inst.id}
                            role="button"
                            tabIndex={0}
                            onClick={toggleInstance}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                toggleInstance();
                              }
                            }}
                            className={`flex items-center justify-between p-2.5 rounded-lg border text-xs cursor-pointer select-none transition-colors ${
                              isChecked
                                ? "bg-indigo-50 border-indigo-400 text-indigo-950 font-medium shadow-2xs"
                                : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 truncate">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleInstance()}
                                onClick={(e) => e.stopPropagation()}
                                className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                              />
                              <span className="truncate">{inst.name}</span>
                              {inst.phone && (
                                <span className="text-[10px] text-slate-400">({inst.phone})</span>
                              )}
                            </div>
                            <span
                              title={inst.status === "connected" ? "Conectada" : "Desconectada"}
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                inst.status === "connected" ? "bg-emerald-500" : "bg-slate-300"
                              }`}
                            />
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Nome do Grupo */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Nome do Grupo *
                    </Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        updateConfig("groupName", groupName + val);
                      }}
                    />
                  </div>
                  <Input
                    placeholder="Ex: Projeto {{lead.name}} - Onboarding"
                    value={groupName}
                    onChange={(e) => updateConfig("groupName", e.target.value)}
                    className="text-xs"
                  />
                </div>

                {/* Foto / Imagem do Grupo (Upload ou Biblioteca ou URL) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Foto do Grupo
                    </Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        const current = (currentConfig.photoUrl as string) || (currentConfig.url as string) || "";
                        updateMultipleConfigs({ photoUrl: current + val, url: current + val });
                      }}
                    />
                  </div>
                  {renderMediaUploader ? renderMediaUploader({
                    mediaType: "image",
                    currentUrl: (currentConfig.photoUrl as string) || (currentConfig.url as string) || "",
                    onUpload: (url) => updateMultipleConfigs({ photoUrl: url, url }),
                    onUrlChange: (url) => updateMultipleConfigs({ photoUrl: url, url }),
                    placeholder: "https://sua-empresa.com/logo-grupo.png",
                  }) : (
                    <MediaUploader
                      mediaType="image"
                      currentUrl={(currentConfig.photoUrl as string) || (currentConfig.url as string) || ""}
                      onUpload={(url) => updateMultipleConfigs({ photoUrl: url, url })}
                      onUrlChange={(url) => updateMultipleConfigs({ photoUrl: url, url })}
                      placeholder="https://sua-empresa.com/logo-grupo.png"
                    />
                  )}
                  <p className="text-[11px] text-slate-400">
                    Faça upload, escolha na biblioteca de mídias ou insira uma URL/variável dinâmica.
                  </p>
                </div>

                {/* Descrição do Grupo */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Descrição do Grupo
                    </Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        updateConfig("description", description + val);
                      }}
                    />
                  </div>
                  <Textarea
                    placeholder="Ex: Grupo de atendimento oficial do cliente {{lead.name}}."
                    value={description}
                    onChange={(e) => updateConfig("description", e.target.value)}
                    rows={2}
                    className="text-xs"
                  />
                </div>

                {/* Pasta de Destino no Sistema */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Pasta no Painel de Grupos
                  </Label>
                  <Select
                    value={folderId}
                    onValueChange={(val) => updateConfig("folderId", val === "none" ? null : val)}
                  >
                    <SelectTrigger className="text-xs">
                      <SelectValue placeholder="Selecione a pasta do grupo..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none" className="text-xs text-slate-500">
                        📁 Raiz (Sem pasta específica)
                      </SelectItem>
                      {groupFolders.map((f) => (
                        <SelectItem key={f.id} value={f.id} className="text-xs">
                          📁 {f.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Participantes Iniciais */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Participantes Iniciais
                    </Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleAddPhone}
                      className="h-6 text-[11px] text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 gap-1 px-2"
                    >
                      <Plus className="h-3 w-3" /> Adicionar Número
                    </Button>
                  </div>

                  {phones.length === 0 ? (
                    <div className="p-3 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-center">
                      <p className="text-xs text-slate-500">Nenhum participante configurado.</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Clique em "Adicionar Número" ou use {"{{lead.phone}}"}.</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {phones.map((phone, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <Input
                            placeholder="Ex: 5511999999999 ou {{lead.phone}}"
                            value={phone}
                            onChange={(e) => handleUpdatePhone(idx, e.target.value)}
                            className="text-xs flex-1"
                          />
                          <VariablePicker
                            isGroup={isGroup}
                            onSelect={(val) => {
                              handleUpdatePhone(idx, phone + val);
                            }}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => handleRemovePhone(idx)}
                            className="h-8 w-8 text-slate-400 hover:text-rose-600 shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Resposta do Webhook / Saída de Dados */}
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label className="text-xs font-semibold text-slate-800">
                        Disponibilizar Resposta e Dados de Saída
                      </Label>
                      <p className="text-[11px] text-slate-500">
                        Gera as variáveis para responder ao webhook ou enviar aos próximos nós:
                      </p>
                    </div>
                    <Switch
                      checked={autoSetWebhookResponse}
                      onCheckedChange={(checked) => updateConfig("autoSetWebhookResponse", checked)}
                    />
                  </div>

                  <div className="bg-white p-2 rounded-lg border border-slate-200 text-[11px] font-mono text-slate-600 space-y-0.5">
                    <div>• group.id (ID no sistema)</div>
                    <div>• group.jid (JID WhatsApp: ...@g.us)</div>
                    <div>• group.name (Nome final do grupo)</div>
                    <div>• group.photo_url (Foto do grupo)</div>
                    <div>• group.invite_link (Link de convite)</div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* WEBHOOK RESPONSE NODE (Responder Webhook / Origem) */}
          {node.nodeType === "webhook_response" && (() => {
            const responseMode = (currentConfig.responseMode as string) || "n8n_raw";
            const statusCode = (currentConfig.statusCode as number) || 200;
            const customJson = (currentConfig.customJson as string) || "{\n  \"success\": true,\n  \"group\": {{group}}\n}";

            return (
              <div className="space-y-4">
                <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex items-start gap-2.5">
                  <SendHorizontal className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                  <div className="text-xs text-emerald-900 leading-relaxed">
                    Este nó <strong>responde à requisição que originou a execução</strong> (Webhook / Chamada de API externa). Ele finaliza a resposta HTTP devolvendo os dados processados pelo fluxo.
                  </div>
                </div>

                {/* Modo de Resposta */}
                <div className="space-y-2">
                  <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Origem dos Dados de Resposta
                  </Label>
                  <div className="grid grid-cols-1 gap-2">
                    <div
                      onClick={() => updateConfig("responseMode", "n8n_raw")}
                      className={cn(
                        "p-3 rounded-xl border text-left cursor-pointer transition-all flex items-start gap-3",
                        responseMode === "n8n_raw"
                          ? "border-emerald-500 bg-emerald-50/50 shadow-sm ring-1 ring-emerald-400"
                          : "border-slate-200 bg-white hover:bg-slate-50"
                      )}
                    >
                      <div className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-emerald-600">
                        {responseMode === "n8n_raw" && <div className="h-2 w-2 rounded-full bg-emerald-600" />}
                      </div>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-slate-800">
                          Repassar resposta recebida do N8N (Recomendado)
                        </div>
                        <div className="text-[11px] text-slate-500 leading-snug">
                          Devolve diretamente o JSON e os dados retornados pela execução do N8N / nó de criação de grupo.
                        </div>
                      </div>
                    </div>

                    <div
                      onClick={() => updateConfig("responseMode", "group_data")}
                      className={cn(
                        "p-3 rounded-xl border text-left cursor-pointer transition-all flex items-start gap-3",
                        responseMode === "group_data"
                          ? "border-emerald-500 bg-emerald-50/50 shadow-sm ring-1 ring-emerald-400"
                          : "border-slate-200 bg-white hover:bg-slate-50"
                      )}
                    >
                      <div className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-emerald-600">
                        {responseMode === "group_data" && <div className="h-2 w-2 rounded-full bg-emerald-600" />}
                      </div>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-slate-800">
                          Dados Padronizados do Grupo
                        </div>
                        <div className="text-[11px] text-slate-500 leading-snug">
                          Retorna um objeto estruturado com groupId, groupJid, groupName, groupPhoto e groupInviteLink.
                        </div>
                      </div>
                    </div>

                    <div
                      onClick={() => updateConfig("responseMode", "custom_json")}
                      className={cn(
                        "p-3 rounded-xl border text-left cursor-pointer transition-all flex items-start gap-3",
                        responseMode === "custom_json"
                          ? "border-emerald-500 bg-emerald-50/50 shadow-sm ring-1 ring-emerald-400"
                          : "border-slate-200 bg-white hover:bg-slate-50"
                      )}
                    >
                      <div className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-emerald-600">
                        {responseMode === "custom_json" && <div className="h-2 w-2 rounded-full bg-emerald-600" />}
                      </div>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-slate-800">
                          JSON Personalizado
                        </div>
                        <div className="text-[11px] text-slate-500 leading-snug">
                          Escreva um JSON customizado utilizando variáveis dinâmicas do fluxo.
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Código de Status HTTP */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Status HTTP da Resposta
                  </Label>
                  <Select
                    value={String(statusCode)}
                    onValueChange={(val) => updateConfig("statusCode", Number(val))}
                  >
                    <SelectTrigger className="text-xs">
                      <SelectValue placeholder="Selecione o status HTTP..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="200" className="text-xs">200 - Sucesso (OK)</SelectItem>
                      <SelectItem value="201" className="text-xs">201 - Criado com Sucesso (Created)</SelectItem>
                      <SelectItem value="202" className="text-xs">202 - Aceito / Em Processamento (Accepted)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Editor de JSON se custom_json */}
                {responseMode === "custom_json" && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        Estrutura do JSON de Resposta
                      </Label>
                      <VariablePicker
                        isGroup={isGroup}
                        sequenceId={sequenceId}
                        onSelect={(val) => updateConfig("customJson", customJson + val)}
                      />
                    </div>
                    <Textarea
                      value={customJson}
                      onChange={(e) => updateConfig("customJson", e.target.value)}
                      placeholder='{\n  "success": true,\n  "groupId": "{{group.id}}"\n}'
                      rows={6}
                      className="font-mono text-xs bg-slate-50"
                    />
                    <p className="text-[10px] text-slate-400">
                      Você pode usar variáveis como &#123;&#123;group.id&#125;&#125;, &#123;&#123;group.invite_link&#125;&#125;, &#123;&#123;lead.name&#125;&#125; etc.
                    </p>
                  </div>
                )}

                {/* Pré-visualização do retorno */}
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5">
                  <Label className="text-[11px] font-semibold text-slate-700">
                    Exemplo do retorno enviado para a requisição:
                  </Label>
                  <pre className="bg-white p-2.5 rounded-lg border border-slate-200 text-[10px] font-mono text-slate-700 overflow-x-auto">
                    {responseMode === "n8n_raw"
                      ? JSON.stringify({
                          id: "12036340870798018@g.us",
                          name: "SUPORTE VIP | Estevão Dutra",
                          inviteLink: "https://chat.whatsapp.com/...",
                          participants: ["5512982402981@c.us", "..."]
                        }, null, 2)
                      : responseMode === "group_data"
                      ? JSON.stringify({
                          success: true,
                          groupId: "12036340870798018",
                          groupJid: "12036340870798018@g.us",
                          groupName: "SUPORTE VIP | Estevão Dutra",
                          groupInviteLink: "https://chat.whatsapp.com/...",
                          groupPhoto: "https://..."
                        }, null, 2)
                      : customJson}
                  </pre>
                </div>
              </div>
            );
          })()}

          {/* COMING SOON placeholders - API / AI Assistant / legacy js_code */}
          {(node.nodeType === "api_call" || node.nodeType === "ai_agent" || node.nodeType === "js_code") && (
            <div className="p-3 rounded-lg bg-muted/50 border flex gap-2">
              <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
              <p className="text-xs text-muted-foreground">
                Este tipo de bloco ainda não está disponível para execução. Você pode mantê-lo no fluxo, mas ele não enviará nada até esta função ser lançada.
              </p>
            </div>
          )}

          {/* NOTIFY - Group only */}
          {node.nodeType === "notify" && isGroup && (
            <>
              <div className="space-y-2">
                <Label>Mensagem da Notificação</Label>
                <Textarea placeholder="Digite a notificação..." value={(currentConfig.message as string) || ""} onChange={e => updateConfig("message", e.target.value)} rows={3} />
              </div>
              <div className="flex items-center justify-between">
                <Label>Notificar admins</Label>
                <Switch checked={(currentConfig.notifyAdmins as boolean) ?? true} onCheckedChange={checked => updateConfig("notifyAdmins", checked)} />
              </div>
            </>
          )}

          {/* WEBHOOK - Group only */}
          {node.nodeType === "webhook" && isGroup && (
            <>
              <div className="space-y-2">
                <Label>URL</Label>
                <Input type="url" placeholder="https://..." value={(currentConfig.url as string) || ""} onChange={e => updateConfig("url", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Método</Label>
                <Select value={(currentConfig.method as string) || "POST"} onValueChange={v => updateConfig("method", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GET">GET</SelectItem>
                    <SelectItem value="POST">POST</SelectItem>
                    <SelectItem value="PUT">PUT</SelectItem>
                    <SelectItem value="DELETE">DELETE</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Body (JSON)</Label>
                <Textarea placeholder='{"key": "value"}' value={(currentConfig.body as string) || ""} onChange={e => updateConfig("body", e.target.value)} rows={3} className="font-mono text-xs" />
              </div>
            </>
          )}

          {/* GROUP MANAGEMENT NODES */}
          {["group_create", "group_rename", "group_photo", "group_description", "group_add_participant", "group_remove_participant", "group_promote_admin", "group_remove_admin", "group_settings"].includes(node.nodeType) && !isGroup && (
            <div className="p-4 bg-yellow-500/10 text-yellow-600 rounded-xl border border-yellow-500/20 text-sm">
              Este bloco de gestão de grupo está disponível apenas quando a automação está habilitada para grupos. Ative o modo grupo no gatilho principal.
            </div>
          )}
          {type === "group_create" && (
            <div className="space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Nome do Grupo</Label>
                  <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.groupName as string) || ""; updateConfig("groupName", current + val); }} />
                </div>
                <Input
                  placeholder="Nome do novo grupo..."
                  value={(currentConfig.groupName as string) || ""}
                  onChange={e => updateConfig("groupName", e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>Participantes (números com DDI)</Label>
                {((currentConfig.phones as string[]) || [""]).map((phone, idx) => (
                  <div key={idx} className="flex gap-2">
                    <Input
                      placeholder="5511999999999"
                      value={phone}
                      onChange={e => {
                        const phones = [...((currentConfig.phones as string[]) || [""])];
                        phones[idx] = e.target.value;
                        updateConfig("phones", phones);
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0"
                      onClick={() => {
                        const phones = [...((currentConfig.phones as string[]) || [""])];
                        phones.splice(idx, 1);
                        updateConfig("phones", phones.length ? phones : [""]);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const phones = [...((currentConfig.phones as string[]) || [""])];
                    phones.push("");
                    updateConfig("phones", phones);
                  }}
                >
                  <Plus className="h-4 w-4 mr-1" /> Adicionar número
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">Um novo grupo será criado com os participantes listados</p>
            </div>
          )}

          {type === "group_rename" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Novo Nome do Grupo</Label>
                <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.newName as string) || ""; updateConfig("newName", current + val); }} />
              </div>
              <Input
                placeholder="Nome do grupo..."
                value={(currentConfig.newName as string) || ""}
                onChange={e => updateConfig("newName", e.target.value)}
              />
              <p className="text-xs text-muted-foreground">O grupo será renomeado quando este nó for executado</p>
            </div>
          )}

          {type === "group_photo" && (
            <div className="space-y-2">
              <Label>Foto do Grupo</Label>
              {renderMediaUploader ? renderMediaUploader({
                mediaType: "image",
                currentUrl: (currentConfig.url as string) || "",
                onUpload: (url) => updateConfig("url", url),
                onUrlChange: (url) => updateConfig("url", url),
                placeholder: "https://exemplo.com/foto.jpg",
              }) : (
                <Input
                  placeholder="URL da foto..."
                  value={(currentConfig.url as string) || ""}
                  onChange={e => updateConfig("url", e.target.value)}
                />
              )}
              <p className="text-xs text-muted-foreground">A foto do grupo será atualizada</p>
            </div>
          )}

          {type === "group_description" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Nova Descrição</Label>
                <VariablePicker isGroup={isGroup} onSelect={(val) => { const current = (currentConfig.description as string) || ""; updateConfig("description", current + val); }} />
              </div>
              <Textarea
                placeholder="Descrição do grupo..."
                value={(currentConfig.description as string) || ""}
                onChange={e => updateConfig("description", e.target.value)}
                rows={4}
              />
            </div>
          )}

          {type === "group_add_participant" && (() => {
            const phones = (currentConfig.phones as string[]) || [""];
            return (
              <>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Números para Adicionar</Label>
                    <Button variant="ghost" size="sm" className="h-6" onClick={() => updateConfig("phones", [...phones, ""])}>
                      <Plus className="h-3 w-3 mr-1" /> Número
                    </Button>
                  </div>
                  {phones.map((phone, i) => (
                    <div key={i} className="flex gap-1">
                      <Input
                        placeholder="5511999999999"
                        value={phone}
                        onChange={e => {
                          const updated = [...phones];
                          updated[i] = e.target.value;
                          updateConfig("phones", updated);
                        }}
                        className="flex-1"
                      />
                      {phones.length > 1 && (
                        <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={() => updateConfig("phones", phones.filter((_, idx) => idx !== i))}>
                          <Trash2 className="h-3 w-3 text-destructive" />
                        </Button>
                      )}
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">Formato: código do país + DDD + número (sem espaços)</p>
                </div>
              </>
            );
          })()}

          {type === "group_remove_participant" && (
            <div className="space-y-2">
              <Label>Número do Participante</Label>
              <Input
                placeholder="5511999999999"
                value={(currentConfig.phone as string) || ""}
                onChange={e => updateConfig("phone", e.target.value)}
              />
              <p className="text-xs text-muted-foreground">O participante será removido do grupo</p>
            </div>
          )}

          {type === "group_promote_admin" && (
            <div className="space-y-2">
              <Label>Número do Participante</Label>
              <Input
                placeholder="5511999999999"
                value={(currentConfig.phone as string) || ""}
                onChange={e => updateConfig("phone", e.target.value)}
              />
              <p className="text-xs text-muted-foreground">O participante será promovido a administrador</p>
            </div>
          )}

          {type === "group_remove_admin" && (
            <div className="space-y-2">
              <Label>Número do Participante</Label>
              <Input
                placeholder="5511999999999"
                value={(currentConfig.phone as string) || ""}
                onChange={e => updateConfig("phone", e.target.value)}
              />
              <p className="text-xs text-muted-foreground">O participante será rebaixado de administrador</p>
            </div>
          )}

          {type === "group_settings" && (
            <>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Apenas admins enviam mensagens</Label>
                  <p className="text-xs text-muted-foreground">Restringe o envio de mensagens a administradores</p>
                </div>
                <Switch
                  checked={(currentConfig.adminOnlyMessage as boolean) || false}
                  onCheckedChange={checked => updateConfig("adminOnlyMessage", checked)}
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Apenas admins editam info</Label>
                  <p className="text-xs text-muted-foreground">Restringe a edição de nome, foto e descrição</p>
                </div>
                <Switch
                  checked={(currentConfig.adminOnlyEditInfo as boolean) || false}
                  onCheckedChange={checked => updateConfig("adminOnlyEditInfo", checked)}
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Modo de aprovação</Label>
                  <p className="text-xs text-muted-foreground">Novos membros precisam de aprovação</p>
                </div>
                <Switch
                  checked={(currentConfig.approvalMode as boolean) || false}
                  onCheckedChange={checked => updateConfig("approvalMode", checked)}
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Grupo trancado</Label>
                  <p className="text-xs text-muted-foreground">Impede novas entradas via link</p>
                </div>
                <Switch
                  checked={(currentConfig.locked as boolean) || false}
                  onCheckedChange={checked => updateConfig("locked", checked)}
                />
              </div>
            </>
          )}

          {/* STATUS IMAGE */}
          {node.nodeType === "status_image" && (
            <>
              <div className="space-y-2">
                <Label>Mídia do Status</Label>
                {renderMediaField("image", "https://exemplo.com/imagem.jpg")}
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Legenda (opcional)</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  placeholder="Texto do status..."
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  rows={2}
                />
              </div>
            </>
          )}

          {/* STATUS VIDEO */}
          {node.nodeType === "status_video" && (
            <>
              <div className="space-y-2">
                <Label>Mídia do Status</Label>
                {renderMediaField("video", "https://exemplo.com/video.mp4")}
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Legenda (opcional)</Label>
                  <VariablePicker
                    isGroup={isGroup}
                    onSelect={(val) => {
                      const current = (currentConfig.caption as string) || "";
                      updateConfig("caption", current + val);
                    }}
                  />
                </div>
                <Textarea
                  placeholder="Texto do status..."
                  value={(currentConfig.caption as string) || ""}
                  onChange={e => updateConfig("caption", e.target.value)}
                  rows={2}
                />
              </div>
            </>
          )}

          {/* STATUS */}
          {node.nodeType === "status" && (
            <>
              {/* Select Status Type */}
              <div className="space-y-2">
                <Label>Tipo de Status</Label>
                <Select 
                  value={(currentConfig.statusType as string) || "text"} 
                  onValueChange={v => {
                    updateConfig("statusType", v);
                    if (v === "text") {
                      updateConfig("url", "");
                    }
                  }}
                >
                  <SelectTrigger className="rounded-xl border-border/40">
                    <SelectValue placeholder="Selecione o tipo..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">Texto</SelectItem>
                    <SelectItem value="image">Imagem</SelectItem>
                    <SelectItem value="video">Vídeo</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Select Connection/Instance */}
              <div className="space-y-2">
                <Label>Conexão / Instância</Label>
                <Select value={(currentConfig.instanceId as string) || ""} onValueChange={v => updateConfig("instanceId", v)}>
                  <SelectTrigger className="rounded-xl border-border/40">
                    <SelectValue placeholder="Selecione a instância..." />
                  </SelectTrigger>
                  <SelectContent>
                    {activeInstances.map(i => (
                      <SelectItem key={i.id} value={i.id}>
                        {i.name} ({i.phone || "Sem número"})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Status Content Fields */}
              {((currentConfig.statusType as string) || "text") === "text" ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Texto do Status</Label>
                    <VariablePicker
                      isGroup={isGroup}
                      onSelect={(val) => {
                        const current = (currentConfig.content as string) || "";
                        updateConfig("content", current + val);
                      }}
                    />
                  </div>
                  <Textarea
                    placeholder="Escreva a mensagem do status..."
                    value={(currentConfig.content as string) || ""}
                    onChange={e => updateConfig("content", e.target.value)}
                    rows={4}
                  />
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label>Mídia do Status</Label>
                    {renderMediaField((currentConfig.statusType as "image" | "video") || "image", "https://exemplo.com/media")}
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>Legenda (opcional)</Label>
                      <VariablePicker
                        isGroup={isGroup}
                        onSelect={(val) => {
                          const current = (currentConfig.caption as string) || "";
                          updateConfig("caption", current + val);
                        }}
                      />
                    </div>
                    <Textarea
                      placeholder="Texto da legenda..."
                      value={(currentConfig.caption as string) || ""}
                      onChange={e => updateConfig("caption", e.target.value)}
                      rows={2}
                    />
                  </div>
                </>
              )}

              {/* Scheduling Options */}
              <div className="space-y-2 pt-3 border-t">
                <Label>Envio / Agendamento</Label>
                <Select 
                  value={(currentConfig.scheduleType as string) || "now"} 
                  onValueChange={v => updateConfig("scheduleType", v)}
                >
                  <SelectTrigger className="rounded-xl border-border/40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="now">Disparar agora</SelectItem>
                    <SelectItem value="schedule">Agendar envio</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {((currentConfig.scheduleType as string) || "now") === "schedule" && (
                <div className="space-y-3 p-3 rounded-xl bg-slate-50 border border-slate-100 animate-in fade-in slide-in-from-top-1 duration-150">
                  <div className="space-y-1.5">
                    <Label className="text-[10px] uppercase font-bold text-slate-400">Tipo de agendamento</Label>
                    <Select 
                      value={((currentConfig.scheduling as any)?.type as string) || "single"} 
                      onValueChange={v => {
                        const sched = (currentConfig.scheduling as any) || {};
                        updateConfig("scheduling", { ...sched, type: v });
                      }}
                    >
                      <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="single">Único</SelectItem>
                        <SelectItem value="recurrent">Recorrente</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {((currentConfig.scheduling as any)?.type as string) === "recurrent" && (
                    <div className="space-y-1.5">
                      <Label className="text-[10px] uppercase font-bold text-slate-400">Recorrência</Label>
                      <Select 
                        value={((currentConfig.scheduling as any)?.recount as string) || "daily"} 
                        onValueChange={v => {
                          const sched = (currentConfig.scheduling as any) || {};
                          updateConfig("scheduling", { ...sched, recount: v });
                        }}
                      >
                        <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="daily">Diário</SelectItem>
                          <SelectItem value="weekly">Semanal</SelectItem>
                          <SelectItem value="monthly">Dia do mês</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Label className="text-[10px] uppercase font-bold text-slate-400">Horários</Label>
                    <div className="space-y-1">
                      {(((currentConfig.scheduling as any)?.times as string[]) || ["12:00"]).map((time, idx) => (
                        <div key={idx} className="flex items-center gap-1">
                          <Input 
                            type="time" 
                            value={time} 
                            onChange={e => {
                              const sched = (currentConfig.scheduling as any) || {};
                              const times = [...(sched.times || ["12:00"])];
                              times[idx] = e.target.value;
                              updateConfig("scheduling", { ...sched, times });
                            }}
                            className="h-8 rounded-lg text-xs"
                          />
                          {idx > 0 && (
                            <Button 
                              type="button" 
                              variant="ghost" 
                              size="icon" 
                              onClick={() => {
                                const sched = (currentConfig.scheduling as any) || {};
                                const times = (sched.times || ["12:00"]).filter((_: any, i: any) => i !== idx);
                                updateConfig("scheduling", { ...sched, times });
                              }}
                              className="h-8 w-8 text-destructive hover:bg-destructive/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      ))}
                      <Button 
                        type="button" 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => {
                          const sched = (currentConfig.scheduling as any) || {};
                          const times = [...(sched.times || ["12:00"]), "12:00"];
                          updateConfig("scheduling", { ...sched, times });
                        }}
                        className="text-[10px] h-6 px-2 hover:bg-slate-100 text-[#8A3CFF] font-semibold"
                      >
                        + Adicionar horário
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}



          {/* WEBHOOK FORWARD */}
          {node.nodeType === "webhook_forward" && (
            <>
              <div className="space-y-2">
                <Label>URL do Webhook *</Label>
                <Input
                  type="url"
                  placeholder="https://n8n.exemplo.com/webhook/..."
                  value={(currentConfig.url as string) || ""}
                  onChange={e => updateConfig("url", e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  O sistema enviará automaticamente todos os dados do lead e da campanha para esta URL
                </p>
              </div>
              <div className="space-y-2">
                <Label>Método</Label>
                <Select value={(currentConfig.method as string) || "POST"} onValueChange={v => updateConfig("method", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="POST">POST</SelectItem>
                    <SelectItem value="PUT">PUT</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Custom Headers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Headers customizados</Label>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2"
                    onClick={() => {
                      const headers = ((currentConfig.headers as Array<{key: string; value: string}>) || []);
                      updateConfig("headers", [...headers, { key: "", value: "" }]);
                    }}
                  >
                    <Plus className="h-3 w-3 mr-1" /> Header
                  </Button>
                </div>
                {((currentConfig.headers as Array<{key: string; value: string}>) || []).map((header, idx) => (
                  <div key={idx} className="flex gap-1">
                    <Input
                      placeholder="Chave"
                      value={header.key}
                      onChange={e => {
                        const headers = [...((currentConfig.headers as Array<{key: string; value: string}>) || [])];
                        headers[idx] = { ...headers[idx], key: e.target.value };
                        updateConfig("headers", headers);
                      }}
                      className="flex-1 h-8 text-xs"
                    />
                    <Input
                      placeholder="Valor"
                      value={header.value}
                      onChange={e => {
                        const headers = [...((currentConfig.headers as Array<{key: string; value: string}>) || [])];
                        headers[idx] = { ...headers[idx], value: e.target.value };
                        updateConfig("headers", headers);
                      }}
                      className="flex-1 h-8 text-xs"
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={() => {
                        const headers = ((currentConfig.headers as Array<{key: string; value: string}>) || []).filter((_, i) => i !== idx);
                        updateConfig("headers", headers);
                      }}
                    >
                      <Trash2 className="h-3 w-3 text-destructive" />
                    </Button>
                  </div>
                ))}
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Incluir dados da instância</Label>
                  <p className="text-xs text-muted-foreground">Envia ID, nome e telefone da instância</p>
                </div>
                <Switch
                  checked={(currentConfig.includeInstance as boolean) ?? true}
                  onCheckedChange={checked => updateConfig("includeInstance", checked)}
                />
              </div>

              {isGroup && (
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label>Incluir dados dos grupos</Label>
                    <p className="text-xs text-muted-foreground">Envia lista de grupos vinculados</p>
                  </div>
                  <Switch
                    checked={(currentConfig.includeGroups as boolean) ?? true}
                    onCheckedChange={checked => updateConfig("includeGroups", checked)}
                  />
                </div>
              )}

              <div className="space-y-2">
                <Label>Payload adicional (JSON, opcional)</Label>
                <Textarea
                  placeholder={'{"chave": "valor"}'}
                  value={(currentConfig.customPayload as string) || ""}
                  onChange={e => updateConfig("customPayload", e.target.value)}
                  rows={3}
                  className="font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground">
                  Será mesclado com o payload automático (lead, campanha, instância, etc.)
                </p>
              </div>

              <div className="rounded-md bg-muted p-3 space-y-1">
                <p className="text-xs font-medium">📦 Payload automático inclui:</p>
                <ul className="text-xs text-muted-foreground space-y-0.5 list-disc list-inside">
                  <li>Dados do lead (telefone, nome, JID, campos personalizados)</li>
                  <li>Dados da campanha (ID, nome)</li>
                  <li>Dados da sequência (ID, nome)</li>
                  {isGroup ? <li>Dados dos grupos vinculados</li> : <li>Dados do contato</li>}
                  <li>Timestamp do envio</li>
                </ul>
              </div>
            </>
          )}

      </>
    );
  };

  const openActionDialog = (index: number) => {
    setEditingOptionIndex(index);
    setActionDialogOpen(true);
  };

  const renderMediaField = (
    mediaType: string,
    placeholder: string,
    currConf: any = currentConfig,
    updConf: (key: string, value: unknown) => void = updateConfig,
    updMultConf: (updates: Record<string, unknown>) => void = updateMultipleConfigs
  ) => {
    if (renderMediaUploader) {
      return renderMediaUploader({
        mediaType,
        currentUrl: (currConf.url as string) || "",
        onUpload: (url, filename) => {
          const updates: Record<string, unknown> = { url };
          if (filename) updates.filename = filename;
          updMultConf(updates);
        },
        onUrlChange: (url) => updConf("url", url),
        placeholder,
      });
    }
    return (
      <MediaUploader
        mediaType={mediaType as any}
        currentUrl={(currConf.url as string) || ""}
        onUpload={(url, filename) => {
          const updates: Record<string, unknown> = { url };
          if (filename) updates.filename = filename;
          updMultConf(updates);
        }}
        onUrlChange={(url) => updConf("url", url)}
        placeholder={placeholder}
      />
    );
  };

  return (
    <div className="flex flex-col">
      <div className="px-6 pt-6 pb-3 shrink-0 border-b border-border">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4" />
          <h2 className="text-sm font-semibold">{nodeInfo.title}</h2>
        </div>
      </div>
      <div className="px-6 py-6">
        <div className="space-y-4">
            {/* CONTENT / ACTION sub-type selector */}
            {/* CONTENT / ACTION sub-type selector */}
            {resolvedNodeType === "content" && (() => {
              const block = getNodeBlockDefinition(node.nodeType)!;
              const messages = (node.config.messages as any[]) || [];
              const hasUserInput = messages.some(m => m.type === "user_input");
              
              const handleAddAction = (subType: string) => {
                const messageId = Math.random().toString(36).substring(2, 9);
                const newAction = {
                  id: messageId,
                  type: subType,
                  ...getDefaultConfigForSubType("content", subType)
                };
                onUpdate({ ...node.config, messages: [...messages, newAction] });
                setEditingMessageId(messageId);
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
              };

              const handleDeleteAction = (e: React.MouseEvent, id: string) => {
                e.stopPropagation();
                onUpdate({ ...node.config, messages: messages.filter(m => m.id !== id) });
              };

              const handleDuplicateAction = (e: React.MouseEvent, msg: any) => {
                e.stopPropagation();
                const newId = Math.random().toString(36).substring(2, 9);
                onUpdate({ ...node.config, messages: [...messages, { ...msg, id: newId }] });
              };

              const moveAction = (e: React.MouseEvent, index: number, direction: 'up' | 'down') => {
                e.stopPropagation();
                const newMessages = [...messages];
                if (direction === 'up' && index > 0) {
                  const temp = newMessages[index - 1];
                  newMessages[index - 1] = newMessages[index];
                  newMessages[index] = temp;
                } else if (direction === 'down' && index < messages.length - 1) {
                  const temp = newMessages[index + 1];
                  newMessages[index + 1] = newMessages[index];
                  newMessages[index] = temp;
                }
                onUpdate({ ...node.config, messages: newMessages });
              };

              const primaryTypes = ["message", "user_input", "delay", "audio", "document", "dynamic_url"];

              return (
                <>
                  <div className="space-y-2 mb-4">
                    <Label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                      Conexão
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <HelpCircle className="h-3 w-3" />
                          </TooltipTrigger>
                          <TooltipContent>
                            <p className="w-48 text-xs">Deixe em branco para usar a conexão dos blocos anteriores ou da campanha padrão.</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <Select
                      value={(currentConfig.instanceId as string) || "default"}
                      onValueChange={(val) => updateConfig("instanceId", val === "default" ? "" : val)}
                    >
                      <SelectTrigger className="w-full bg-white">
                        <SelectValue placeholder="Selecionar" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Selecionar (Padrão)</SelectItem>
                        {activeInstances.map(inst => (
                          <SelectItem key={inst.id} value={inst.id}>
                            <div className="flex items-center gap-2">
                              <MessageSquare className="h-3.5 w-3.5 text-success" />
                              {inst.name}
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2 mb-4">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                        Destino da Mensagem (Opcional)
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <HelpCircle className="h-3 w-3 cursor-pointer" />
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="w-64 text-xs">
                                Deixe em branco para usar o destino padrão do fluxo (grupos vinculados à pasta/campanha). 
                                Se preencher com um ID de grupo ou variável (ex: {"{{group_id}}"} ou {"{{chat_id}}"}), a mensagem deste bloco será enviada exclusivamente para esse grupo.
                              </p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </Label>
                      <VariablePicker
                        isGroup={isGroup}
                        onSelect={(val) => {
                          const current = (currentConfig.customDestination as string) || "";
                          updateConfig("customDestination", current + val);
                        }}
                      />
                    </div>
                    <Input
                      value={(currentConfig.customDestination as string) || ""}
                      onChange={(e) => updateConfig("customDestination", e.target.value)}
                      placeholder="Padrão do fluxo ou {{group_id}}"
                      className="h-9 bg-white rounded-xl border-border/40 text-xs font-mono"
                    />
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      Se não configurado com variável ou ID, o envio utilizará os grupos padrão do fluxo.
                    </p>
                  </div>

                  <div className="space-y-3 mb-6 bg-slate-50/50 border border-slate-200 rounded-xl p-3">
                     {messages.length === 0 ? (
                       <div className="text-xs text-center text-muted-foreground py-4">
                         Nenhuma mensagem adicionada.
                       </div>
                     ) : (
                       <Accordion type="single" collapsible value={editingMessageId || ""} onValueChange={(val) => setEditingMessageId(val || null)} className="space-y-2 flex flex-col">
                         {messages.map((msg, idx) => {
                           const subInfo = block.subTypes?.find(s => s.subType === msg.type);
                           const MsgIcon = subInfo?.icon || MessageSquare;
                           return (
                             <AccordionItem key={msg.id} value={msg.id} className="relative flex flex-col border-none">
                               <AccordionTrigger
                                 className="group flex flex-col p-3 border border-slate-200 rounded-lg hover:border-[#8A3CFF]/50 bg-white hover:bg-slate-50 transition-colors shadow-sm [&[data-state=open]]:border-[#8A3CFF] hover:no-underline"
                               >
                                 <div className="flex items-center justify-between w-full">
                                   <div className="flex items-center gap-3">
                                     <div className={cn("p-1.5 rounded-md text-white shrink-0", subInfo?.color || "bg-slate-500")}>
                                       <MsgIcon className="h-4 w-4" />
                                     </div>
                                     <div className="flex flex-col min-w-0 text-left">
                                       <span className="text-[11px] font-bold text-slate-800">
                                          {msg.type === "delay"
                                            ? `${subInfo?.label || "Atraso de tempo"} — ${msg.delayMs ? formatDelayLabel(msg.delayMs) : "Configurar..."}`
                                            : (subInfo?.label || "Desconhecido")}
                                        </span>
                                        <span className="text-[9px] text-slate-500 truncate max-w-[130px] font-normal">
                                          {msg.type === "delay"
                                            ? `Espera de ${msg.delayMs ? formatDelayLabel(msg.delayMs) : "tempo"}`
                                            : (msg.content || msg.question || msg.url || "Configurar...")}
                                        </span>
                                     </div>
                                   </div>
                                   <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400 hover:text-slate-800" onClick={(e) => { e.stopPropagation(); moveAction(e, idx, 'up'); }} disabled={idx === 0}>
                                       <ArrowUp className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400 hover:text-slate-800" onClick={(e) => { e.stopPropagation(); moveAction(e, idx, 'down'); }} disabled={idx === messages.length - 1}>
                                       <ArrowDown className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400" onClick={(e) => { e.stopPropagation(); handleDuplicateAction(e, msg); }}>
                                       <Copy className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 hover:bg-red-50 hover:text-red-600" onClick={(e) => { e.stopPropagation(); handleDeleteAction(e, msg.id); }}>
                                       <Trash2 className="h-3 w-3" />
                                     </Button>
                                   </div>
                                 </div>
                               </AccordionTrigger>
                               <AccordionContent className="pt-4 pb-2 px-1">
                                 {editingMessageId === msg.id && renderMessageSpecificFields(
                                   msg.type,
                                   msg,
                                   (key, val) => {
                                     const newMsgs = messages.map(m => m.id === msg.id ? { ...m, [key]: val } : m);
                                     onUpdate({ ...node.config, messages: newMsgs });
                                   },
                                   (updates) => {
                                     const newMsgs = messages.map(m => m.id === msg.id ? { ...m, ...updates } : m);
                                     onUpdate({ ...node.config, messages: newMsgs });
                                   }
                                 )}
                               </AccordionContent>
                             </AccordionItem>
                           );
                         })}
                         {hasUserInput && (
                           <div className="flex flex-col items-center justify-center mt-1 p-2.5 border border-dashed border-[#8A3CFF]/40 bg-[#8A3CFF]/5 rounded-lg">
                             <div className="text-[10px] font-semibold text-[#8A3CFF] mb-1.5 flex items-center gap-1.5">
                               <MessageSquare className="h-3 w-3" /> Resposta do usuário
                             </div>
                             <Button variant="outline" size="sm" className="h-6 text-[9px] bg-white text-[#8A3CFF] border-[#8A3CFF]/20 hover:bg-[#8A3CFF]/10 rounded-md">
                               <Plus className="h-3 w-3 mr-1"/> Adicionar botão
                             </Button>
                           </div>
                         )}
                       </Accordion>
                     )}
                  </div>

                  <div className="space-y-3 pb-2">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full flex items-center gap-2 border-dashed border-slate-300 hover:border-[#8A3CFF]/50 hover:bg-[#8A3CFF]/5 text-slate-600 hover:text-[#8A3CFF] transition-all">
                          <Plus className="h-4 w-4" />
                          Adicionar ação
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[320px] p-0" align="center">
                        <Command>
                          <CommandInput placeholder="Buscar ação..." className="h-9 text-xs" />
                          <CommandList className="max-h-[300px]">
                            <CommandEmpty className="py-6 text-center text-xs text-slate-500">
                              Nenhuma ação encontrada.
                            </CommandEmpty>
                            
                            <CommandGroup heading="Principais" className="text-xs text-slate-500">
                              {block.subTypes!
                                .filter(sub => primaryTypes.includes(sub.subType))
                                .map((sub) => {
                                  const SubIcon = sub.icon;
                                  return (
                                    <CommandItem
                                      key={sub.subType}
                                      value={sub.label}
                                      onSelect={() => handleAddAction(sub.subType)}
                                      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); handleAddAction(sub.subType); }}
                                      className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-slate-50"
                                    >
                                      <div className={cn("p-1.5 rounded-md shrink-0 text-white shadow-sm", sub.color)}>
                                        <SubIcon className="h-3.5 w-3.5" />
                                      </div>
                                      <span className="text-sm font-semibold text-slate-700">{sub.label}</span>
                                    </CommandItem>
                                  );
                              })}
                            </CommandGroup>

                            <CommandGroup heading="Avançados" className="text-xs text-slate-500 mt-1 border-t border-slate-100">
                              {block.subTypes!
                                .filter(sub => !primaryTypes.includes(sub.subType))
                                .map((sub) => {
                                  const SubIcon = sub.icon;
                                  return (
                                    <CommandItem
                                      key={sub.subType}
                                      value={sub.label}
                                      onSelect={() => handleAddAction(sub.subType)}
                                      className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-slate-50"
                                    >
                                      <div className={cn("p-1.5 rounded-md shrink-0 text-white shadow-sm", sub.color)}>
                                        <SubIcon className="h-3.5 w-3.5" />
                                      </div>
                                      <span className="text-sm font-semibold text-slate-700">{sub.label}</span>
                                    </CommandItem>
                                  );
                              })}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>
                  <Separator className="mt-4" />
                </>
              );
            })()}

            {resolvedNodeType === "group_management" && (() => {
              const actions = (node.config.actions as any[]) || [];
              const groupActionsDef = [
                { type: "group_rename", label: "Renomear Grupo", icon: Pencil, category: "Edição" },
                { type: "group_photo", label: "Alterar Foto", icon: Image, category: "Edição" },
                { type: "group_description", label: "Alterar Descrição", icon: FileText, category: "Edição" },
                { type: "group_add_participant", label: "Adicionar Membro", icon: UserPlus, category: "Moderação" },
                { type: "group_remove_participant", label: "Remover Membro", icon: UserMinus, category: "Moderação" },
                { type: "group_promote_admin", label: "Promover Admin", icon: ShieldAlert, category: "Moderação" },
                { type: "group_remove_admin", label: "Remover Admin", icon: ShieldCheck, category: "Moderação" },
                { type: "group_settings", label: "Configurações", icon: Settings, category: "Moderação" },
                { type: "delay", label: "Delay", icon: Clock, category: "Moderação" },
              ];

              const handleAddAction = (actionType: string) => {
                const actionId = Math.random().toString(36).substring(2, 9);
                const newAction = {
                  id: actionId,
                  type: actionType,
                  ...getDefaultConfigForSubType("group", actionType)
                };
                onUpdate({ ...node.config, actions: [...actions, newAction] });
                setEditingMessageId(actionId);
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
              };

              const handleDeleteAction = (e: React.MouseEvent, id: string) => {
                e.stopPropagation();
                onUpdate({ ...node.config, actions: actions.filter(m => m.id !== id) });
              };

              const handleDuplicateAction = (e: React.MouseEvent, msg: any) => {
                e.stopPropagation();
                const newId = Math.random().toString(36).substring(2, 9);
                onUpdate({ ...node.config, actions: [...actions, { ...msg, id: newId }] });
              };

              const moveAction = (e: React.MouseEvent, index: number, direction: 'up' | 'down') => {
                e.stopPropagation();
                const newActions = [...actions];
                if (direction === 'up' && index > 0) {
                  const temp = newActions[index - 1];
                  newActions[index - 1] = newActions[index];
                  newActions[index] = temp;
                } else if (direction === 'down' && index < actions.length - 1) {
                  const temp = newActions[index + 1];
                  newActions[index + 1] = newActions[index];
                  newActions[index] = temp;
                }
                onUpdate({ ...node.config, actions: newActions });
              };

              return (
                <>

                  <div className="space-y-3 pb-2">
                    <Label className="text-xs font-medium text-slate-800">Ações configuradas</Label>
                     {actions.length === 0 ? (
                       <div className="text-center py-6 border border-dashed border-slate-200 rounded-lg bg-slate-50">
                         <p className="text-xs text-slate-500 mb-2">Nenhuma ação configurada.</p>
                       </div>
                     ) : (
                       <Accordion type="single" collapsible value={editingMessageId || ""} onValueChange={(val) => setEditingMessageId(val)}>
                         {actions.map((msg, idx) => {
                           const def = groupActionsDef.find(d => d.type === msg.type);
                           const legacyCreate = msg.type === "group_create" ? NODE_TITLES.group_create : undefined;
                           const MsgIcon = def?.icon || legacyCreate?.icon || Tag;
                           return (
                             <AccordionItem key={msg.id} value={msg.id} className="border border-slate-200 rounded-lg bg-white shadow-sm mb-2 px-1">
                               <AccordionTrigger className="hover:no-underline py-2.5 px-2 [&[data-state=open]]:border-b [&[data-state=open]]:border-slate-100">
                                 <div className="flex items-center justify-between w-full pr-2">
                                   <div className="flex items-center gap-2">
                                     <div className="h-6 w-6 rounded flex items-center justify-center bg-indigo-50 text-indigo-600">
                                       <MsgIcon className="h-3.5 w-3.5" />
                                     </div>
                                     <div className="text-left">
                                       <p className="text-xs font-semibold text-slate-700">{def?.label || legacyCreate?.title || msg.type}</p>
                                     </div>
                                   </div>
                                   <div className="flex items-center gap-0">
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400 hover:text-slate-800" onClick={(e) => { e.stopPropagation(); moveAction(e, idx, 'up'); }} disabled={idx === 0}>
                                       <ArrowUp className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400 hover:text-slate-800" onClick={(e) => { e.stopPropagation(); moveAction(e, idx, 'down'); }} disabled={idx === actions.length - 1}>
                                       <ArrowDown className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-slate-400" onClick={(e) => { e.stopPropagation(); handleDuplicateAction(e, msg); }}>
                                       <Copy className="h-3 w-3" />
                                     </Button>
                                     <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 hover:bg-red-50 hover:text-red-600" onClick={(e) => { e.stopPropagation(); handleDeleteAction(e, msg.id); }}>
                                       <Trash2 className="h-3 w-3" />
                                     </Button>
                                   </div>
                                 </div>
                               </AccordionTrigger>
                               <AccordionContent className="pt-4 pb-2 px-1">
                                 {editingMessageId === msg.id && renderMessageSpecificFields(
                                   msg.type,
                                   msg,
                                   (key, val) => {
                                     const newMsgs = actions.map(m => m.id === msg.id ? { ...m, [key]: val } : m);
                                     onUpdate({ ...node.config, actions: newMsgs });
                                   },
                                   (updates) => {
                                     const newMsgs = actions.map(m => m.id === msg.id ? { ...m, ...updates } : m);
                                     onUpdate({ ...node.config, actions: newMsgs });
                                   }
                                 )}
                               </AccordionContent>
                             </AccordionItem>
                           );
                         })}
                       </Accordion>
                     )}
                  </div>

                  <div className="space-y-3 pb-2">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full flex items-center gap-2 border-dashed border-slate-300 hover:border-[#8A3CFF]/50 hover:bg-[#8A3CFF]/5 text-slate-600 hover:text-[#8A3CFF] transition-all">
                          <Plus className="h-4 w-4" />
                          Adicionar ação de grupo
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[320px] p-0" align="center">
                        <Command>
                          <CommandInput placeholder="Buscar ação..." className="h-9 text-xs" />
                          <CommandList className="max-h-[300px]">
                            <CommandEmpty className="py-6 text-center text-xs text-slate-500">
                              Nenhuma ação encontrada.
                            </CommandEmpty>
                            
                            {["Edição", "Moderação"].map(category => (
                              <CommandGroup key={category} heading={category} className="text-xs text-slate-500 mt-1 border-t border-slate-100">
                                {groupActionsDef
                                  .filter(sub => sub.category === category)
                                  .map((sub) => {
                                    const SubIcon = sub.icon;
                                    return (
                                      <CommandItem
                                        key={sub.type}
                                        value={sub.label}
                                        onSelect={() => handleAddAction(sub.type)}
                                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); handleAddAction(sub.type); }}
                                        className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-slate-50"
                                      >
                                        <div className="p-1.5 rounded-md shrink-0 text-indigo-600 bg-indigo-50 shadow-sm">
                                          <SubIcon className="h-3.5 w-3.5" />
                                        </div>
                                        <span className="text-sm font-semibold text-slate-700">{sub.label}</span>
                                      </CommandItem>
                                    );
                                })}
                              </CommandGroup>
                            ))}
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>
                  <Separator className="mt-4" />
                </>
              );
            })()}


          {renderMessageSpecificFields(resolvedNodeType, currentConfig, updateConfig, updateMultipleConfigs)}

          {/* Schedule & Manual Send Section */}
          {!editingMessageId && (
            <NodeScheduleSection
              config={node.config}
              onUpdateConfig={updateConfig}
              onManualSend={onManualSend}
              isSendingManual={isSendingManual}
              nodeType={resolvedNodeType}
            />
          )}
          </div>
        </div>
    </div>
  );
}
