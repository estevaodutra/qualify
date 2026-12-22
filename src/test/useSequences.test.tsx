import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ table: string; op: string; value: any }> = [];
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: (table: string) => {
      let single = false;
      const query: any = {
        single: () => { single = true; return query; },
        then: (ok: any, fail: any) => Promise.resolve({ data: single ? { id: "s1", name: "Fluxo" } : [], error: null }).then(ok, fail),
      };
      ["select", "eq", "order"].forEach((k) => { query[k] = () => query; });
      ["insert", "update", "delete"].forEach((op) => { query[op] = (value: any) => { calls.push({ table, op, value }); return query; }; });
      return query;
    },
  },
}));
vi.mock("@/contexts/CompanyContext", () => ({ useCompany: () => ({ activeCompanyId: "c1" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { useSaveSequenceVersion, useSequences } from "@/hooks/useSequences";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe("useSequences", () => {
  beforeEach(() => { calls.length = 0; });

  it("cria, altera, duplica e exclui fluxos da campanha", async () => {
    const { result } = renderHook(() => useSequences("camp1"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.createSequence({ name: "Novo", triggerType: "manual" });
      await result.current.updateSequence({ id: "s1", updates: { active: false } });
      await result.current.duplicateSequence("s1");
      await result.current.deleteSequence("s1");
    });
    const inserted = calls.filter((c) => c.op === "insert").map((c) => c.value);
    expect(inserted[0]).toMatchObject({ group_campaign_id: "camp1", company_id: "c1", name: "Novo" });
    expect(inserted[1]).toMatchObject({ name: "Cópia de Fluxo", active: false });
    expect(calls).toContainEqual({ table: "message_sequences", op: "update", value: { active: false } });
    expect(calls.some((c) => c.table === "message_sequences" && c.op === "delete")).toBe(true);
  });

  it("salva uma versão do fluxo", async () => {
    const { result } = renderHook(() => useSaveSequenceVersion("s1"), { wrapper });
    await act(async () => { await result.current.saveVersion({ name: "v1", nodes: [{ localId: "a" }], connections: [] }); });
    expect(calls).toEqual([{ table: "sequence_versions", op: "insert", value: { sequence_id: "s1", user_id: "u1", name: "v1", nodes: [{ localId: "a" }], connections: [] } }]);
  });
});
