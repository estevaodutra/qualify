// Roda trigger-sequence e execute-message de verdade, com banco e envio simulados.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({ db: {} as Record<string, any[]>, handlers: [] as any[], sent: [] as any[], background: [] as Promise<unknown>[], failExecute: false }));

vi.mock("@supabase/supabase-js", () => {
  const read = (row: Row, column: string) =>
    column.split(/->>?/).reduce((value: any, key) => (value === null || value === undefined ? undefined : value[key]), row);
  const from = (table: string) => {
    const rows = (state.db[table] ||= []);
    const filters: Array<(row: Row) => boolean> = [];
    let op = "select", values: any, max = Infinity, one = false;
    const run = () => {
      if (op === "insert" || op === "upsert") {
        const added = (Array.isArray(values) ? values : [values]).map((v) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...v }));
        for (const row of added) {
          const at = op === "upsert" ? rows.findIndex((r) => r.id === row.id) : -1;
          if (at >= 0) Object.assign(rows[at], row); else rows.push(row);
        }
        return added;
      }
      const found = rows.filter((row) => filters.every((f) => f(row)));
      if (op === "update") found.forEach((row) => Object.assign(row, values));
      if (op === "delete") state.db[table] = rows.filter((row) => !found.includes(row));
      return found.slice(0, max);
    };
    const query: any = new Proxy({}, {
      get: (_t, key: string) => {
        if (key === "then") return (ok: any, fail: any) => Promise.resolve().then(run).then((data) => ({ data: one ? data[0] ?? null : data, error: null })).then(ok, fail);
        return (...args: any[]) => {
          if (["insert", "upsert", "update", "delete"].includes(key)) { op = key; values = args[0]; }
          if (key === "eq") filters.push((r) => read(r, args[0]) === args[1]);
          if (key === "neq") filters.push((r) => read(r, args[0]) !== args[1]);
          if (key === "in") filters.push((r) => args[1].includes(read(r, args[0])));
          if (key === "gte") filters.push((r) => read(r, args[0]) >= args[1]);
          if (key === "lt") filters.push((r) => read(r, args[0]) < args[1]);
          if (key === "limit") max = args[0];
          if (key === "single" || key === "maybeSingle") one = true;
          return query;
        };
      },
    });
    return query;
  };
  return { createClient: () => ({ from, rpc: async () => ({ data: null, error: null }) }) };
});

const GROUP = "120363012345678901";
const OTHER = "120363099999999999";
const TOKEN = "{{data.seller.custom_fields.id_grupo}}";
let trigger: (req: Request) => Promise<Response>;
let execute: (req: Request) => Promise<Response>;

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    env: { get: (k: string) => ({ SUPABASE_URL: "http://qualify", SUPABASE_SERVICE_ROLE_KEY: "chave", WAHA_BASE_URL: "http://waha", WAHA_API_KEY: "x" } as Row)[k] },
    serve: (h: any) => state.handlers.push(h),
  });
  vi.stubGlobal("EdgeRuntime", { waitUntil: (p: Promise<unknown>) => state.background.push(p) });
  vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
    const url = String(input?.url ?? input);
    if (url.endsWith("/functions/v1/execute-message")) {
      if (state.failExecute) return new Response(JSON.stringify({ error: "Motor fora do ar" }), { status: 503 });
      return execute(new Request(url, init));
    }
    state.sent.push({ url, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true, messageId: `m${state.sent.length}` }), { status: 200 });
  });
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  const triggerPath = "../../supabase/functions/trigger-sequence/index.ts";
  const executePath = "../../supabase/functions/execute-message/index.ts";
  await import(/* @vite-ignore */ triggerPath);
  await import(/* @vite-ignore */ executePath);
  [trigger, execute] = state.handlers;
});

