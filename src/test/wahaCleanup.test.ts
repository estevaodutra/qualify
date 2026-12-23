// Roda connect-instance e a limpeza de hora em hora de verdade, com banco e WAHA simulados.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  db: {} as Record<string, any[]>,
  handlers: [] as any[],
  waha: new Map<string, { status: string; config?: any; me?: any }>(),
  calls: [] as string[],
  deleteFails: false,
  onList: null as null | (() => void),
}));

vi.mock("@supabase/supabase-js", () => {
  const from = (table: string) => {
    const rows = (state.db[table] ||= []);
    const filters: Array<(r: any) => boolean> = [];
    let op = "select", values: any, one = false;
    const run = () => {
      if (op === "insert") { rows.push(values); return [values]; }
      const found = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") found.forEach((r) => Object.assign(r, values));
      return found.map((r) => ({ ...r }));
    };
    const query: any = new Proxy({}, {
      get: (_t, key: string) => {
        if (key === "then") return (ok: any, fail: any) => Promise.resolve().then(run).then((d) => ({ data: one ? d[0] ?? null : d, error: null })).then(ok, fail);
        return (...args: any[]) => {
          if (key === "insert" || key === "update") { op = key; values = args[0]; }
          if (key === "eq") filters.push((r) => r[args[0]] === args[1]);
          if (key === "is") filters.push((r) => (r[args[0]] ?? null) === args[1]);
          if (key === "in") filters.push((r) => args[1].includes(r[args[0]]));
          if (key === "single" || key === "maybeSingle") one = true;
          return query;
        };
      },
    });
    return query;
  };
  return { createClient: () => ({ from, auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) } }) };
});

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

/** WAHA (e n8n) de mentira: guarda as sessões e anota as chamadas. */
async function fakeFetch(input: any, init: any = {}) {
  const url = new URL(String(input));
  const method = init.method || "GET";
  if (url.host !== "waha") { state.calls.push(`n8n ${JSON.parse(init.body).action} ${JSON.parse(init.body).instance_id}`); return reply({ instance: { id: "session_nova" }, code: "abc" }); }
  state.calls.push(`${method} ${url.pathname}`);
  if (url.pathname === "/api/sessions" && method === "GET") {
    const list = [...state.waha].map(([name, s]) => ({ name, ...s }));
    state.onList?.();
    return reply(list);
  }
  if (url.pathname === "/api/sessions") {
    const body = JSON.parse(init.body);
    state.waha.set(body.name, { status: "STOPPED", config: body.config });
    return reply(body, 201);
  }
  if (url.pathname.endsWith("/auth/qr")) return reply({ mimetype: "image/png", data: "QR" });
  const [, name, action] = url.pathname.match(/^\/api\/sessions\/([^/]+)\/?(\w*)$/)!;
  const session = state.waha.get(name);
  if (!session) return reply({}, 404);
  if (method === "DELETE") { if (state.deleteFails) return reply({}, 401); 
    // Como no WAHA real: a sessão ativa grava os arquivos de volta e reaparece vazia, parada.
    if (session.status === "STOPPED") state.waha.delete(name); else state.waha.set(name, { status: "STOPPED" });
    return reply({});
  }
  if (action === "logout") throw new Error("logout reinicia a sessão: não usar");
  if (action === "start") session.status = "SCAN_QR_CODE";
  return reply({ name, ...session });
}

let connect: (req: Request) => Promise<Response>;
let sweep: (supabase: any, wait?: number) => Promise<any>;
let cleanup: any;
let onConnection: any;
let supabase: any;
const call = (method: string, renew = false) =>
  connect(new Request("http://q", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify({ instanceId: "i1", method, renew }) }));
const inst = () => state.db.instances[0];

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    env: { get: (k: string) => ({ SUPABASE_URL: "http://q", SUPABASE_SERVICE_ROLE_KEY: "k", WAHA_BASE_URL: "http://waha" } as Row)[k] },
    serve: (h: any) => state.handlers.push(h),
  });
  vi.stubGlobal("fetch", fakeFetch);
  const realTimeout = setTimeout;
  vi.stubGlobal("setTimeout", (fn: any, ms?: number) => realTimeout(fn, ms && ms > 20000 ? ms : 0));
  // @ts-ignore função do Deno
  await import("../../supabase/functions/connect-instance/index.ts");
  connect = state.handlers[0];
  // @ts-ignore função do Deno
  cleanup = await import("../../supabase/functions/_shared/waha-cleanup.ts");
  sweep = cleanup.cleanupFailedSessions;
  // @ts-ignore função do Deno
  onConnection = (await import("../../supabase/functions/webhook-inbound/controllers/ConnectionController.ts")).processConnectionEvent;
  supabase = (await import("@supabase/supabase-js")).createClient("http://q", "k");
});

beforeEach(() => {
  state.db = { instances: [{ id: "i1", name: "Loja", user_id: "u1", transport: "direct", inbound_transport: "n8n", status: "connected", external_instance_id: "antiga" }] };
  state.waha.clear();
  state.calls.length = 0;
  state.deleteFails = false;
  state.onList = null;
});

