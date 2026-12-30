import { expect, it } from "vitest";
import { statusLabel } from "./status-label.ts";

it("keeps a pending acceptance ahead of running and complete review flags", () => {
  expect(statusLabel({
    phase: "review", availability: "runnable", blockReason: "acceptance_pending",
    executionState: "running", reviewComplete: true, evidenceComplete: true,
  })).toBe("Проверка не выполнена");
});
