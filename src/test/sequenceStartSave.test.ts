import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSequenceNodes } from "@/hooks/useSequences";

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from, auth: { getUser: async () => ({ data: { user: { id: "user" } } }) } },
}));
vi.mock("@/contexts/CompanyContext", () => ({ useCompany: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const sequenceId = "sequence";
const savedStartId = "11111111-1111-4111-8111-111111111111";
const restoredStartId = "22222222-2222-4222-8222-222222222222";
const actionId = "33333333-3333-4333-8333-333333333333";
const lookupStart = vi.fn();
const upsert = vi.fn();
const insertConnections = vi.fn();

function openWorkflow() {
  const client = new QueryClient();
  client.setQueryData(["sequence_nodes", sequenceId], []);
  client.setQueryData(["sequence_connections", sequenceId], []);
  return renderHook(() => useSequenceNodes(sequenceId), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, {
      client, children,
    }),
  });
}

function startNode(localId: string) {
  return {
    localId, nodeType: "trigger", positionX: 50, positionY: 150, nodeOrder: 0,
    config: { triggers: [{ type: "schedule", config: { time: "09:00" } }] },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  upsert.mockResolvedValue({ error: null });
  insertConnections.mockResolvedValue({ error: null });
  from.mockImplementation((table: string) => {
    if (table === "message_sequences") {
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
    }
    if (table === "sequence_connections") {
      return {
        select: () => ({ eq: async () => ({ data: [] }) }),
        delete: () => ({ eq: async () => ({ error: null }) }),
        insert: insertConnections,
      };
    }
    return {
      select: () => ({
        eq: () => ({
          eq: () => ({ maybeSingle: lookupStart }),
          order: async () => ({ data: [] }),
        }),
      }),
      upsert: (rows: unknown, options: unknown) => upsert(structuredClone(rows), options),
    };
  });
});

describe("saving the workflow Start block", () => {
  it("reuses the ID assigned by the first save while the editor still has a temporary ID", async () => {
    const { result } = openWorkflow();
    lookupStart.mockResolvedValueOnce({ data: null });
    const first = await result.current.saveNodes([startNode("trigger")]);

    lookupStart.mockResolvedValueOnce({ data: { id: first.trigger } });
    const second = await result.current.saveNodes([startNode("trigger")]);

    expect(second.trigger).toBe(first.trigger);
    expect(upsert).toHaveBeenNthCalledWith(2, [
      expect.objectContaining({ id: first.trigger, config: startNode("trigger").config }),
    ], { onConflict: "id" });
  });

  it("maps connections from a restored Start ID to the saved Start block", async () => {
    lookupStart.mockResolvedValue({ data: { id: savedStartId } });
    const { result } = openWorkflow();
    const idMapping = await result.current.saveNodes([
      startNode(restoredStartId),
      { ...startNode(actionId), nodeType: "content", nodeOrder: 1, config: {} },
    ]);

    await result.current.saveConnections({
      idMapping,
      connectionsToSave: [{ sourceNodeId: restoredStartId, targetNodeId: actionId, conditionPath: "scheduled" }],
    });

    expect(insertConnections).toHaveBeenCalledWith([
      expect.objectContaining({ source_node_id: savedStartId, target_node_id: actionId, condition_path: "scheduled" }),
    ]);
  });

  it("reuses the Start created by a concurrent save after a unique-index conflict", async () => {
    lookupStart.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: { id: savedStartId } });
    upsert.mockResolvedValueOnce({
      error: { code: "23505", message: 'duplicate key value violates unique constraint "uq_sequence_nodes_single_trigger"' },
    });
    const { result } = openWorkflow();

    const idMapping = await result.current.saveNodes([startNode("trigger")]);

    expect(idMapping.trigger).toBe(savedStartId);
    expect(upsert).toHaveBeenNthCalledWith(2, [
      expect.objectContaining({ id: savedStartId }),
    ], { onConflict: "id" });
  });
});
