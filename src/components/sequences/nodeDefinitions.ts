import type { LucideIcon } from "lucide-react";
import {
  MessageSquare, Clock, GitBranch, Shuffle, Tag, Award, Send, Link2, Sliders, Sparkles,
  Image, Video, Music, FileText, Smile, BarChart3, MousePointerClick, List, MapPin, Contact, Calendar,
  Plus, Pencil, UserPlus, UserMinus, ShieldAlert, ShieldCheck, Settings, Radio, MessagesSquare, PhoneCall,
  Workflow, Bell, FolderPlus, UsersRound, SendHorizontal, Instagram, Megaphone
} from "lucide-react";
import type { NodeCategory, NodeTypeInfo } from "./shared-types";

import { ACTION_REGISTRY, getActionDefinition } from "./actions/actionRegistry";

export type NodeStatus = "available" | "coming_soon";

export interface NodeSubTypeDefinition {
  subType: string;
  label: string;
  icon: LucideIcon;
  color: string;
}

export interface NodeBlockDefinition {
  blockType: string;
  label: string;
  icon: LucideIcon;
  color: string;
  status?: NodeStatus;
  subTypes?: NodeSubTypeDefinition[];
}

// The main blocks the palette now shows for group-campaign sequences,
// replacing the previous flat node-type entries. "content" and "action"
// carry sub-types selected inside the node's own config panel.
export const NODE_DEFINITIONS: NodeBlockDefinition[] = [
  {
    blockType: "content", label: "Mensagem", icon: MessageSquare, color: "bg-blue-500",
    subTypes: [
      { subType: "message", label: "Mensagem de texto", icon: MessageSquare, color: "bg-blue-500" },
      { subType: "image", label: "Imagem", icon: Image, color: "bg-emerald-500" },
      { subType: "video", label: "Vídeo", icon: Video, color: "bg-cyan-500" },
      { subType: "audio", label: "Mensagem de áudio", icon: Music, color: "bg-pink-500" },
      { subType: "document", label: "Arquivo anexo", icon: FileText, color: "bg-slate-500" },
      { subType: "user_input", label: "Entrada do usuário", icon: MessageSquare, color: "bg-indigo-500" },
      { subType: "delay", label: "Atraso de tempo", icon: Clock, color: "bg-amber-500" },
      { subType: "dynamic_url", label: "Arquivo URL Dinâmica", icon: Link2, color: "bg-sky-500" },
      { subType: "sticker", label: "Figurinha", icon: Smile, color: "bg-yellow-500" },
      { subType: "poll", label: "Enquete", icon: BarChart3, color: "bg-indigo-500" },
      { subType: "buttons", label: "Botões", icon: MousePointerClick, color: "bg-orange-500" },
      { subType: "list", label: "Lista", icon: List, color: "bg-teal-500" },
      { subType: "location", label: "Localização", icon: MapPin, color: "bg-red-500" },
      { subType: "contact", label: "Contato", icon: Contact, color: "bg-violet-500" },
      { subType: "event", label: "Evento", icon: Calendar, color: "bg-sky-500" },
    ],
  },
  { blockType: "delay", label: "Delay / Espera", icon: Clock, color: "bg-amber-500" },
  { blockType: "condition", label: "Condição", icon: GitBranch, color: "bg-purple-500" },
  { blockType: "randomizer", label: "Randomizador", icon: Shuffle, color: "bg-fuchsia-500" },
  {
    blockType: "action", label: "Ações", icon: Tag, color: "bg-orange-600",
    subTypes: [
      { subType: "create_lead", label: "Criar Lead", icon: UserPlus, color: "bg-orange-600" },
      { subType: "delete_lead", label: "Deletar Lead", icon: UserMinus, color: "bg-rose-600" },
      { subType: "tag_add", label: "Adicionar Tag", icon: Tag, color: "bg-orange-600" },
      { subType: "add_lead_tags", label: "Adicionar Tag", icon: Tag, color: "bg-orange-600" },
      { subType: "tag_remove", label: "Remover Tag", icon: Tag, color: "bg-rose-600" },
      { subType: "remove_lead_tags", label: "Remover Tag", icon: Tag, color: "bg-rose-600" },
      { subType: "create_deal", label: "Criar Negócio", icon: Award, color: "bg-orange-600" },
      { subType: "deal_create", label: "Criar Negócio", icon: Award, color: "bg-orange-600" },
      { subType: "deal_move", label: "Mover Negócio", icon: Award, color: "bg-emerald-600" },
      { subType: "move_deal_stage", label: "Mover Negócio", icon: Award, color: "bg-emerald-600" },
      { subType: "move_deal", label: "Mover Negócio", icon: Award, color: "bg-emerald-600" },
      { subType: "channel_select", label: "Selecionar Canal", icon: Send, color: "bg-indigo-600" },
    ],
  },
  { blockType: "trigger_workflow", label: "Ativar outro fluxo", icon: Workflow, color: "bg-emerald-600" },
  { blockType: "bulk_dispatch", label: "Disparo em massa", icon: Megaphone, color: "bg-violet-600" },
  { blockType: "notification", label: "Notificação", icon: Bell, color: "bg-amber-600" },
  { blockType: "instagram_message", label: "Enviar mensagem", icon: Instagram, color: "bg-pink-600" },
  { blockType: "webhook_response", label: "Responder Webhook", icon: SendHorizontal, color: "bg-emerald-600" },
  { blockType: "create_group", label: "Criar Grupo", icon: FolderPlus, color: "bg-indigo-600" },
  { blockType: "group_management", label: "Gestão de Grupo", icon: MessagesSquare, color: "bg-slate-700" },
  { blockType: "status", label: "Status", icon: Radio, color: "bg-pink-600" },
  { blockType: "phone_call", label: "Ligação", icon: PhoneCall, color: "bg-pink-600" },
  { blockType: "ura", label: "URA", icon: PhoneCall, color: "bg-purple-600" },
  { blockType: "api_call", label: "API", icon: Link2, color: "bg-sky-600", status: "coming_soon" },
  { blockType: "field_op", label: "Mapeamento de Campos", icon: Sliders, color: "bg-teal-600" },
  { blockType: "ai_agent", label: "AI Assistant", icon: Sparkles, color: "bg-violet-600", status: "coming_soon" },
];

