import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ companyId: "c1", replies: [] as any[], workflows: [] as any[], invoke: null as any }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: (...args: any[]) => state.invoke(...args) },
    from: (table: string) => {
      const rows = table === "message_sequences" ? state.workflows : table === "profiles" ? { full_name: "Ana Souza" } : null;
      const query: any = { then: (ok: any, fail: any) => Promise.resolve({ data: rows, error: null }).then(ok, fail) };
      ["select", "eq", "order", "maybeSingle", "single", "limit", "in", "or"].forEach((k) => { query[k] = () => query; });
      return query;
    },
  },
}));
vi.mock("@/contexts/CompanyContext", () => ({ useCompany: () => ({ activeCompanyId: state.companyId }) }));
const user = { id: "u1", email: "ana@loja.com", user_metadata: {} };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user }) }));
vi.mock("@/hooks/useQuickReplies", () => ({
  useQuickReplies: () => ({ quickReplies: state.replies, groups: [], isLoading: false, incrementUsage: async () => {} }),
}));
vi.mock("@/hooks/useGroupFolders", () => ({ useGroupFolders: () => ({ folders: [] }) }));
vi.mock("@/components/chat/executions/LeadExecutionsButton", () => ({ default: () => null }));
vi.mock("@/components/chat/quick-replies/QuickRepliesManagerModal", () => ({ default: () => null }));
vi.mock("@/components/chat/filters/ChatFilterDrawer", () => ({ default: () => null }));
vi.mock("@/components/chat/batch/BatchWorkflowDispatchDialog", () => ({ default: () => null }));
vi.mock("@/components/chat/actions/ConversationActionsMenu", () => ({ default: () => null }));

import ChatComposer from "@/components/chat/ChatComposer";
import InboxList from "@/components/chat/InboxList";
import MessageThread from "@/components/chat/MessageThread";
import { appendCopilotMessage, setCopilotPinned } from "@/lib/chat/copilotSession";
import { DEFAULT_ADVANCED_CHAT_FILTERS } from "@/types/chatFilterTypes";

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const conv = (id: string, extra: any = {}) => ({
  id, company_id: "c1", lead_id: `l-${id}`, contact_phone: "5521964025561", instance_id: "i1", status: "open",
  operator_id: null, unread_count: 0, last_message_preview: "Oi", last_message_at: new Date().toISOString(),
  waiting_since: null, tags: [], created_at: "", updated_at: "",
  lead: { id: `l-${id}`, name: `Cliente ${id}`, phone: "5521964025561", email: null },
  instance: { id: "i1", name: "Mauro", phone: null, provider: "waha", status: "connected" }, ...extra,
}) as any;

beforeEach(() => {
  localStorage.clear();
  state.replies = [];
  state.workflows = [];
  state.invoke = vi.fn(async () => ({ data: {}, error: null }));
  Element.prototype.scrollIntoView = vi.fn();
});

