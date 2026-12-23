import { beforeEach, describe, expect, it } from "vitest";
import {
  applyPill, findUnresolvedVariables, formatDayLabel, formatPhone, formatPreview, getActivePill,
  getSlashQuery, hidesResolved, normalizePhoneInput, normalizeSearchTerm, phoneVariants, replaceSlashCommand,
} from "@/lib/chat/chatHelpers";
import {
  appendCopilotMessage, clearCopilotSession, COPILOT_TTL_MS, loadCopilotSession,
} from "@/lib/chat/copilotSession";
import { DEFAULT_ADVANCED_CHAT_FILTERS } from "@/types/chatFilterTypes";

describe("comando por barra", () => {
  it("abre no começo ou depois de espaço", () => {
    expect(getSlashQuery("/")).toBe("");
    expect(getSlashQuery("/Bem")).toBe("bem");
    expect(getSlashQuery("oi /cat")).toBe("cat");
    expect(getSlashQuery("oi\n/cat")).toBe("cat");
  });
  it("não abre no meio de palavra, fração ou link", () => {
    for (const text of ["e/ou", "1/2", "https://site.com", "https://site.com/fluxo", "24/12"]) {
      expect(getSlashQuery(text)).toBeNull();
    }
  });
  it("troca só o comando e respeita valores com cifrão", () => {
    expect(replaceSlashCommand("oi /preco", "Custa R$100 ou $1 e $&")).toBe("oi Custa R$100 ou $1 e $&");
  });
  it("aponta variáveis sem valor", () => {
    expect(findUnresolvedVariables("Oi {{lead.name}}, sou {{ operator.name }}")).toEqual(["{{lead.name}}", "{{ operator.name }}"]);
    expect(findUnresolvedVariables("Oi Ana")).toEqual([]);
  });
});

describe("prévia da mensagem", () => {
  it.each([
    ["[audio/ogg; codecs=opus]", "🎤 Áudio"],
    ["[image]", "📷 Foto"],
    ["[ptv]", "🎥 Vídeo recado"],
    ["[application/pdf]", "📄 Documento"],
    ["[Mídia]", "📎 Mídia"],
    ["[Nota Interna] ligar amanhã", "📝 Nota: ligar amanhã"],
    ["⚠️ [Falha] [audio]", "⚠️ Não enviada: 🎤 Áudio"],
    ["42EB5F32426102AD4C6814DC6BDC0F31_la", "📎 Arquivo"],
    ["42EB5F32426102AD4C6814DC6BDC0F31.jpg", "📷 Foto"],
    ["Amanhã minha filha", "Amanhã minha filha"],
    ["[promoção] veja", "[promoção] veja"],
    ["12345678901234567890", "12345678901234567890"],
  ])("%s → %s", (raw, expected) => expect(formatPreview(raw)).toBe(expected));
});

describe("telefone e busca", () => {
  it("formata e normaliza", () => {
    expect(formatPhone("5521964025561")).toBe("+55 (21) 96402-5561");
    expect(formatPhone("552132345678")).toBe("+55 (21) 3234-5678");
    expect(formatPhone("120363@g.us")).toBe("120363@g.us");
    expect(normalizePhoneInput("(21) 96402-5561")).toBe("5521964025561");
    expect(normalizePhoneInput("+1 415 555 0100")).toBe("14155550100");
    expect(normalizePhoneInput("96402")).toBeNull();
  });
  it("acha o mesmo celular com e sem o 9", () => {
    expect(phoneVariants("5521964025561")).toEqual(expect.arrayContaining(["5521964025561", "552164025561", "21964025561"]));
  });
  it("a busca aceita telefone formatado e não quebra com vírgula ou parênteses", () => {
    expect(normalizeSearchTerm("(21) 96402-5561")).toBe("21964025561");
    expect(normalizeSearchTerm("Silva, João (loja)")).toBe("Silva João loja");
    expect(normalizeSearchTerm("%,()")).toBe("");
  });
  it("mostra Hoje e Ontem, inclusive na virada do mês", () => {
    const now = new Date(2026, 2, 1, 0, 30);
    expect(formatDayLabel(new Date(2026, 2, 1, 0, 5).toISOString(), now)).toBe("Hoje");
    expect(formatDayLabel(new Date(2026, 1, 28, 23, 50).toISOString(), now)).toBe("Ontem");
  });
});

describe("filtros rápidos", () => {
  it("o botão marcado acompanha os filtros e preserva os do painel", () => {
    const base = { ...DEFAULT_ADVANCED_CHAT_FILTERS, instanceIds: ["i1"] };
    for (const pill of ["unread", "waiting", "favorites", "groups", "resolved", "all"] as const) {
      const next = applyPill(base, pill);
      expect(getActivePill(next)).toBe(pill);
      expect(next.instanceIds).toEqual(["i1"]);
    }
    expect(applyPill(applyPill(base, "resolved"), "all").statuses).toEqual([]);
  });
  it("resolvidas somem da caixa de entrada, mas não da busca nem do filtro", () => {
    expect(hidesResolved(DEFAULT_ADVANCED_CHAT_FILTERS)).toBe(true);
    expect(hidesResolved({ ...DEFAULT_ADVANCED_CHAT_FILTERS, search: "ana" })).toBe(false);
    expect(hidesResolved(applyPill(DEFAULT_ADVANCED_CHAT_FILTERS, "resolved"))).toBe(false);
  });
});

describe("Copiloto", () => {
  beforeEach(() => localStorage.clear());

  it("guarda a conversa e zera 24h depois da primeira mensagem", () => {
    appendCopilotMessage("c1", "u1", { text: "a" }, { now: 1000 });
    appendCopilotMessage("c1", "u1", { text: "b" }, { now: 1000 + COPILOT_TTL_MS - 1 });
    expect(loadCopilotSession("c1", "u1", 1000 + COPILOT_TTL_MS - 1)?.messages).toHaveLength(2);
    expect(loadCopilotSession("c1", "u1", 1000 + COPILOT_TTL_MS)).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it("separa por empresa e por usuário", () => {
    appendCopilotMessage("c1", "u1", { text: "a" });
    expect(loadCopilotSession("c2", "u1")).toBeNull();
    expect(loadCopilotSession("c1", "u2")).toBeNull();
  });
  it("resposta que chega depois de limpar não traz a conversa de volta", () => {
    const startedAt = appendCopilotMessage("c1", "u1", { text: "pergunta" }, { now: Date.now() - 50 })!;
    clearCopilotSession("c1", "u1");
    appendCopilotMessage("c1", "u1", { text: "resposta" }, { onlyIfStartedAt: startedAt });
    expect(loadCopilotSession("c1", "u1")).toBeNull();
  });
});
