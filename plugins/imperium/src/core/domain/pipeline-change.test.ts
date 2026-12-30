import { expect, it } from "vitest";
import { changeImpactSchema } from "./pipeline-change.ts";

it("версионирует исходную фразу и сохраняет снимок основы отдельно от предложения", () => {
  const impact = {
    v: 1, text: "Добавь Android", sourceTs: 123,
    source: { kind: "thread", nodeId: "node-1", threadId: "thread-7", requestId: "request-4", seq: 64 },
    basis: { contractRevisionId: "contract-2", requirements: null, plan: { taskId: "plan-3", round: 2, head: "head-7" } },
    classification: "pending",
    proposal: { requirements: [{ id: "R3", operation: "add" }] },
  };

  expect(changeImpactSchema.parse(JSON.parse(JSON.stringify(impact)))).toEqual({
    v: 1, text: "Добавь Android", sourceTs: 123,
    source: { kind: "thread", nodeId: "node-1", threadId: "thread-7", requestId: "request-4", seq: 64 },
    basis: { contractRevisionId: "contract-2", requirements: null, plan: { taskId: "plan-3", round: 2, head: "head-7" } },
    classification: "pending",
    proposal: { requirements: [{ id: "R3", operation: "add" }] },
  });
});

it("отклоняет чужую версию, пустую привязку треда и пробельный текст", () => {
  const fromPanel = { v: 1, text: "Android", sourceTs: 0, source: { kind: "panel", actorId: "owner" },
    basis: { contractRevisionId: null, requirements: null, plan: null }, classification: "proposal" };
  expect(changeImpactSchema.safeParse(fromPanel).success).toBe(true);
  expect(changeImpactSchema.safeParse({ ...fromPanel, v: 2 }).success).toBe(false);
  expect(changeImpactSchema.safeParse({ ...fromPanel, source: { kind: "thread", threadId: "thread" } }).success).toBe(false);
  expect(changeImpactSchema.safeParse({ ...fromPanel, text: " \n " }).success).toBe(false);
});
