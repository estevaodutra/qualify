import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOP_NAV_ITEMS, APP_SUB_ITEMS, BOTTOM_NAV_ITEMS } from "@/config/navigationConfig";

// Criafy foi desativada (dez/2026): não pode aparecer no menu nem ter rota de tela própria.
describe("Criafy desativada", () => {
  it("não aparece em nenhum item do menu", () => {
    const all = [...TOP_NAV_ITEMS, ...APP_SUB_ITEMS, ...BOTTOM_NAV_ITEMS];
    expect(all.some((i) => i.id === "criafy" || i.url.startsWith("/criafy"))).toBe(false);
  });

  it("mantém Sprint, Quiz, Prospecção e Agendamentos no menu", () => {
    const ids = APP_SUB_ITEMS.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(["sprint", "quiz", "prospeccao", "agendamentos"]));
  });

  it("rotas da Criafy só redirecionam (exceto o briefing público do Sprint OS)", () => {
    const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    const criafyRoutes = app.split("\n").filter((l) => /path="\/(criafy|manual-da-marca|integrations\/instagram)/.test(l));
    expect(criafyRoutes.length).toBeGreaterThan(0);
    for (const line of criafyRoutes) {
      const isPublicBriefing = line.includes("/criafy/briefing/:token");
      expect(isPublicBriefing || line.includes("<Navigate to=\"/\"")).toBe(true);
    }
    expect(app).not.toMatch(/<CriafyHub|<AccountStrategyPage|<ConnectSupoClip/);
  });
});
