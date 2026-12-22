import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import type { LocalConnection, LocalNode } from "@/components/sequences/shared-types";
import { ACTION_REGISTRY } from "@/components/sequences/actions/actionRegistry";
import { CONDITION_REGISTRY } from "@/components/sequences/conditions/conditionRegistry";
import { NODE_DEFINITIONS, getDefaultConfigForBlock, getDefaultConfigForSubType, toNodeCategories } from "@/components/sequences/nodeDefinitions";
import { lowerToLegacyNode } from "@/components/sequences/legacyNodeAdapter";
import { buildWorkflowReferences } from "@/lib/workflows/fetchWorkflowReferences";
import { validateWorkflowActivation } from "@/lib/workflows/validateActivation";
import { validateWorkflow, type WorkflowReferences } from "@/lib/workflows/validateWorkflow";
import { ENGINE_CONTENT_TYPES, ENGINE_NODE_TYPES, isEngineAction } from "../../supabase/functions/_shared/workflow-rules.ts";

const start: LocalNode = { id: "t", nodeType: "trigger", nodeOrder: 0, config: { triggers: [{ id: "g1", type: "manual", config: {} }] } };
const node = (nodeType: string, config: Record<string, unknown>, id = "n"): LocalNode => ({ id, nodeType, nodeOrder: 1, config });
const link = (sourceNodeId: string, targetNodeId: string, conditionPath?: string): LocalConnection => ({ sourceNodeId, targetNodeId, conditionPath });
const text = (content: string, id = "n") => node("content", { messages: [{ id: "m", type: "message", content }] }, id);

/** Problemas de um único bloco ligado ao Início. */
const check = (n: LocalNode, references?: WorkflowReferences, severity: "error" | "warning" = "error") =>
  validateWorkflow([start, n], [link("t", n.id)], { sequenceId: "self", references })
    .filter((i) => i.severity === severity && i.nodeId === n.id)
    .map((i) => i.message);

const refs: WorkflowReferences = {
  pipelineIds: new Set(["p1", "p2"]),
  stages: new Map([["s1", "p1"], ["s2", "p2"]]),
  instances: new Map([["i1", { name: "Vendas", connected: true }], ["i2", { name: "Suporte", connected: false }]]),
  workflows: new Map([
    ["w1", { name: "Boas-vindas", active: true, startsByAction: true }],
    ["w2", { name: "Manual", active: false, startsByAction: false }],
  ]),
  departmentIds: new Set(["d1"]),
  memberIds: new Set(["u1"]),
  customFieldKeys: new Set(["data_nascimento"]),
};

describe("estrutura do fluxo", () => {
  it("fluxo certo passa sem nenhum problema", () => {
    expect(validateWorkflow([start, text("Oi {{name}}")], [link("t", "n")], { references: refs })).toEqual([]);
  });
  it("exige gatilho e ligação do Início", () => {
    expect(validateWorkflowActivation([text("Oi")], []).valid).toBe(false);
    expect(validateWorkflowActivation([start, text("Oi")], []).errors.join()).toContain("ligado a um próximo bloco");
  });
  it("bloco solto só avisa e não cobra configuração", () => {
    const issues = validateWorkflow([start, text("Oi"), text("", "solto")], [link("t", "n")]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "warning", nodeId: "solto" });
  });
  it("acusa ciclo", () => {
    const r = validateWorkflowActivation([start, text("a", "a"), text("b", "b")], [link("t", "a"), link("a", "b"), link("b", "a")]);
    expect(r.errors.join()).toContain("círculo");
  });
  it("junção de dois caminhos no mesmo bloco não é ciclo", () => {
    const cond = node("condition", { rules: [{ id: "r1", conditionType: "lead_has_email", parameters: {} }] }, "c");
    const r = validateWorkflowActivation([start, cond, text("a", "a"), text("b", "b")],
      [link("t", "c"), link("c", "a", "r1"), link("c", "b", "fallback"), link("a", "b")]);
    expect(r.errors).toEqual([]);
  });
  it("uma saída ligada a dois blocos é erro, pois só um roda", () => {
    const r = validateWorkflowActivation([start, text("a", "a"), text("b", "b")], [link("t", "a"), link("t", "b")]);
    expect(r.errors.join()).toContain("mais de um bloco");
  });
  it("mostra todos os erros, não só o primeiro", () => {
    const r = validateWorkflowActivation([start, text("", "a"), text("", "b")], [link("t", "a"), link("a", "b")]);
    expect(r.errors).toHaveLength(2);
  });
});