export function getNodeBlockDefinition(blockType: string): NodeBlockDefinition | undefined {
  return NODE_DEFINITIONS.find((b) => b.blockType === blockType);
}

export function getNodeSubTypeInfo(blockType: string, subType: string | undefined): NodeSubTypeDefinition | undefined {
  const block = getNodeBlockDefinition(blockType);
  if (!block?.subTypes) return undefined;
  return block.subTypes.find((s) => s.subType === subType);
}

// Maps every legacy literal node_type (message/image/.../tag_add/.../field_op)
// back to the block+subtype it now lives under, driving the lift-on-load side
// of the legacy adapter (see legacyNodeAdapter.ts).
export function isContentSubType(nodeType: string): boolean {
  if (nodeType === "delay") return false;
  const block = getNodeBlockDefinition("content");
  if (!block || !block.subTypes) return false;
  return block.subTypes.some((s) => s.subType === nodeType);
}

export function isActionSubType(nodeType: string): boolean {
  if (ACTION_REGISTRY[nodeType]) return true;
  const block = getNodeBlockDefinition("action");
  if (!block || !block.subTypes) return false;
  return block.subTypes.some((s) => s.subType === nodeType);
}

// Icon/label/color lookup for the canvas card + palette, resolving through a
// sub-type when the node is a lifted "content"/"action" node.
export function getNodeVisual(nodeType: string, contentType?: string, actionType?: string): { label: string; icon: LucideIcon; color: string } | undefined {
  const groupNodes: Record<string, { label: string; icon: LucideIcon; color: string }> = {
    group_create: { label: "Criar Grupo", icon: Plus, color: "bg-indigo-600" },
    group_rename: { label: "Renomear Grupo", icon: Pencil, color: "bg-indigo-600" },
    group_photo: { label: "Alterar Foto", icon: Image, color: "bg-indigo-600" },
    group_description: { label: "Alterar Descrição", icon: FileText, color: "bg-indigo-600" },
    group_add_participant: { label: "Adicionar Membro", icon: UserPlus, color: "bg-indigo-600" },
    group_remove_participant: { label: "Remover Membro", icon: UserMinus, color: "bg-indigo-600" },
    group_promote_admin: { label: "Promover Admin", icon: ShieldAlert, color: "bg-indigo-600" },
    group_remove_admin: { label: "Remover Admin", icon: ShieldCheck, color: "bg-indigo-600" },
    group_settings: { label: "Configurações", icon: Settings, color: "bg-indigo-600" },
  };
  if (groupNodes[nodeType]) return groupNodes[nodeType];

  if (nodeType === "content") {
    const sub = getNodeSubTypeInfo("content", contentType);
    if (sub) return sub;
    const block = getNodeBlockDefinition("content")!;
    return { label: block.label, icon: block.icon, color: block.color };
  }
  if (nodeType === "action" || isActionSubType(nodeType) || isActionSubType(actionType || "")) {
    const effectiveActionType = actionType || (isActionSubType(nodeType) && nodeType !== "action" ? nodeType : undefined);
    const sub = getNodeSubTypeInfo("action", effectiveActionType);
    if (sub) return sub;
    const actionDef = getActionDefinition(effectiveActionType);
    if (actionDef) {
      return { label: actionDef.label, icon: Tag, color: "bg-orange-600" };
    }
    const block = getNodeBlockDefinition("action")!;
    return { label: block.label, icon: block.icon, color: block.color };
  }
  const block = getNodeBlockDefinition(nodeType);
  if (block) return { label: block.label, icon: block.icon, color: block.color };
  return undefined;
}

