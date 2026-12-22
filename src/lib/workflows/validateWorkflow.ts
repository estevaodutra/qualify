import type { LocalConnection, LocalNode, RandomizerBranch } from "@/components/sequences/shared-types";
import { getActionDefinition } from "@/components/sequences/actions/actionRegistry";
import { getConditionDefinition } from "@/components/sequences/conditions/conditionRegistry";
import { liftLegacyNode } from "@/components/sequences/legacyNodeAdapter";
import { getNodeVisual } from "@/components/sequences/nodeDefinitions";
import { validateTrigger } from "@/components/sequences/triggers/TriggerValidation";
import {
  ENGINE_CONTENT_TYPES,
  ENGINE_NODE_TYPES,
  KNOWN_VARIABLES,
  UNSUPPORTED_VARIABLES,
  canonicalAction,
  canonicalVariable,
  conditionRuleOutput,
  contentProblem,
  extractVariables,
  hasVariable,
  isEngineAction,
  nodeCustomDestination,
  parseMessageDestination,
  resolveMappingDestination,
} from "../../../supabase/functions/_shared/workflow-rules.ts";
import { normalizeDelayConfig } from "./delay";

/**
 * Checagem do fluxo inteiro ANTES de ir para produção. Cada problema aponta o bloco, para a tela abrir
 * direto nele. "error" impede ativar; "warning" só avisa.
 */
export interface WorkflowIssue {
  severity: "error" | "warning";
  /** Ausente quando o problema é do fluxo, não de um bloco. */
  nodeId?: string;
  label: string;
  message: string;
}

/**
 * O que existe hoje na conta. Cada lista é opcional: sem ela (ainda carregando, ou falhou), a checagem
 * daquele item é pulada em vez de acusar erro falso.
 */
export interface WorkflowReferences {
  pipelineIds?: Set<string>;
  /** etapa -> funil */
  stages?: Map<string, string>;
  /** conexão -> nome e se está conectada */
  instances?: Map<string, { name: string; connected: boolean }>;
  /** Pelo id da automação E pelo id do fluxo de origem. */
  workflows?: Map<string, { name: string; active: boolean; startsByAction: boolean }>;
  departmentIds?: Set<string>;
  memberIds?: Set<string>;
  customFieldKeys?: Set<string>;
}