describe("conectar", () => {
  it.each(["FAILED", "STOPPED", "SCAN_QR_CODE", "STARTING"])("sessão em %s é apagada e nasce uma nova", async (status) => {
    state.waha.set("antiga", { status });
    expect((await call("qr")).status).toBe(200);
    expect(state.waha.has("antiga")).toBe(false);
    expect([...state.waha.keys()]).toEqual([inst().external_instance_id]);
    expect(inst().external_instance_id).toMatch(/^session_\d+_[0-9a-f]{8}$/);
    expect(state.calls.some((c) => c.endsWith("/restart"))).toBe(false);
  });

  it("renovar o QR usa a mesma sessão, sem criar outra", async () => {
    inst().external_instance_id = null;
    await call("qr");
    const first = inst().external_instance_id;
    await call("qr", true);
    expect(inst().external_instance_id).toBe(first);
    expect(state.waha.size).toBe(1);
  });

  it("abrir a conexão de novo nunca reaproveita a sessão da tentativa anterior", async () => {
    inst().external_instance_id = null;
    await call("qr");
    const first = inst().external_instance_id;
    await call("qr");
    expect(inst().external_instance_id).not.toBe(first);
    expect([...state.waha.keys()]).toEqual([inst().external_instance_id]);
  });

  it("sessão que já está conectada não é derrubada: o CRM é que é corrigido", async () => {
    inst().status = "disconnected";
    state.waha.set("antiga", { status: "WORKING" });
    expect((await (await call("qr")).json()).connected).toBe(true);
    expect(inst()).toMatchObject({ status: "connected", external_instance_id: "antiga" });
  });

  it("via n8n, renovar o QR não deixa a sessão anterior para trás", async () => {
    inst().transport = "n8n";
    state.waha.set("antiga", { status: "SCAN_QR_CODE" });
    await call("qr", true);
    await vi.waitFor(() => expect(state.waha.has("antiga")).toBe(false));
    expect(inst().external_instance_id).toBe("session_nova");
  });

  it("sem nenhuma sessão para copiar os webhooks, a nova manda os eventos para a Qualify", async () => {
    inst().external_instance_id = null;
    await call("qr");
    expect([...state.waha.values()][0].config.webhooks[0].url).toContain("/functions/v1/waha-webhook");
  });

  it("instância via n8n: apaga a que falhou e pede ao n8n uma nova", async () => {
    inst().transport = "n8n";
    state.waha.set("antiga", { status: "FAILED" });
    await call("qr");
    expect(state.waha.size).toBe(0);
    expect(state.calls).toContain("n8n instance.qrcode i1");
    expect(inst().external_instance_id).toBe("session_nova");
  });
});

describe("desconectar", () => {
  it.each(["direct", "n8n"])("apaga a sessão no WAHA (%s) e mantém a instância", async (transport) => {
    inst().transport = transport;
    state.waha.set("antiga", { status: "WORKING" });
    expect((await call("disconnect")).status).toBe(200);
    expect(state.waha.size).toBe(0);
    expect(inst()).toMatchObject({ name: "Loja", status: "disconnected", external_instance_id: null });
  });

  it("se o WAHA não apagar, avisa e mantém o vínculo", async () => {
    state.waha.set("antiga", { status: "WORKING" });
    state.deleteFails = true;
    expect((await call("disconnect")).status).toBe(502);
    expect(inst().external_instance_id).toBe("antiga");
  });
});

describe("limpeza de hora em hora", () => {
  it("apaga as com falha e as paradas vazias, e desvincula; parada com conta fica", async () => {
    for (const [n, status] of [["antiga", "FAILED"], ["orfa", "FAILED"], ["ok", "WORKING"], ["qr", "SCAN_QR_CODE"], ["vazia", "STOPPED"]]) state.waha.set(n, { status });
    state.waha.set("pausada", { status: "STOPPED", me: { id: "5511@c.us" } });
    expect(await sweep(supabase, 0)).toEqual({ found: 3, deleted: 3, errors: 0, pending: 0 });
    expect([...state.waha.keys()]).toEqual(["ok", "qr", "pausada"]);
    expect(inst()).toMatchObject({ status: "disconnected", external_instance_id: null });
  });

  it("não apaga a sessão que se recuperou entre as duas conferências", async () => {
    state.waha.set("antiga", { status: "FAILED" });
    state.onList = () => { state.waha.get("antiga")!.status = "WORKING"; };
    expect((await sweep(supabase, 0)).deleted).toBe(0);
    expect(inst().external_instance_id).toBe("antiga");
  });

  it("se não conseguir apagar, mantém o vínculo para a próxima hora", async () => {
    state.waha.set("antiga", { status: "FAILED" });
    state.deleteFails = true;
    expect(await sweep(supabase, 0)).toMatchObject({ deleted: 0, errors: 1 });
    expect(inst().external_instance_id).toBe("antiga");
  });
});

describe("desconectado falso", () => {
  const event = (status: string) => onConnection(supabase, inst(), { eventType: "connection_status" }, {}, { status });

  it("aviso de queda atrasado não derruba uma sessão conectada", async () => {
    state.waha.set("antiga", { status: "WORKING" });
    await event("FAILED");
    expect(inst().status).toBe("connected");
  });

  it("sessão reiniciando mantém o status", async () => {
    state.waha.set("antiga", { status: "STARTING" });
    await event("STOPPED");
    expect(inst().status).toBe("connected");
  });

  it("queda de verdade marca como desconectada", async () => {
    state.waha.set("antiga", { status: "FAILED" });
    await event("FAILED");
    expect(inst().status).toBe("disconnected");
  });

  it("sessão conectada sem vínculo volta para a instância que a usava", async () => {
    Object.assign(inst(), { status: "disconnected", external_instance_id: null });
    state.db.instance_connection_logs = [{ instance_id: "i1", external_instance_id: "viva" }];
    state.waha.set("viva", { status: "WORKING", me: { id: "5511999@c.us" } });
    state.waha.set("desconhecida", { status: "WORKING", me: { id: "5522@c.us" } });
    expect(await cleanup.relinkLiveSessions(supabase)).toBe(1);
    expect(inst()).toMatchObject({ status: "connected", external_instance_id: "viva", phone: "5511999" });
  });
});
