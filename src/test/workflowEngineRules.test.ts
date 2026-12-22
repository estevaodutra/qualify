import { describe, expect, it } from "vitest";
import {
  blankUnresolvedVariables, buildWorkflowVariables, coerceColumnValue, conditionConnection, contentProblem, lookupVariable,
  nextConnection, normalizeContentForSend, parseFlexibleDate, parseFlexibleNumber, replaceDeep, replaceTokens, resolveMappingDestination,
} from "../../supabase/functions/_shared/workflow-rules.ts";
import { applyTransform, runCrmAction, runFieldMapping, samePhone } from "../../supabase/functions/_shared/workflow-crm.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/** Banco em memória com o pedaço da API do Supabase que o motor usa. */
function fakeDb(tables: Record<string, Row[]>, failOn: Record<string, string> = {}) {
  let nextId = 1;
  const from = (name: string) => {
    const rows = (tables[name] ||= []);
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let values: Row = {};
    let max = Infinity;
    const run = () => {
      const failure = failOn[`${name}.${op}`];
      if (failure) return { data: null, error: { message: failure } };
      if (op === "insert") {
        const created = { id: `new-${nextId++}`, ...values };
        rows.push(created);
        return { data: [created], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r))).slice(0, max);
      if (op === "update") hit.forEach((r) => Object.assign(r, values));
      if (op === "delete") tables[name] = rows.filter((r) => !hit.includes(r));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const one = async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      insert: (v: Row) => { op = "insert"; values = v; return q; },
      update: (v: Row) => { op = "update"; values = v; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      ilike: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "").endsWith(v.replace(/%/g, ""))); return q; },
      order: () => q,
      limit: (n: number) => { max = n; return q; },
      maybeSingle: one,
      single: one,
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { from, tables };
}

const LEAD = "11111111-1111-4111-8111-111111111111";
const setup = (extra: Record<string, Row[]> = {}, failOn = {}) =>
  fakeDb({ leads: [{ id: LEAD, company_id: "c", name: "Ana", phone: "5511999998888", tags: ["A"], custom_fields: { x: "1" } }], ...extra }, failOn);
const target = { companyId: "c", leadId: LEAD, phone: "5511999998888" };
const same = (t: string) => t;

describe("variáveis", () => {
  const vars = buildWorkflowVariables({ lead: { name: "Ana Souza", phone: "5511999998888", custom_fields: { Cidade_Natal: "Santos" } }, now: new Date("2026-12-21T15:00:00Z") });
  const fill = (text: string, ctx = {}) => blankUnresolvedVariables(replaceTokens(text, (k) => lookupVariable(k, ctx, vars)));
  it("aceita as formas de escrever que a tela oferece", () => {
    expect(fill("{{name}}|{nome}|{{lead.name}}|{primeiro_nome}|{{cidade_natal}}")).toBe("Ana Souza|Ana Souza|Ana Souza|Ana|Santos");
  });
  it("a resposta da execução vale mais que o cadastro", () => {
    expect(fill("{{name}} {{userResponse}}", { respondentName: "Bia", userResponse: "sim" })).toBe("Bia sim");
  });
  it("variável conhecida sem valor sai em branco; texto entre chaves fica", () => {
    expect(fill("Negócio: {{deal_title}}.")).toBe("Negócio: .");
    expect(fill('{ "a": 1 }')).toBe('{ "a": 1 }');
  });
  it("não troca o id da opção, que liga a opção à saída", () => {
    expect(replaceDeep({ id: "{{name}}", label: "{{name}}" }, () => "Ana")).toEqual({ id: "{{name}}", label: "Ana" });
  });
});

describe("caminhos", () => {
  const c = (target_node_id: string, condition_path: string | null) => ({ source_node_id: "n", target_node_id, condition_path });
  it("o próximo passo nunca é a saída de erro ou de tempo esgotado", () => {
    expect(nextConnection([c("e", "error"), c("t", "timeout")], "n")).toBeUndefined();
    expect(nextConnection([c("e", "error"), c("ok", null)], "n")?.target_node_id).toBe("ok");
  });
  it("segue a regra que bateu, não a primeira", () => {
    const conns = [c("um", "yes"), c("dois", "r2"), c("nada", "fallback")];
    expect(conditionConnection(conns, "n", { matched: true, branch: "r2", ruleCount: 2 })?.target_node_id).toBe("dois");
    expect(conditionConnection(conns, "n", { matched: true, branch: "r3", ruleCount: 3 })).toBeUndefined();
    expect(conditionConnection(conns, "n", { matched: false, branch: "fallback", ruleCount: 2 })?.target_node_id).toBe("nada");
  });
});

describe("itens da mensagem", () => {
  it("traduz os campos da tela para os do envio", () => {
    expect(normalizeContentForSend("contact", { fullName: "Ana", phone: "+55 11 99999-8888" }).config).toMatchObject({ contactName: "Ana", contactPhone: "5511999998888" });
    expect(normalizeContentForSend("location", { name: "Loja", latitude: "-23,5", longitude: "-46.6" }).config).toMatchObject({ title: "Loja", latitude: -23.5, longitude: -46.6 });
    expect(normalizeContentForSend("dynamic_url", { url: "https://x.com/a/foto.PNG?v=1" }).type).toBe("image");
    expect(normalizeContentForSend("dynamic_url", { url: "https://x.com/boleto.pdf" })).toMatchObject({ type: "document", config: { filename: "boleto.pdf", extension: "pdf" } });
  });
  it("lista vira menu numerado com o texto e as opções", () => {
    const { type, config } = normalizeContentForSend("list", { title: "Menu", body: "Escolha:", sections: [{ title: "A", rows: [{ title: "Um" }, { title: "" }] }, { title: "B", rows: [{ title: "Dois", description: "d" }] }] });
    expect(type).toBe("message");
    expect(config.content).toBe("*Menu*\nEscolha:\n\n*A*\n1. Um\n\n*B*\n2. Dois - d");
  });
  it("aponta o que falta", () => {
    expect(contentProblem("buttons", { text: "x", buttons: [{ label: "Site", type: "URL" }] })).toContain("endereço");
    expect(contentProblem("location", { latitude: "123", longitude: "0" })).toContain("inválida");
    expect(contentProblem("contact", { fullName: "Ana", phone: "{{phone}}" })).toBeNull();
  });
});

