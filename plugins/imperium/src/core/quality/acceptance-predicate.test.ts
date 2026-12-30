// D1015: разрешает приёмку только признак предиката `evidence_complete`. Перечень недостающего отказ объясняет и не
// разрешает никогда — при любом его содержимом. Предикат здесь подставной, остальное настоящее.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { CheckObservation } from "../ports/file-check.ts";
import { appendEvent } from "../storage/journal.ts";
import { acceptanceFacts, recordReview } from "./acceptance.ts";
import { mandatoryCriteria, recordRun, writeExpectation } from "./check-store.ts";

const projection = vi.hoisted(() => ({ answer: { evidence_complete: true, missing: [] as string[] } }));
vi.mock("./index.ts", async (original) => ({ ...(await original<typeof import("./index.ts")>()), evidenceCompleteProjection: () => projection.answer }));

const observation: CheckObservation = {
  commandId: "cmd", attemptId: "at1", threadId: "th1", attemptHostId: "h1", lastRunNo: 0,
  environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" },
  criteria: [{ criterionId: "k1", version: 1, path: "REPORT.md", read: { hostId: "h1", rootPath: "/w/t1", answer: {
    kind: "content", path: "/w/t1/REPORT.md", content: "Готово", contentEncoding: "utf8", sha256: "c".repeat(64), sizeBytes: 12,
  } } }],
  versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" }, simulated: false, startedAt: 10, finishedAt: 11,
};

let kit: Kit;
beforeEach(() => {
  kit = createOpsKit();
  let ids = 0;
  kit.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'review', 'runnable', 0, 'at1', 1, 1, 'u1')");
  kit.st.port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k1', 't1', 'Файл отчёта создан', 1, 1, 1, 1, 'u1')");
  kit.uow.run((tx) => writeExpectation(tx, { criterionId: "k1", version: 1, path: "REPORT.md", kind: "contains", value: "Готово" }, 1, "u1"));
  kit.uow.run((tx) => recordRun(tx, {
    runId: "run-1", taskId: "t1", nodeId: "n1", now: 20, newId: () => `ev-${++ids}`, attempt: { id: "at1", threadNodeId: "n1", threadId: "th1" },
    observation, criteria: mandatoryCriteria(tx, "t1"), requirementIds: ["rq1"], contractRevId: "cr1", configHash: "cfg",
  }));
  // Подтверждение есть, содержимое прежнее, подзадач нет: кроме предиката приёмке ничто не мешает.
  kit.uow.run((tx) => {
    const basis = recordReview(tx, { commandId: "review-1", taskId: "t1", now: 30, by: "owner" });
    appendEvent(tx, {
      id: "ev-review", originNodeId: "n1", sourceTs: 30, receivedTs: 30, confidence: "observed", actor: { kind: "user", id: "owner" },
      action: "review.verify", commandId: "review-1", correlationId: "c", entityRefs: [{ type: "task", id: "t1", rev: 1 }], result: "ok",
      payload: { task_id: "t1", result: "pass", ...basis },
    });
  });
});
afterEach(() => kit.close());

const facts = () => kit.uow.read((rd) => acceptanceFacts(rd, { taskId: "t1", observation }));

describe("приёмку разрешает только evidence_complete", () => {
  it("признак истинен — причины отказа нет", () => {
    projection.answer = { evidence_complete: true, missing: [] };
    expect(facts()).toEqual({ review_complete: true, evidence_complete: true });
  });

  it("признак ложен, перечень пуст — снимка нет", () => {
    projection.answer = { evidence_complete: false, missing: [] };
    expect(facts()).toBeUndefined();
  });

  it.each([[["k1"]], [["нет-такого"]], [["нет-такого", "k1"]]])("признак ложен, перечень %j — отказ, а не приёмка", (missing) => {
    projection.answer = { evidence_complete: false, missing };
    const answer = facts()!;
    expect([answer.evidence_complete, answer.refusal?.code]).toEqual([false, "acceptance_requires_evidence"]);
  });
});