describe("blocos", () => {
  it.each([
    ["mensagem vazia", text("")],
    ["bloco sem itens", node("content", { messages: [] })],
    ["imagem sem arquivo", node("content", { messages: [{ type: "image", url: "" }] })],
    ["enquete com opção vazia", node("content", { messages: [{ type: "poll", question: "?", options: [{ id: "1", label: "a" }, { id: "2", label: "" }] }] })],
    ["lista vazia", node("content", { messages: [{ type: "list", title: "x", sections: [] }] })],
    ["contato sem telefone", node("content", { messages: [{ type: "contact", fullName: "Ana", phone: "" }] })],
    ["delay com campo apagado", node("delay", { value: "", unit: "minutes" })],
    ["delay zero", node("delay", { value: 0, unit: "minutes", delayMs: 0 })],
    ["randomizador que não soma 100", node("randomizer", { mode: "weighted_random", branches: [{ id: "a", weight: 50 }, { id: "b", weight: 40 }] })],
    ["condição sem regra", node("condition", { rules: [] })],
    ["condição de tag sem tag", node("condition", { rules: [{ id: "r", conditionType: "lead_has_tag", parameters: { tags: [] } }] })],
    ["tag sem escolher", node("action", { actionType: "add_lead_tags", parameters: { tags: [] } })],
    ["negócio sem funil", node("action", { actionType: "create_deal", parameters: { pipelineId: "", stageId: "" } })],
    ["exclusão sem confirmar", node("action", { actionType: "delete_deal", parameters: { confirmed: false } })],
    ["ação que o motor não faz", node("action", { actionType: "add_deal_product", parameters: { productId: "x" } })],
    ["outro fluxo não escolhido", node("trigger_workflow", { targetWorkflowId: "" })],
    ["chama a si mesmo", node("trigger_workflow", { targetWorkflowId: "self" })],
    ["disparo sem público", node("bulk_dispatch", { targetWorkflowId: "w1", audienceSource: "group_campaign", groupFolderIds: [], groupCampaignIds: [] })],
    ["notificação sem usuário", node("notification", { recipientType: "user", userId: null, title: "x" })],
    ["mapeamento sem destino", node("field_op", { mappings: [{ source: "{{name}}", targetField: "" }] })],
    ["mapeamento para destino impossível", node("field_op", { mappings: [{ source: "x", targetField: "product.sku" }] })],
    ["status sem texto", node("status", { statusType: "text", content: "" })],
    ["grupo sem nome", node("create_group", { groupName: "" })],
    ["membro sem telefone", node("group_management", { actions: [{ type: "group_add_participant", phones: [""] }] })],
    ["espera longa na gestão de grupo", node("group_management", { actions: [{ type: "delay", value: 5, unit: "minutes" }] })],
    ["JSON inválido", node("webhook_response", { responseMode: "custom_json", customJson: "{ x: }" })],
    ["URA sem campanha", node("ura", { mos: {}, dtmf: { actions: [{ id: "a", digit: "1" }] } })],
    ["ligação sem operador", node("phone_call", { actions: [{ id: "ok", label: "Ok" }], assignment: { mode: "operator", operatorId: null } })],
    ["bloco em breve", node("ai_agent", {})],
  ])("erro: %s", (_name, n) => {
    expect(check(n)).not.toEqual([]);
  });

  it("vale também para os blocos no formato gravado no banco", () => {
    const saved = lowerToLegacyNode(node("action", { actionType: "add_lead_tags", parameters: { tags: [] } }));
    expect(saved.nodeType).toBe("add_lead_tags");
    expect(check(saved)).toEqual(["Escolha pelo menos uma tag."]);
    expect(check({ ...saved, config: { ...saved.config, parameters: { tags: ["VIP"] } } })).toEqual([]);
  });

  it("aceita os valores padrão que já estão completos", () => {
    expect(check(node("delay", getDefaultConfigForBlock("delay")))).toEqual([]);
    expect(check(node("randomizer", getDefaultConfigForBlock("randomizer")))).toEqual([]);
    expect(check(node("notification", getDefaultConfigForBlock("notification")))).toEqual([]);
    expect(check(node("webhook_response", getDefaultConfigForBlock("webhook_response")))).toEqual([]);
    expect(check(node("webhook_response", { ...getDefaultConfigForBlock("webhook_response"), responseMode: "custom_json" }))).toEqual([]);
  });

  it("avisa variáveis sem valor e inexistentes, sem impedir ativar", () => {
    expect(check(text("Oi {{product_name}}"), refs, "warning")[0]).toContain("em branco: product_name");
    expect(check(text("Oi {{nomee}}"), refs, "warning")[0]).toContain("nomee");
    expect(check(text("{{data_nascimento}} {{lead.name}} {primeiro_nome}"), refs, "warning")).toEqual([]);
    expect(check(text("Oi {{nomee}}"), refs)).toEqual([]);
  });

  it("variável respondida ou mapeada no próprio fluxo é conhecida", () => {
    const ask = node("content", { messages: [{ type: "user_input", question: "Cidade?", targetField: "cidade_natal" }] }, "a");
    const issues = validateWorkflow([start, ask, text("{{cidade_natal}}")], [link("t", "a"), link("a", "n")], { references: refs });
    expect(issues).toEqual([]);
  });
});