export function getDefaultConfigForSubType(blockType: string, subType: string): Record<string, unknown> {
  switch (subType) {
    case "message": return { content: "", sendPrivate: false, mentionMember: false, mention_all: false, viewOnce: false };
    case "image": return { url: "", caption: "", sendPrivate: false, mentionMember: false, mention_all: false, viewOnce: false };
    case "video": return { url: "", caption: "", sendPrivate: false, mentionMember: false, mention_all: false, isVideoNote: false, viewOnce: false };
    case "audio": return { url: "", isVoiceMessage: true, sendPrivate: false, viewOnce: false };
    case "document": return { url: "", filename: "", caption: "", sendPrivate: false, viewOnce: false };
    case "sticker": return { url: "", sendPrivate: false, viewOnce: false };
    case "user_input": return { targetField: "", timeoutMs: 3600000, timeoutValue: 60, timeoutUnit: "minutes", question: "", invalidMessage: "", saveMedia: false };
    case "delay": return { delayMs: 300000, value: 5, unit: "minutes" };
    case "dynamic_url": return { url: "", caption: "", sendPrivate: false, viewOnce: false };
    case "poll": return {
      question: "",
      options: [
        { id: `poll_opt_1_${crypto.randomUUID().slice(0, 8)}`, label: "" },
        { id: `poll_opt_2_${crypto.randomUUID().slice(0, 8)}`, label: "" }
      ],
      multiSelect: false
    };
    case "buttons": return { text: "", buttons: [{ id: "1", label: "", type: "REPLY" }] };
    case "list": return { title: "", buttonText: "Selecionar", sections: [{ title: "Opções", rows: [{ id: "1", title: "", description: "" }] }] };
    case "location": return { latitude: "", longitude: "", name: "", address: "" };
    case "contact": return { fullName: "", phone: "", email: "", organization: "" };
    case "event": return { name: "", description: "", startDate: "", endDate: "", location: "" };
    case "tag_add": case "tag_remove": return { tag: "" };
    case "deal_move": return { stageId: "" };
    case "channel_select": return { instanceId: "", fallbackType: "last_sender" };
    case "group_create": return { groupName: "", phones: [""], description: "", photoUrl: "" };
    case "group_rename": return { newName: "" };
    case "group_photo": return { url: "" };
    case "group_description": return { description: "" };
    case "group_add_participant": return { phones: [""] };
    case "group_remove_participant": return { phone: "" };
    case "group_promote_admin": return { phone: "" };
    case "group_remove_admin": return { phone: "" };
    case "group_settings": return { adminOnlyMessage: false, adminOnlyEditInfo: false, approvalMode: false, locked: false };
    default: return {};
  }
}

