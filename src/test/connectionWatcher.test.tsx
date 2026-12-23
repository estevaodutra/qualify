import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ status: "waiting connection", invoke: vi.fn(async () => ({ error: null })) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: mocks.invoke },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { status: mocks.status } }) }) }) }),
  },
}));
import { useConnectionWatcher } from "@/hooks/useConnectionWatcher";

beforeEach(() => { vi.useFakeTimers(); mocks.status = "waiting connection"; mocks.invoke.mockClear(); });
afterEach(() => vi.useRealTimers());

it("avisa uma vez quando o QR é lido e para de consultar", async () => {
  const onConnected = vi.fn();
  renderHook(() => useConnectionWatcher("i1", true, onConnected));
  await vi.advanceTimersByTimeAsync(4100);
  expect(onConnected).not.toHaveBeenCalled();
  mocks.status = "connected";
  await vi.advanceTimersByTimeAsync(20000);
  expect(onConnected).toHaveBeenCalledTimes(1);
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
});

it("não consulta com a janela fechada", async () => {
  const { unmount } = renderHook(() => useConnectionWatcher("i1", false, vi.fn()));
  await vi.advanceTimersByTimeAsync(20000);
  unmount();
  expect(mocks.invoke).not.toHaveBeenCalled();
});