describe("conversões e destinos", () => {
  it("números e datas brasileiros", () => {
    expect(["1.500,90", "1500.90", "1.500", "R$ 20", "abc"].map(parseFlexibleNumber)).toEqual([1500.9, 1500.9, 1500, 20, null]);
    expect(["25/12/2026", "2026-12-25T10:00", "31/02/2026"].map(parseFlexibleDate)).toEqual(["2026-12-25", "2026-12-25", null]);
    expect(coerceColumnValue("status", "Ganho")).toEqual({ ok: true, value: "won" });
    expect(coerceColumnValue("stage_id", "Proposta").ok).toBe(false);
  });
  it("destinos", () => {
    expect(resolveMappingDestination("lead.company")).toEqual({ kind: "lead", column: "company_name" });
    expect(resolveMappingDestination("custom.lead.cpf_mae")).toEqual({ kind: "lead_custom", key: "cpf_mae" });
    expect(resolveMappingDestination("product.sku")).toBeNull();
    expect(resolveMappingDestination("system.now")).toBeNull();
  });
  it("transformações e telefone", () => {
    expect(applyTransform("joão da silva", "capitalize")).toBe("João Da Silva");
    expect(samePhone("5511999998888", "1199998888")).toBe(true);
    expect(samePhone("5511999998888", "5521999998888")).toBe(false);
  });
});

describe("ações de CRM", () => {
  it("cria o lead uma vez só e soma as tags", async () => {
    const db = setup();
    const r = await runCrmAction(db, "create_lead", { phone: "5511999998888", tags: ["B"] }, { companyId: "c" }, same);
    expect(r.status).toBe("success");
    expect(db.tables.leads).toHaveLength(1);
    expect(db.tables.leads[0].tags).toEqual(["A", "B"]);
  });
  it("não mexe em lead de outra empresa", async () => {
    const db = setup();
    const r = await runCrmAction(db, "add_lead_tags", { tags: ["B"] }, { ...target, companyId: "outra" }, same);
    expect(r.status).toBe("error");
    expect(db.tables.leads[0].tags).toEqual(["A"]);
  });
  it("cria o negócio e avisa os fluxos da etapa", async () => {
    const db = setup({ deals: [] });
    const r = await runCrmAction(db, "create_deal", { pipelineId: "p", stageId: "s", value: "1.500,00" }, target, same);
    expect(r).toMatchObject({ status: "success", dealEvents: [{ pipelineId: "p", stageId: "s" }] });
    expect(db.tables.deals[0]).toMatchObject({ value: 1500, title: "Negócio - Ana", status: "open" });
  });
  it("erro do banco vira erro do bloco", async () => {
    const r = await runCrmAction(setup({ deals: [] }, { "deals.insert": "violação" }), "create_deal", { pipelineId: "p", stageId: "s" }, target, same);
    expect(r).toMatchObject({ status: "error" });
    expect(r.message).toContain("violação");
  });
  it("excluir negócio exige confirmação e poupa os fechados", async () => {
    const db = setup({ deals: [{ id: "a", company_id: "c", lead_id: LEAD, status: "open" }, { id: "b", company_id: "c", lead_id: LEAD, status: "won" }] });
    expect((await runCrmAction(db, "delete_deal", {}, target, same)).status).toBe("error");
    expect(db.tables.deals).toHaveLength(2);
    expect((await runCrmAction(db, "delete_deal", { confirmed: true }, target, same)).status).toBe("success");
    expect(db.tables.deals.map((d) => d.id)).toEqual(["b"]);
  });
});

describe("mapeamento de campos", () => {
  const map = (db: ReturnType<typeof setup>, mappings: Row[], values: Row = {}, context: Row = {}) =>
    runFieldMapping(db, mappings, target, context, (s) => replaceTokens(s, (k) => values[k]));
  it("grava coluna, campo adicional e tag, mantendo o resto", async () => {
    const db = setup();
    const ctx: Row = {};
    const r = await map(db, [
      { source: "{{empresa}}", targetField: "lead.company" },
      { source: "Santos", targetField: "custom.lead.cidade" },
      { source: "B, C", targetField: "lead.tags" },
    ], { empresa: "Acme" }, ctx);
    expect(r.status).toBe("success");
    expect(db.tables.leads[0]).toMatchObject({ company_name: "Acme", custom_fields: { x: "1", cidade: "Santos" }, tags: ["A", "B", "C"] });
    expect(ctx.customFields.cidade).toBe("Santos");
  });
  it("variável sem valor não apaga o cadastro", async () => {
    const db = setup();
    await map(db, [{ source: "{{vazio}}", targetField: "lead.name" }]);
    expect(db.tables.leads[0].name).toBe("Ana");
  });
  it("destino impossível, valor inválido e falha do banco são erro", async () => {
    expect((await map(setup(), [{ source: "x", targetField: "product.sku" }])).status).toBe("error");
    expect((await map(setup({ deals: [] }), [{ source: "abc", targetField: "deal.value" }])).status).toBe("error");
    expect((await map(setup({}, { "leads.update": "negado" }), [{ source: "x", targetField: "lead.name" }])).message).toContain("negado");
  });
});