export function getDefaultConfigForBlock(blockType: string): Record<string, unknown> {
  switch (blockType) {
    case "content": return { contentType: "message", ...getDefaultConfigForSubType("content", "message") };
    case "action": return {};
    case "delay": return { delayMs: 300000, value: 5, unit: "minutes" };
    case "condition": return { field: "member_count", operator: "greater_than", value: 0 };
    case "group_management": return {
      targetMode: "workflow_groups",
      selectedGroupJids: [],
      continueOnActionError: false,
      actions: []
    };
    case "randomizer": return {
      mode: "weighted_random",
      branches: [
        { id: crypto.randomUUID(), label: "A", weight: 50, position: 0 },
        { id: crypto.randomUUID(), label: "B", weight: 50, position: 1 },
      ],
    };
    case "field_op": return { field: "", operation: "set", value: "" };
    case "status": return {
      statusType: "text",
      content: "",
      url: "",
      caption: "",
      instanceId: "",
      scheduleType: "now",
      scheduling: {
        type: "single",
        recount: "daily",
        days: [],
        times: ["12:00"]
      }
    };
    case "phone_call": return {
      script: { enabled: true, title: "Roteiro da ligação", content: "", showLeadVariables: true },
      assignment: { mode: "queue", queueId: null, operatorId: null, departmentId: null, distributionStrategy: "round-robin" },
      attempts: { enabled: true, maxAttempts: 3, retryDelayMs: 3600000, retryOn: ["no_answer", "busy", "failed"], businessHoursOnly: true },
      actions: [
        { id: "success", label: "Sucesso", type: "success", color: "green", output: "success", requiresNote: false, finalizesCall: true, scheduleRetry: false },
        { id: "no_success", label: "Sem Sucesso", type: "no_success", color: "red", output: "no_success", requiresNote: true, finalizesCall: true, scheduleRetry: false }
      ],
      outputs: { success: true, no_success: true, no_answer: true, attempts_exhausted: true, error: true }
    };
    case "ura": return {
      provider: "mos_br",
      mos: {
        mosUraId: "",
        mosCampaignId: "",
        idType: "campaign",
        configuredExternally: true
      },
      dtmf: {
        enabled: true,
        timeoutSeconds: 10,
        maxDigits: 1,
        actions: [
          {
            id: "dtmf_1",
            digit: "1",
            label: "Tecla 1",
            output: "dtmf_1",
            actionType: "workflow_output",
            actionConfig: {}
          },
          {
            id: "dtmf_2",
            digit: "2",
            label: "Tecla 2",
            output: "dtmf_2",
            actionType: "workflow_output",
            actionConfig: {}
          }
        ]
      },
      attempts: {
        enabled: true,
        maxAttempts: 2,
        retryDelayMs: 3600000,
        retryOn: ["no_answer", "busy", "failed"],
        businessHoursOnly: true
      },
      billing: {
        walletDebitEnabled: true
      },
      outputs: {
        no_digit: true,
        no_answer: true,
        busy: true,
        failed: true,
        attempts_exhausted: true,
        error: true
      }
    };
    case "instagram_message": return { message: "" };
    case "webhook_response": return {
      responseMode: "n8n_raw", // "n8n_raw" | "group_data" | "custom_json"
      statusCode: 200,
      customJson: "{\n  \"success\": true,\n  \"group\": {{group}}\n}",
    };
    case "create_group": return {
      groupName: "",
      photoUrl: "",
      description: "",
      phones: [],
      folderId: null,
      autoSetWebhookResponse: true,
    };
    case "trigger_workflow": return {
      targetWorkflowId: "",
      targetWorkflowName: "",
    };
    case "bulk_dispatch": return {
      audienceSource: "group_campaign", // "group_campaign" | "tags"
      groupFolderIds: [], // pastas da página Groups (inclui grupos que entrarem depois)
      groupCampaignIds: [], // grupos avulsos da página Groups (group_campaigns.id)
      groupCampaignNames: [],
      tags: [],
      tagMatchMode: "ANY", // "ANY" | "ALL"
      createMissingLeads: true,
      targetWorkflowId: "",
      targetWorkflowName: "",
      instanceId: null,
      minDelaySeconds: 180,
      maxDelaySeconds: 300,
    };
    case "notification": return {
      recipientType: "all", // "all" | "department" | "user" | "lead_owner"
      departmentId: null,
      userId: null,
      title: "Notificação sobre {{lead.name}}",
      message: "O lead {{lead.name}} foi atualizado no sistema.",
      openChatOnClick: true,
    };
    case "api_call": case "ai_agent": return {};
    default: return {};
  }
}