export interface ValidateWorkflowOptions {
  /** Id do próprio fluxo, para achar um fluxo que chama a si mesmo. */
  sequenceId?: string;
  references?: WorkflowReferences;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dict = Record<string, any>;

const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;
/** Limite do motor para o Delay dentro de Gestão de Grupo. */
const MAX_GROUP_DELAY_MS = 20_000;
const DELAY_UNITS = ["seconds", "minutes", "hours", "days"];

const blank = (value: unknown) => value === undefined || value === null || String(value).trim() === "";
const list = (value: unknown): Dict[] => (Array.isArray(value) ? value : []);
const digits = (value: unknown) => String(value ?? "").replace(/\D/g, "");
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function workflowNodeLabel(node: LocalNode): string {
  const custom = node.config?.label || node.config?.customLabel;
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  if (node.nodeType === "trigger") return "Início";
  const actionType = node.config?.actionType as string | undefined;
  return getActionDefinition(canonicalAction(actionType || node.nodeType))?.label
    || getNodeVisual(node.nodeType, undefined, actionType)?.label
    || node.nodeType;
}

function conditionRules(config: Dict): Dict[] {
  if (list(config.rules).length > 0) return list(config.rules);
  return config.conditionType ? [{ id: "yes", conditionType: config.conditionType, parameters: config.parameters }] : [];
}

/** Saídas do bloco com id próprio, como o construtor desenha. `null` = o bloco só tem a saída comum. */
export function namedOutputs(node: LocalNode): Array<{ id: string; label: string; optional?: boolean }> | null {
  const config = (node.config || {}) as Dict;
  switch (node.nodeType) {
    case "trigger":
      return list(config.triggers).map((t, i) => ({ id: t.id, label: `gatilho ${i + 1}` }));
    case "randomizer":
      return list(config.branches).map((b) => ({ id: b.id, label: b.label || "sem nome" }));
    case "condition": {
      const rules = conditionRules(config);
      return [
        ...rules.map((rule, i) => ({
          id: conditionRuleOutput(rule as { id?: string }, i),
          label: getConditionDefinition(rule.conditionType)?.label || `condição ${i + 1}`,
        })),
        { id: "fallback", label: "nenhuma condição", optional: true },
      ];
    }
    case "content": {
      const messages = list(config.messages);
      return [
        ...messages.filter((m) => m.type === "poll").flatMap((m) => list(m.options)).map((o) => ({ id: o.id, label: o.label || "opção sem texto" })),
        ...(messages.some((m) => m.type === "user_input") ? [{ id: "timeout", label: "não respondeu", optional: true }] : []),
        { id: "error", label: "erro", optional: true },
      ];
    }
    case "phone_call":
      return [
        ...list(config.actions).map((a) => ({ id: a.id, label: a.label || a.id })),
        ...["no_answer", "attempts_exhausted", "error"].map((id) => ({ id, label: id, optional: true })),
      ];
    case "ura":
      return [
        ...list(config.dtmf?.actions).map((a) => ({ id: a.id, label: a.label || `tecla ${a.digit}` })),
        ...["no_digit", "no_answer", "busy", "failed", "attempts_exhausted", "error"].map((id) => ({ id, label: id, optional: true })),
      ];
    case "field_op":
    case "group_management":
      return [{ id: "error", label: "erro", optional: true }];
    default:
      return null;
  }
}

function hasCycle(nodes: LocalNode[], connections: LocalConnection[]): boolean {
  const next = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const c of connections) next.get(c.sourceNodeId)?.push(c.targetNodeId);
  const state = new Map<string, "open" | "done">();
  const visit = (id: string): boolean => {
    state.set(id, "open");
    for (const target of next.get(id) || []) {
      if (state.get(target) === "open") return true;
      if (!state.has(target) && visit(target)) return true;
    }
    state.set(id, "done");
    return false;
  };
  return nodes.some((n) => !state.has(n.id) && visit(n.id));
}

function delayProblem(config: Dict): string | null {
  // Antes de normalizar: campo apagado na tela não pode virar o padrão de 5 minutos sem avisar.
  if ("value" in config && (blank(config.value) || Number.isNaN(Number(config.value)))) return "informe o tempo de espera";
  const delay = normalizeDelayConfig(config);
  if (Number.isNaN(Number(delay.value))) return "informe o tempo de espera";
  if (delay.value <= 0) return "o tempo de espera precisa ser maior que zero";
  if (!DELAY_UNITS.includes(delay.unit)) return "selecione a unidade do tempo de espera";
  if (delay.delayMs > MAX_DELAY_MS) return "a espera máxima é de 30 dias";
  if (delay.delayMs < 1000) return "a espera mínima é de 1 segundo";
  return null;
}

/** Telefone digitado: aceita variável; número fixo precisa de DDI e DDD. */
function phonesProblem(phones: unknown[]): string | null {
  const filled = phones.filter((p) => !blank(p));
  if (filled.length === 0) return "informe o telefone do membro";
  const bad = filled.find((p) => !hasVariable(p) && !String(p).includes("@") && digits(p).length < 10);
  return bad ? `o telefone "${bad}" está incompleto (use DDI e DDD)` : null;
}

