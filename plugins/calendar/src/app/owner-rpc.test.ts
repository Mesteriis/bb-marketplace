import { it, expect, vi } from "vitest";
import { ownerOnly } from "../owner-rpc";
it("разрешает клиенту BB и отказывает другому плагину до вызова", () => {
  const action = vi.fn(() => 42);
  const guarded = ownerOnly(action);
  expect(guarded(null, { experimental_caller: { kind: "client" } })).toBe(42);
  expect(() =>
    guarded(null, { experimental_caller: { kind: "plugin" } }),
  ).toThrow();
  expect(action).toHaveBeenCalledTimes(1);
});
