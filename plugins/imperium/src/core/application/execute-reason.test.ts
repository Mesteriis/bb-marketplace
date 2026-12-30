// P3B-03, T257 R-15: код отказа guard не перекрывается `params.reason` самого guard.
import { describe, expect, it } from "vitest";
import { createEnv } from "../../../tests/support/assurance-kit.ts";
import { createTestEvidence } from "../../../tests/support/ops-kit.ts";
import { createOperationRegistry } from "./registry.ts";

describe("R-15: reason = код отказа", () => {
  it("params.reason от guard не перекрывает код; остальные params сохраняются", () => {
    const env = createEnv();
    const registry = createOperationRegistry();
    registry.registerOperation("task.go", () => ({ entityRefs: [] }), "task.view");
    const app = createTestEvidence(env.st).application({
      uow: env.uow, registry, originNodeId: "node-1", now: () => 5, newId: env.newId, reportPersistFailure: () => undefined,
      guard: () => ({ allowed: false, code: "not_granted", params: { reason: "spoofed", layer: "role" } }),
    });
    const r = app.execute({
      command_id: "01930000-0000-7000-8000-000000000001", name: "task.go", scope: {}, payload: {}, issued_at: 1, correlation_id: "c",
    }, { kind: "user", id: "o", via: "ui", assurance: "A0" });
    expect(r.error).toMatchObject({ code: "permission_denied", params: { reason: "not_granted", layer: "role" } });
  });
});