/** Fluxo de grupo como o do N8N: nenhum grupo marcado e o destino vem da variável. */
const setup = (blocks: Row[], config: Row = {}, active = true) => {
  state.db = {
    message_sequences: [{ id: "seq", name: "Pedidos", active, group_campaign_id: "seq", user_id: "u", company_id: "c", trigger_type: "webhook", trigger_config: { destinationMode: "groups", instanceIds: ["i1"], ...config } }],
    group_campaigns: [{ id: "seq", name: "Pedidos", user_id: "u", company_id: "c", instance_id: "i1" }],
    instances: [{ id: "i1", name: "Secundário", phone: "5521900000000", provider: "waha", external_instance_id: "s", external_instance_token: "", status: "connected", company_id: "c", user_id: "u" }],
    sequence_nodes: [
      { id: "n0", sequence_id: "seq", node_type: "trigger", node_order: 0, config: { triggers: [{ id: "g", type: "webhook", config: {} }] } },
      ...blocks.map((config, i) => ({ id: `n${i + 1}`, sequence_id: "seq", node_type: config.nodeType || "content", node_order: i + 1, config })),
    ],
    sequence_connections: blocks.map((_, i) => ({ id: `c${i}`, sequence_id: "seq", source_node_id: `n${i}`, target_node_id: `n${i + 1}`, condition_path: i === 0 ? "g" : null })),
  };
};
const block = (customDestination: string, content = "Pedido {{data.id}}") => ({ customDestination, messages: [{ id: "m", type: "message", content }] });
const order = (id: number, id_grupo: unknown) => ({ data: { id, seller: { phone: "5511988887777", custom_fields: { id_grupo } } } });
const call = async (body: unknown, headers: Row = {}) => {
  const response = await trigger(new Request("http://qualify/functions/v1/trigger-sequence/seq", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  await Promise.all(state.background);
  return { status: response.status, body: await response.json() };
};
const targets = () => state.sent.map((s) => s.body?.chatId ?? s.body?.phone ?? s.body?.destination?.jid);
const runs = () => state.db.workflow_executions || [];

describe("webhook do N8N com destino por variável", () => {
  beforeEach(() => { state.sent = []; state.background = []; state.failExecute = false; });

  it.each([GROUP, `${GROUP}@g.us`, `${GROUP}-group`, Number("5511999998888")])("envia para %s mesmo sem o grupo marcado", async (destination) => {
    setup([block(TOKEN)]);
    expect(await call(order(1, destination))).toMatchObject({ status: 200, body: { received: true } });
    expect(targets()).toEqual([typeof destination === "number" ? "5511999998888" : `${GROUP}@g.us`]);
    expect(runs()).toMatchObject([{ status: "success" }]);
  });

  it("ignora os grupos marcados quando o bloco tem destino próprio, sem repetir o envio", async () => {
    setup([block(TOKEN)], { selectedGroupJids: [`${OTHER}@g.us`, "120363088888888888@g.us"] });
    await call(order(1, GROUP));
    expect(targets()).toEqual([`${GROUP}@g.us`]);
  });

  it.each([[null, "não veio preenchido"], ["", "não veio preenchido"], ["null", "chegou vazio"], ["Grupo Vendas", "não é um ID"], ["https://chat.whatsapp.com/AbC", "é um link"]])(
    "destino %s: N8N recebe 200, nada é enviado e o motivo aparece na execução", async (destination, reason) => {
      setup([block(TOKEN)], { selectedGroupJids: [`${OTHER}@g.us`, "120363088888888888@g.us"] });
      expect((await call(order(1, destination))).status).toBe(200);
      expect(state.sent).toEqual([]);
      expect(runs()).toHaveLength(1);
      expect(runs()[0].status).toBe("error");
      expect(runs()[0].error_message).toContain(reason);
    });

  it("cada bloco usa o seu destino e o seguinte volta ao grupo do fluxo", async () => {
    setup([block(OTHER), block("")], { selectedGroupJids: [`${GROUP}@g.us`] });
    await call({ data: { id: 1 } }, { authorization: "Bearer outra" });
    expect(targets()[0]).toBe(`${OTHER}@g.us`);
    expect(runs()[0].status).toBe("success");
  });

  it("bloco sem destino em fluxo sem grupos falha dentro do fluxo", async () => {
    setup([block("")]);
    expect((await call({ data: { id: 1 } })).status).toBe(200);
    expect(state.sent).toEqual([]);
    expect(runs()[0].error_message).toContain("não tem para onde enviar");
  });

  it("dois pedidos seguidos rodam os dois; o mesmo pedido repetido, uma vez", async () => {
    setup([block(TOKEN)]);
    await call(order(1, GROUP));
    await call(order(2, GROUP));
    await call(order(2, GROUP));
    expect(targets()).toHaveLength(2);
    expect(state.db.sequence_executions[0].trigger_context.webhookPayload.body).toEqual(order(1, GROUP));
  });

  it("imagem, espera de 30 s e arquivo: a retomada continua no mesmo destino", async () => {
    setup([{
      customDestination: TOKEN,
      messages: [
        { id: "a", type: "image", url: "{{data.items.0.image_url}}" },
        { id: "b", type: "delay", value: 30, unit: "seconds" },
        { id: "c", type: "document", url: "{{data.shipping_label.download_url}}", filename: "etiqueta.pdf" },
      ],
    }]);
    const body = order(1, GROUP) as Row;
    body.data.items = [{ image_url: "https://cdn.x/foto.jpg" }];
    body.data.shipping_label = { download_url: "https://cdn.x/etiqueta.pdf" };
    await call(body);
    expect(JSON.stringify(state.sent)).toContain("foto.jpg");
    expect(JSON.stringify(state.sent)).not.toContain("etiqueta.pdf");

    const paused = state.db.sequence_executions.find((r) => r.status === "paused")!;
    await execute(new Request("http://qualify", { method: "POST", body: JSON.stringify({
      campaignId: paused.campaign_id, sequenceId: "seq", executionId: paused.id,
      startFromNodeId: paused.current_node_id, startFromNodeIndex: paused.current_node_index, triggerContext: paused.trigger_context,
    }) }));
    expect(JSON.stringify(state.sent[1])).toContain("etiqueta.pdf");
    expect(targets()).toEqual([`${GROUP}@g.us`, `${GROUP}@g.us`]);
    expect(runs()).toMatchObject([{ status: "success" }]);
  });

  it("aceita o item dentro de uma lista", async () => {
    setup([block(TOKEN)]);
    await call([order(1, GROUP)]);
    expect(targets()).toEqual([`${GROUP}@g.us`]);
  });

  it("motor fora do ar ou JSON inválido: 200 para o N8N e falha registrada", async () => {
    setup([block(TOKEN)]);
    state.failExecute = true;
    expect((await call(order(1, GROUP))).status).toBe(200);
    expect((await call("{quebrado")).status).toBe(200);
    expect(runs().map((r) => r.error_message)).toEqual(["Motor fora do ar", "Os dados recebidos não são um JSON válido."]);
  });

  it("só recusa com o fluxo desligado", async () => {
    setup([block(TOKEN)], {}, false);
    expect((await call(order(1, GROUP))).status).toBe(400);
    expect(state.sent).toEqual([]);
  });

  it("chamada interna continua recebendo o erro", async () => {
    setup([block(TOKEN)]);
    state.failExecute = true;
    expect((await call(order(1, GROUP), { authorization: "Bearer chave" })).status).toBe(500);
  });

  it("fluxo que devolve resposta espera terminar", async () => {
    setup([block(TOKEN), { nodeType: "webhook_response", responseMode: "custom_json", customJson: '{"pedido":"ok"}' }]);
    expect((await call(order(1, GROUP))).body).toMatchObject({ pedido: "ok" });
  });
});