function groupActionProblem(type: string, config: Dict): string | null {
  switch (type) {
    case "group_create":
      return blank(config.groupName) ? "informe o nome do grupo" : null;
    case "group_rename":
      return blank(config.newName ?? config.groupName ?? config.name) ? "informe o novo nome do grupo" : null;
    case "group_photo":
      return blank(config.url || config.photoUrl) ? "escolha a foto do grupo" : null;
    case "group_description":
      return blank(config.description) ? "escreva a descrição do grupo" : null;
    case "group_add_participant":
    case "group_remove_participant":
    case "group_promote_admin":
    case "group_remove_admin":
      return phonesProblem([...(Array.isArray(config.phones) ? config.phones : []), config.phone]);
    case "delay": {
      const problem = delayProblem(config);
      if (problem) return problem;
      return normalizeDelayConfig(config).delayMs > MAX_GROUP_DELAY_MS
        ? "o Delay dentro deste bloco é de no máximo 20 segundos; para esperar mais, use um bloco de Delay separado"
        : null;
    }
    default:
      return null;
  }
}

function collectText(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectText(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectText(v, out));
}

export function validateWorkflow(
  rawNodes: LocalNode[],
  connections: LocalConnection[],
  options: ValidateWorkflowOptions = {},
): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const refs = options.references || {};
  const nodes = rawNodes.map((n) => liftLegacyNode({ ...n, config: n.config || {} }));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const flow = (severity: WorkflowIssue["severity"], message: string) => issues.push({ severity, label: "Fluxo", message });
  const report = (severity: WorkflowIssue["severity"], node: LocalNode, message: string) =>
    issues.push({ severity, nodeId: node.id, label: workflowNodeLabel(node), message: `${capitalize(message)}.` });

  // ---- Estrutura ----
  const trigger = nodes.find((n) => n.nodeType === "trigger");
  if (!trigger) {
    flow("error", "Esta automação não possui um gatilho (Início).");
    return issues;
  }
  if (nodes.length === 1) flow("warning", "O fluxo só tem o Início: quando disparar, nada vai acontecer.");
  if (connections.some((c) => !byId.has(c.sourceNodeId) || !byId.has(c.targetNodeId))) {
    flow("error", "Existem conexões apontando para blocos que não existem mais.");
  }
  if (nodes.length > 1 && !connections.some((c) => c.sourceNodeId === trigger.id)) {
    report("error", trigger, "o Início precisa estar ligado a um próximo bloco");
  }
  if (hasCycle(nodes, connections)) flow("error", "O fluxo volta para um bloco anterior e ficaria rodando em círculo.");

  const reachable = new Set<string>([trigger.id]);
  const queue = [trigger.id];
  while (queue.length > 0) {
    const id = queue.pop();
    for (const c of connections) {
      if (c.sourceNodeId !== id || reachable.has(c.targetNodeId) || !byId.has(c.targetNodeId)) continue;
      reachable.add(c.targetNodeId);
      queue.push(c.targetNodeId);
    }
  }

  // ---- Variáveis que existem neste fluxo ----
  const triggers = list(trigger.config.triggers).length > 0
    ? list(trigger.config.triggers)
    : trigger.config.triggerType
      ? [{ type: trigger.config.triggerType, config: trigger.config.triggerConfig }]
      : [];
  // Webhook, API e outro fluxo trazem dados próprios: ali não dá para dizer que um nome não existe.
  const receivesExternalData = triggers.some((t) => ["webhook", "api", "action"].includes(t.type));
  const flowVariables = new Set<string>();
  for (const node of nodes) {
    for (const m of list(node.config.messages)) if (m.targetField) flowVariables.add(canonicalVariable(m.targetField));
    for (const m of list(node.config.mappings)) {
      const destination = resolveMappingDestination(m.targetField, m.targetType);
      if (destination && "key" in destination) flowVariables.add(canonicalVariable(destination.key));
    }
  }
  const customKeys = refs.customFieldKeys && new Set([...refs.customFieldKeys].map((k) => canonicalVariable(k)));

  const checkVariables = (node: LocalNode) => {
    const texts: string[] = [];
    collectText(node.config, texts);
    const empty = new Set<string>();
    const unknown = new Set<string>();
    for (const key of texts.flatMap((t) => extractVariables(t))) {
      const name = canonicalVariable(key);
      if (KNOWN_VARIABLES.includes(name) || flowVariables.has(name) || customKeys?.has(name)) continue;
      if (UNSUPPORTED_VARIABLES.includes(name)) empty.add(key);
      else if (customKeys && !receivesExternalData && /^[\p{L}\d_.-]+$/u.test(key)) unknown.add(key);
    }
    if (empty.size > 0) report("warning", node, `estas variáveis não têm valor no sistema e sairão em branco: ${[...empty].join(", ")}`);
    if (unknown.size > 0) report("warning", node, `estas variáveis não existem e podem aparecer escritas na mensagem: ${[...unknown].join(", ")}`);
  };

  // ---- Referências a cadastros ----
  const checkInstance = (node: LocalNode, id: unknown) => {
    if (blank(id) || id === "default" || !refs.instances) return;
    const instance = refs.instances.get(String(id));
    if (!instance) report("error", node, "a conexão de WhatsApp escolhida não existe mais");
    else if (!instance.connected) report("warning", node, `a conexão "${instance.name}" está desconectada`);
  };
  const checkMember = (node: LocalNode, id: unknown, what: string) => {
    if (blank(id)) report("error", node, `escolha ${what}`);
    else if (refs.memberIds && !refs.memberIds.has(String(id))) report("error", node, `${what} não faz mais parte da empresa`);
  };
  const checkDepartment = (node: LocalNode, id: unknown) => {
    if (blank(id)) report("error", node, "escolha o departamento");
    else if (refs.departmentIds && !refs.departmentIds.has(String(id))) report("error", node, "o departamento escolhido não existe mais");
  };
  const checkPipeline = (node: LocalNode, id: unknown) => {
    if (!blank(id) && refs.pipelineIds && !refs.pipelineIds.has(String(id))) {
      report("error", node, "o funil escolhido não existe mais");
      return false;
    }
    return true;
  };
  const checkStage = (node: LocalNode, stageId: unknown, pipelineId: unknown) => {
    if (blank(stageId)) return report("error", node, "escolha a etapa do funil");
    if (!checkPipeline(node, pipelineId) || !refs.stages) return;
    const owner = refs.stages.get(String(stageId));
    if (!owner) report("error", node, "a etapa escolhida não existe mais");
    else if (!blank(pipelineId) && owner !== pipelineId) report("error", node, "a etapa escolhida é de outro funil");
  };
  const checkTargetWorkflow = (node: LocalNode, id: unknown, mustStartByAction: boolean) => {
    if (blank(id)) return report("error", node, "escolha o fluxo que será executado");
    const target = refs.workflows?.get(String(id));
    if (id === options.sequenceId) return report("error", node, "o bloco aponta para o próprio fluxo");
    if (!refs.workflows) return;
    if (!target) return report("error", node, "o fluxo escolhido não existe mais");
    if (!target.active) report("warning", node, `o fluxo "${target.name}" está desativado`);
    if (mustStartByAction && !target.startsByAction) {
      report("warning", node, `o fluxo "${target.name}" não tem o gatilho "Outra automação"`);
    }
  };

  // ---- Bloco a bloco ----
  const checkAction = (node: LocalNode, config: Dict) => {
    const rawType = String(config.actionType || "");
    if (!isEngineAction(rawType)) {
      return report("error", node, `a ação "${getActionDefinition(rawType)?.label || rawType || "não escolhida"}" ainda não é executada pelo sistema; remova ou troque o bloco`);
    }
    const p: Dict = { ...config, ...(config.parameters || {}) };
    switch (canonicalAction(rawType)) {
      case "create_tag":
        if (blank(p.tagName || p.name)) report("error", node, "informe o nome da tag");
        break;
      case "add_lead_tags":
      case "remove_lead_tags":
        if ((Array.isArray(p.tags) ? p.tags : [p.tag]).every(blank)) report("error", node, "escolha pelo menos uma tag");
        break;
      case "add_lead_comment":
        if (blank(p.comment)) report("error", node, "escreva o comentário");
        break;
      case "transfer_lead_assignee":
      case "transfer_deal_assignee":
        checkMember(node, p.assigneeId, "o atendente");
        break;
      case "create_deal":
        if (blank(p.pipelineId)) report("error", node, "escolha o funil do negócio");
        else checkStage(node, p.stageId, p.pipelineId);
        if (!blank(p.assigneeId)) checkMember(node, p.assigneeId, "o atendente");
        break;
      case "move_deal_stage":
        checkStage(node, p.stageId || p.stage_id, p.pipelineId);
        break;
      case "delete_lead":
      case "delete_deal":
        if (p.confirmed !== true) report("error", node, "marque a confirmação de exclusão");
        break;
    }
  };

  const checkCondition = (node: LocalNode, config: Dict) => {
    const rules = conditionRules(config);
    if (rules.length === 0) return report("error", node, "adicione uma condição");
    const seen = new Set<string>();
    rules.forEach((rule, i) => {
      const prefix = rules.length > 1 ? `condição ${i + 1}: ` : "";
      const p: Dict = rule.parameters || {};
      const output = conditionRuleOutput(rule as { id?: string }, i);
      if (seen.has(output)) report("error", node, `${prefix}repete a saída de outra condição; apague e crie de novo`);
      seen.add(output);
      if (!getConditionDefinition(rule.conditionType)) return report("error", node, `${prefix}escolha o tipo de condição`);
      switch (rule.conditionType) {
        case "lead_has_pipeline_deal": {
          const ids: string[] = list(p.pipelineIds).length > 0 ? p.pipelineIds : [p.pipelineId];
          if (ids.every(blank)) report("error", node, `${prefix}escolha o funil`);
          else ids.every((id) => checkPipeline(node, id));
          break;
        }
        case "lead_has_stage_deal":
          checkStage(node, p.stageId, p.pipelineId);
          break;
        case "lead_has_tag":
          if (list(p.tags).length === 0) report("error", node, `${prefix}escolha pelo menos uma tag`);
          break;
        case "lead_has_assignee":
          if (p.assigneeMode === "SPECIFIC") checkMember(node, p.assigneeId, "o atendente");
          break;
        case "lead_custom_field":
          if (blank(p.fieldKey)) report("error", node, `${prefix}escolha o campo`);
          else if (blank(p.value) && !/exist|empty|filled/i.test(String(p.operator))) report("error", node, `${prefix}informe o valor para comparar`);
          break;
      }
    });
  };

  const checkContent = (node: LocalNode, config: Dict) => {
    const messages = list(config.messages);
    if (messages.length === 0) return report("error", node, "o bloco está sem nenhuma mensagem");
    messages.forEach((m, i) => {
      const where = messages.length > 1 ? `item ${i + 1}: ` : "";
      if (!ENGINE_CONTENT_TYPES.includes(m.type)) return report("error", node, `${where}o tipo "${m.type}" não é enviado pelo sistema`);
      const problem = m.type === "delay" ? delayProblem(m) : contentProblem(m.type, m);
      if (problem) report("error", node, `${where}${problem}`);
    });
    const polls = messages.filter((m) => m.type === "poll").length;
    if (polls > 1) report("warning", node, "há mais de uma enquete no mesmo bloco; use um bloco para cada");
  };

  const checkNode = (node: LocalNode) => {
    const config = (node.config || {}) as Dict;
    switch (node.nodeType) {
      case "trigger":
        if (triggers.length === 0) report("error", node, "configure ao menos um evento no gatilho de Início");
        triggers.forEach((t) => validateTrigger(t.type, t.config).errors.forEach((e) => report("error", node, e.replace(/\.$/, ""))));
        return;
      case "content":
        return checkContent(node, config);
      case "delay": {
        const problem = delayProblem(config);
        if (problem) report("error", node, problem);
        return;
      }
      case "randomizer": {
        const branches = list(config.branches) as unknown as RandomizerBranch[];
        if (branches.length < 2) report("error", node, "precisa de pelo menos 2 ramificações");
        if (branches.length > 10) report("error", node, "no máximo 10 ramificações são permitidas");
        const total = branches.reduce((sum, b) => sum + (Number(b.weight) || 0), 0);
        if ((config.mode || "weighted_random") === "weighted_random" && branches.length >= 2 && total !== 100) {
          report("error", node, `os percentuais precisam somar 100% (agora somam ${total}%)`);
        }
        return;
      }
      case "condition":
        return checkCondition(node, config);
      case "action":
        if (config.actionType !== "channel_select") return checkAction(node, config);
        if (blank(config.instanceId)) report("error", node, "escolha a conexão de WhatsApp");
        return;
      case "trigger_workflow":
        return checkTargetWorkflow(node, config.targetWorkflowId || config.workflowId || config.sequenceId, true);
      case "bulk_dispatch":
        checkTargetWorkflow(node, config.targetWorkflowId, false);
        if ((config.audienceSource || "group_campaign") === "tags") {
          if (list(config.tags).length === 0) report("error", node, "escolha pelo menos uma tag para o público");
        } else if (list(config.groupFolderIds).length + list(config.groupCampaignIds).length === 0) {
          report("error", node, "escolha pelo menos uma pasta ou grupo para o público");
        }
        return;
      case "notification":
        if (config.recipientType === "user") checkMember(node, config.userId, "o usuário que recebe a notificação");
        if (config.recipientType === "department") checkDepartment(node, config.departmentId);
        if (blank(config.title) && blank(config.message)) report("error", node, "escreva o título ou a mensagem da notificação");
        return;
      case "field_op": {
        const mappings = list(config.mappings);
        if (mappings.length === 0) {
          if (blank(config.field)) report("error", node, "adicione pelo menos um mapeamento");
          return;
        }
        const targets = new Set<string>();
        mappings.forEach((m, i) => {
          const where = mappings.length > 1 ? `mapeamento ${i + 1}: ` : "";
          if (blank(m.source)) report("error", node, `${where}informe de onde vem o valor`);
          if (blank(m.targetField)) return report("error", node, `${where}escolha o campo de destino`);
          if (!resolveMappingDestination(m.targetField, m.targetType)) {
            report("error", node, `${where}o destino "${m.targetField}" não pode ser gravado; escolha outro campo`);
          }
          if (targets.has(m.targetField)) report("warning", node, `${where}o destino "${m.targetField}" já foi usado; vale o último`);
          targets.add(m.targetField);
        });
        return;
      }
      case "status":
        if ((config.statusType || "text") === "text") {
          if (blank(config.content)) report("error", node, "escreva o texto do status");
        } else if (blank(config.url)) {
          report("error", node, "escolha a mídia do status");
        }
        if (config.scheduleType === "schedule") report("warning", node, "o agendamento dentro do Status não funciona: ele é publicado na hora; use o gatilho Agendado");
        return;
      case "create_group": {
        if (blank(config.groupName || config.name)) report("error", node, "informe o nome do grupo");
        if (list(config.phones).some((p) => !blank(p))) {
          const problem = phonesProblem(config.phones);
          if (problem) report("error", node, problem);
        }
        return;
      }
      case "group_management": {
        const actions = list(config.actions);
        if (actions.length === 0) return report("error", node, "adicione pelo menos uma ação de grupo");
        actions.forEach((a, i) => {
          const problem = groupActionProblem(a.type, a);
          if (problem) report("error", node, `${actions.length > 1 ? `ação ${i + 1}: ` : ""}${problem}`);
        });
        return;
      }
      case "webhook_response":
        if (config.responseMode === "custom_json") {
          try {
            // Variáveis viram um valor neutro, dentro ou fora de aspas.
            JSON.parse(String(config.customJson || "").replace(/\{\{[^{}]+\}\}/g, "0"));
          } catch {
            report("error", node, "o JSON da resposta está inválido");
          }
        }
        return;
      case "phone_call": {
        if (list(config.actions).length === 0) report("error", node, "adicione pelo menos um resultado da ligação");
        const assignment: Dict = config.assignment || {};
        if (assignment.mode === "operator") {
          // Operador tem cadastro próprio (não é o id do usuário).
          if (blank(assignment.operatorId)) report("error", node, "escolha o operador da ligação");
        }
        if (assignment.mode === "department") checkDepartment(node, assignment.departmentId);
        return;
      }
      case "ura": {
        const mos: Dict = config.mos || {};
        if (blank(mos.mosCampaignId) && blank(mos.mosUraId)) report("error", node, "informe o ID da campanha ou da URA");
        const keys = list(config.dtmf?.actions).map((a) => String(a.digit ?? "").trim());
        if (keys.some((k) => !k)) report("error", node, "há opção sem tecla definida");
        if (new Set(keys).size !== keys.length) report("error", node, "a mesma tecla foi usada em duas opções");
        return;
      }
      case "instagram_message":
        if (blank(config.message)) report("error", node, "escreva a mensagem do Instagram");
        return;
      case "webhook_forward":
        if (!/^https?:\/\//i.test(String(config.url || "").trim()) && !hasVariable(config.url)) report("error", node, "informe um endereço que comece com https://");
        return;
      default: {
        if (!ENGINE_NODE_TYPES.includes(node.nodeType)) {
          return report("error", node, "este bloco ainda não é executado pelo sistema; remova do fluxo");
        }
        const problem = groupActionProblem(node.nodeType, config);
        if (problem) report("error", node, problem);
      }
    }
  };

  const checkOutputs = (node: LocalNode) => {
    const own = connections.filter((c) => c.sourceNodeId === node.id && byId.has(c.targetNodeId));
    const perOutput = new Map<string, Set<string>>();
    for (const c of own) {
      const key = c.conditionPath || "default";
      perOutput.set(key, (perOutput.get(key) || new Set()).add(c.targetNodeId));
    }
    if ([...perOutput.values()].some((targets) => targets.size > 1)) {
      report("error", node, "uma mesma saída está ligada a mais de um bloco e só um deles seria executado; deixe uma ligação por saída");
    }

    const outputs = namedOutputs(node);
    if (!outputs || own.length === 0) return;
    const required = outputs.filter((o) => !o.optional);
    const loose = required.filter((o) => !perOutput.has(o.id));
    // Gatilho e mensagem também têm a saída comum, que serve a qualquer caso.
    if (loose.length > 0 && !perOutput.has("default")) {
      report("warning", node, `saída sem ligação, o fluxo termina nela: ${loose.map((o) => o.label).join(", ")}`);
    }
    const ids = new Set([...outputs.map((o) => o.id), "default", "error", "yes", "no", "true", "false", "found", "not_found", "matched", "not_matched"]);
    if ([...perOutput.keys()].some((key) => !ids.has(key))) {
      report("warning", node, "há uma ligação saindo de uma opção que foi apagada; ligue de novo");
    }
  };

  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      // Rascunho solto é permitido: avisa, mas não cobra a configuração dele.
      report("warning", node, "este bloco não está ligado ao Início e não será executado");
      continue;
    }
    checkNode(node);
    const destination = node.nodeType === "content" ? nodeCustomDestination(node.config) : "";
    if (destination && !hasVariable(destination)) {
      const parsed = parseMessageDestination(destination);
      if (parsed.ok === false) report("error", node, `destino da mensagem: ${parsed.reason}`);
    }
    // Qualquer bloco pode ter a sua própria conexão.
    const instanceIds = Array.isArray(node.config.instanceIds) ? node.config.instanceIds : [];
    new Set([node.config.instanceId, ...instanceIds]).forEach((id) => checkInstance(node, id));
    checkOutputs(node);
    if (node.nodeType !== "trigger") checkVariables(node);
  }
  return issues;
}