describe("cadastros que não existem mais", () => {
  it.each([
    ["funil", node("action", { actionType: "create_deal", parameters: { pipelineId: "apagado", stageId: "s1" } })],
    ["etapa", node("action", { actionType: "move_deal_stage", parameters: { stageId: "apagada" } })],
    ["etapa de outro funil", node("action", { actionType: "create_deal", parameters: { pipelineId: "p1", stageId: "s2" } })],
    ["conexão", node("action", { actionType: "channel_select", instanceId: "apagada" })],
    ["fluxo", node("trigger_workflow", { targetWorkflowId: "apagado" })],
    ["departamento", node("notification", { recipientType: "department", departmentId: "apagado", title: "x" })],
    ["atendente", node("action", { actionType: "transfer_lead_assignee", parameters: { assigneeId: "saiu" } })],
  ])("erro: %s", (_name, n) => {
    expect(check(n, refs)).toHaveLength(1);
  });
  it("confere a conexão escolhida dentro de qualquer bloco", () => {
    const own = (instanceId: string) => { const n = text("Oi"); return { ...n, config: { ...n.config, instanceId } }; };
    expect(check(own("apagada"), refs)).toHaveLength(1);
    expect(check(own("i1"), refs)).toEqual([]);
    expect(check(own("default"), refs)).toEqual([]);
  });
  it("confere o destino digitado e aceita variável", () => {
    const to = (customDestination: string) => { const n = text("Oi"); return { ...n, config: { ...n.config, customDestination } }; };
    for (const ok of ["", "120363012345678901", "120363012345678901@g.us", "5511999998888", "5511999998888-1600000000", "{{data.id_grupo}}"]) {
      expect(check(to(ok), refs), ok).toEqual([]);
    }
    for (const bad of ["Grupo Vendas", "@g.us", "1203", "99998888", "https://chat.whatsapp.com/abc"]) {
      expect(check(to(bad), refs), bad).toHaveLength(1);
    }
  });
  it("conexão desligada e fluxo inativo só avisam", () => {
    expect(check(node("action", { actionType: "channel_select", instanceId: "i2" }), refs, "warning")[0]).toContain("Suporte");
    expect(check(node("trigger_workflow", { targetWorkflowId: "w2" }), refs)).toEqual([]);
    expect(check(node("trigger_workflow", { targetWorkflowId: "w2" }), refs, "warning")).toHaveLength(2);
  });
  it("sem conseguir ler o cadastro, não acusa erro falso", () => {
    const empty = { pipelines: [], stages: null, instances: null, definitions: [], sequences: [], triggerNodes: null, departments: [], members: [], fields: null };
    const n = node("action", { actionType: "create_deal", parameters: { pipelineId: "p9", stageId: "s9", assigneeId: "u9" } });
    expect(check(n, buildWorkflowReferences(empty))).toEqual([]);
  });
  it("acha o fluxo pelo id da automação e pelo id de origem", () => {
    const r = buildWorkflowReferences({
      pipelines: null, stages: null, instances: null, departments: null, members: null, fields: null,
      definitions: [{ id: "def", source_id: "seq" }],
      sequences: [{ id: "seq", name: "F", active: true, trigger_type: "manual" }],
      triggerNodes: [{ sequence_id: "seq", config: { triggers: [{ type: "action" }] } }],
    });
    expect(r.workflows?.get("def")).toEqual({ name: "F", active: true, startsByAction: true });
    expect(r.workflows?.get("seq")).toBe(r.workflows?.get("def"));
  });
});

describe("contrato entre a tela e o motor", () => {
  it("todo bloco disponível na paleta é executado", () => {
    for (const n of toNodeCategories().flatMap((c) => c.nodes).filter((n) => n.status !== "coming_soon")) {
      expect(ENGINE_NODE_TYPES, n.type).toContain(n.type);
    }
  });
  it("todo item do bloco Mensagem é enviado", () => {
    const types = NODE_DEFINITIONS.find((d) => d.blockType === "content")!.subTypes!.map((s) => s.subType);
    for (const type of types) expect(ENGINE_CONTENT_TYPES, type).toContain(type);
  });
  it("só estas ações continuam como Em breve", () => {
    expect(Object.keys(ACTION_REGISTRY).filter((a) => !isEngineAction(a)).sort()).toEqual(
      ["add_deal_product", "add_lead_to_list", "create_list", "remove_deal_product", "remove_lead_from_list"]);
  });
  it("todo item recém-criado do bloco Mensagem é validado sem quebrar", () => {
    for (const type of ENGINE_CONTENT_TYPES) {
      const messages = [{ id: "m", type, ...getDefaultConfigForSubType("content", type) }];
      expect(() => check(node("content", { messages }))).not.toThrow();
    }
    for (const type of Object.keys(CONDITION_REGISTRY)) {
      expect(() => check(node("condition", { rules: [{ id: "r", conditionType: type, parameters: {} }] }))).not.toThrow();
    }
  });
});