describe("ChatComposer", () => {
  const show = (id: string, onSend: any, qc: QueryClient) => (
    <QueryClientProvider client={qc}>
      <ChatComposer key={id} conversation={conv(id)} leadId={`l-${id}`} onSend={onSend} isSending={false} templates={[]} />
    </QueryClientProvider>
  );
  const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;

  it("o rascunho fica na conversa dele e volta quando a pessoa retorna", () => {
    const qc = client();
    const view = render(show("A", vi.fn(), qc));
    fireEvent.change(field(), { target: { value: "segredo do A" } });
    view.rerender(show("B", vi.fn(), qc));
    expect(field().value).toBe("");
    view.rerender(show("A", vi.fn(), qc));
    expect(field().value).toBe("segredo do A");
  });

  it("depois de enviar, o rascunho não volta", async () => {
    const qc = client();
    const onSend = vi.fn(async () => ({}));
    const view = render(show("C", onSend, qc));
    fireEvent.change(field(), { target: { value: "oi" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(field().value).toBe(""));
    expect(onSend).toHaveBeenCalledTimes(1);
    view.rerender(show("D", onSend, qc));
    view.rerender(show("C", onSend, qc));
    expect(field().value).toBe("");
  });

  it("se o envio falha, o texto continua no campo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSend = vi.fn(async () => { throw new Error("falhou"); });
    render(show("E", onSend, client()));
    fireEvent.change(field(), { target: { value: "importante" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(field().value).toBe("importante");
  });

  it("'1/2' + Enter envia a mensagem e não dispara o fluxo; '/2' continua funcionando", async () => {
    state.workflows = [{ id: "w2", name: "Fluxo 2", description: "" }];
    const onSend = vi.fn(async () => ({}));
    render(show("F", onSend, client()));
    await waitFor(() => {
      fireEvent.change(field(), { target: { value: "" } });
      fireEvent.change(field(), { target: { value: "/2" } });
      expect(screen.getByText("Fluxo 2")).toBeTruthy();
    });
    fireEvent.change(field(), { target: { value: "metade 1/2" } });
    expect(screen.queryByText("Fluxo 2")).toBeNull();
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("metade 1/2", false, undefined, undefined));
    expect(state.invoke).not.toHaveBeenCalled();

    await waitFor(() => expect(field().value).toBe(""));
    fireEvent.change(field(), { target: { value: "/2" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(state.invoke).toHaveBeenCalledTimes(1));
  });

  it("resposta rápida pela barra usa o nome do atendente, não o e-mail", async () => {
    state.replies = [{ id: "r1", name: "Oi", shortcut: "oi", active: true, content_type: "text", content_json: { content: { text: "Sou {{operator.name}}" } } }];
    render(show("G", vi.fn(), client()));
    await waitFor(() => {
      fireEvent.change(field(), { target: { value: "/oi" } });
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(field().value).toBe("Sou Ana Souza");
    });
  });

  it("não envia código de variável para o cliente", () => {
    const onSend = vi.fn();
    render(show("H", onSend, client()));
    fireEvent.change(field(), { target: { value: "Oi {{lead.empresa}}" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("InboxList", () => {
  const show = (conversations: any[], filters: any = DEFAULT_ADVANCED_CHAT_FILTERS, extra: any = {}) => render(
    <QueryClientProvider client={client()}>
      <InboxList
        conversations={conversations} selectedId={null} onSelect={vi.fn()} operators={[{ id: "o1", name: "Bia Lima" }]}
        filters={filters} setFilters={vi.fn()} fetchNextPage={vi.fn()} hasNextPage={false} isFetchingNextPage={false}
        onNewConversation={vi.fn()} {...extra}
      />
    </QueryClientProvider>,
  );

  it("o Copiloto não fica fixo: só aparece com conversa recente ou se for fixado", () => {
    show([conv("A")]).unmount();
    show([conv("A")]);
    expect(screen.queryByText("Copiloto IA")).toBeNull();
    expect(screen.queryByText("Fixadas")).toBeNull();
  });

  it("com conversa, entra pela ordem; fixado, sobe para o topo", () => {
    appendCopilotMessage("c1", "u1", { text: "Ideia de **reel**" }, { now: Date.now() - 3600_000 });
    const list = [conv("Novo"), conv("Antigo", { last_message_at: new Date(Date.now() - 7200_000).toISOString() })];
    const order = () => screen.getAllByText(/^(Cliente .*|Copiloto IA)$/).map((e) => e.textContent);
    const view = show(list);
    expect(order()).toEqual(["Cliente Novo", "Copiloto IA", "Cliente Antigo"]);
    view.unmount();
    setCopilotPinned("c1", "u1", true);
    show(list);
    expect(order()[0]).toBe("Copiloto IA");
  });

  it("mostra a situação real: conexão, atendente, espera, horário e resolvida", () => {
    show([
      conv("A", { operator_id: "o1", waiting_since: new Date(Date.now() - 2 * 3600_000).toISOString(), last_message_preview: "[audio/ogg; codecs=opus]" }),
      conv("B", { status: "resolved", instance: { id: "i2", name: "Loja", status: "disconnected" } }),
    ]);
    expect(screen.queryByText("Pendente")).toBeNull();
    expect(screen.queryByText("Aberto")).toBeNull();
    expect(screen.getByText("🎤 Áudio")).toBeTruthy();
    expect(screen.getByText("2h")).toBeTruthy();
    expect(screen.getByText("Bia")).toBeTruthy();
    expect(screen.getByText("Resolvida")).toBeTruthy();
    expect(screen.getByTitle("Loja: desconectada")).toBeTruthy();
    expect(screen.getByTitle("Mauro: conectada")).toBeTruthy();
  });

  it("busca por telefone sem resultado oferece começar a conversa", () => {
    const onNewConversation = vi.fn();
    show([], { ...DEFAULT_ADVANCED_CHAT_FILTERS, search: "(21) 96402-5561" }, { onNewConversation });
    fireEvent.click(screen.getByText(/Conversar com/));
    expect(onNewConversation).toHaveBeenCalledWith("(21) 96402-5561");
  });
});

describe("MessageThread", () => {
  it("mensagem que falhou pode ser reenviada", async () => {
    const onResend = vi.fn(async () => {});
    const failed = {
      id: "m1", conversation_id: "A", sender_type: "operator", sender_id: "u1", message_type: "text", body: "Oi",
      media_url: null, media_type: null, status: "failed", is_internal: false, zaap_id: null, message_id: null,
      created_at: new Date().toISOString(),
    } as any;
    const { MemoryRouter } = await import("react-router-dom");
    render(
      <MemoryRouter>
        <QueryClientProvider client={client()}>
          <MessageThread conversation={conv("A")} messages={[failed]} isLoading={false} onResend={onResend} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText("Hoje")).toBeTruthy();
    fireEvent.click(screen.getByText("Enviar de novo"));
    await waitFor(() => expect(onResend).toHaveBeenCalledWith(failed));
  });
});