// Expands NODE_DEFINITIONS into the flat NodeCategory[]/NodeTypeInfo[] shape
// UnifiedSequenceBuilder/NodePalettePopover already consume — "content" and
// "action" are represented as ONE palette tile each (their sub-type is chosen
// inside the config panel after the node is created), so the top-level list
// stays at 8 rows regardless of how many content/action sub-types exist.
export function toNodeCategories(isGroup?: boolean): NodeCategory[] {
  const core: NodeTypeInfo[] = NODE_DEFINITIONS
    .filter((b) => ["content", "delay", "condition", "randomizer", "action", "trigger_workflow", "bulk_dispatch", "notification", "webhook_response"].includes(b.blockType))
    .map((b) => ({ type: b.blockType, label: b.label, icon: b.icon, color: b.color, status: b.status }));

  const channels: NodeTypeInfo[] = NODE_DEFINITIONS
    .filter((b) => ["status", "phone_call", "ura"].includes(b.blockType))
    .map((b) => ({ type: b.blockType, label: b.label, icon: b.icon, color: b.color, status: b.status }));

  const advanced: NodeTypeInfo[] = NODE_DEFINITIONS
    .filter((b) => ["api_call", "field_op", "ai_agent", "webhook_response"].includes(b.blockType))
    .map((b) => ({ type: b.blockType, label: b.label, icon: b.icon, color: b.color, status: b.status }));

  const categories: NodeCategory[] = [
    { id: "core", label: "Blocos principais", nodes: core },
    { id: "channels", label: "Canais", nodes: channels },
    {
      id: "instagram",
      label: "Instagram",
      nodes: NODE_DEFINITIONS
        .filter((block) => block.blockType === "instagram_message")
        .map((block) => ({ type: block.blockType, label: block.label, icon: block.icon, color: block.color })),
    },
    { id: "advanced", label: "Avançado", nodes: advanced },
  ];

  // Categoria de Grupos: "Criar Grupo" e "Gestão de Grupo"
  categories.push({
    id: "groups",
    label: "Grupos do WhatsApp",
    nodes: [
      { type: "create_group", label: "Criar Grupo", icon: FolderPlus, color: "bg-indigo-600" },
      { type: "group_management", label: "Gestão de Grupo", icon: MessagesSquare, color: "bg-slate-700" }
    ]
  });

  return categories;
}
