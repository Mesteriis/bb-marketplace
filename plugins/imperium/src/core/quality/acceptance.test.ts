// P7-06: что источник качества говорит о задаче — по последнему запуску проверки текущей попытки и свежему наблюдению.
// Настоящая база и настоящая запись запуска P7-14; наблюдение — литерал.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { CheckObservation, FileAnswer } from "../ports/file-check.ts";
import { appendEvent } from "../storage/journal.ts";
import { acceptanceFacts, contradicting, recordAcceptance, recordReview } from "./acceptance.ts";
import { mandatoryCriteria, recordRun, taskEvidenceView, writeExpectation } from "./check-store.ts";
import type { TaskEvidenceView } from "./criteria.ts";

const TEXT = "Готово: отчёт";
const SHA = "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263";
const file = (content = TEXT, sha = SHA): FileAnswer =>
  ({ kind: "content", path: "/w/t1/REPORT.md", content, contentEncoding: "utf8", sha256: sha, sizeBytes: 24 });
const CHANGED = () => file("Черновик", "a".repeat(64));
const FAILED: FileAnswer = { kind: "failed" };

let kit: Kit;
let ids = 0;
const task = (id: string, phase: string, parent: string | null = null) =>
  kit.st.port.run("INSERT INTO task (id, campaign_id, project_id, parent_id, title, phase, availability, priority, current_attempt_id, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'З', ?, 'runnable', 0, 'at1', 1, 1, 'u1')", [id, parent, phase]);
beforeEach(() => {
  kit = createOpsKit();
  ids = 0;
  task("t1", "review");
  kit.st.port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k1', 't1', 'Файл отчёта создан', 1, 1, 1, 1, 'u1')");
  kit.uow.run((tx) => writeExpectation(tx, { criterionId: "k1", version: 1, path: "REPORT.md", kind: "contains", value: "Готово" }, 1, "u1"));
});
afterEach(() => kit.close());

const observation = (answer: FileAnswer = file()): CheckObservation => ({
  commandId: "cmd", attemptId: "at1", threadId: "th1", attemptHostId: "h1", lastRunNo: 0,
  environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" },
  criteria: [{ criterionId: "k1", version: 1, path: "REPORT.md", read: { hostId: "h1", rootPath: "/w/t1", answer } }],
  versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" }, simulated: false, startedAt: 10, finishedAt: 11,
});
const run = (answer: FileAnswer = file(), attempt = "at1") => kit.uow.run((tx) => recordRun(tx, {
  runId: `run-${++ids}`, taskId: "t1", nodeId: "n1", now: 20, newId: () => `ev-${++ids}`,
  attempt: { id: attempt, threadNodeId: "n1", threadId: "th1" }, observation: observation(answer),
  criteria: mandatoryCriteria(tx, "t1"), requirementIds: ["rq1"], contractRevId: "cr1", configHash: "cfg-hash",
}));
function done<T>(outcome: { ok: true; value: T } | { ok: false }): T {
  if (!outcome.ok) throw new Error("единица не выполнена");
  return outcome.value;
}
/** Подтверждение так, как его оставляет команда: событие и ссылка на запуск в одной единице. */
const review = (result: "pass" | "fail") => done(kit.uow.run((tx) => {
  const commandId = `review-${++ids}`;
  const basis = recordReview(tx, { commandId, taskId: "t1", now: 30, by: "owner" });
  appendEvent(tx, {
    id: `ev-${commandId}`, originNodeId: "n1", sourceTs: 30, receivedTs: 30, confidence: "observed", actor: { kind: "user", id: "owner" }, action: "review.verify",
    commandId, correlationId: "c", entityRefs: [{ type: "task", id: "t1", rev: 1 }], result: "ok", payload: { task_id: "t1", result, ...basis },
  });
  return basis;
}));
const facts = (answer: FileAnswer | undefined = file()) =>
  kit.uow.read((rd) => acceptanceFacts(rd, { taskId: "t1", observation: answer === undefined ? undefined : observation(answer) }));

describe("полнота доказательств — только из последнего запуска", () => {
  it("наблюдения нет — признаков нет", () => {
    run();
    expect(kit.uow.read((rd) => acceptanceFacts(rd, { taskId: "t1", observation: undefined }))).toBeUndefined();
  });

  it("запусков нет — неполнота, а не «нет данных»", () => {
    expect(facts()).toEqual({ review_complete: false, evidence_complete: false, refusal: { code: "acceptance_requires_evidence", params: { criteria_json: '[{"id":"k1","reason":"unchecked"}]', failed: 0, unchecked: 1, changed: 0 } } });
  });

  it("(П1) то же содержимое — доказательства полны", () => {
    run();
    expect(facts()).toEqual({ review_complete: false, evidence_complete: true, refusal: { code: "acceptance_requires_review" } });
  });

  it.each([["изменён", CHANGED()], ["удалён", { kind: "missing" } as FileAnswer]])("(П2) файл %s после проверки — отказ: содержимое изменилось", (_name, answer) => {
    run();
    expect(facts(answer)).toEqual({ review_complete: false, evidence_complete: false, refusal: { code: "acceptance_candidate_changed" } });
  });

  it("свежее содержимое неизвестно — признаков нет: ни «прежнее», ни «изменилось»", () => {
    run();
    expect([facts(FAILED), facts({ kind: "inconsistent" })]).toEqual([undefined, undefined]);
  });

  it("свежее наблюдение двойника хоста — признаков нет", () => {
    run();
    expect(kit.uow.read((rd) => acceptanceFacts(rd, { taskId: "t1", observation: { ...observation(), simulated: true } }))).toBeUndefined();
  });

  // Один запуск пишет по одному результату на критерий, поэтому противоречие хранилище само не даёт: его подаёт читатель.
  it("pass и fail одного критерия действуют одновременно — признаков нет", () => {
    run();
    const doctored = (rd: Parameters<typeof acceptanceFacts>[0]): Parameters<typeof acceptanceFacts>[0] => ({
      get: (sql, params) => rd.get(sql, params),
      all: <T>(sql: string, params?: Parameters<typeof rd.all>[1]) => {
        const rows = rd.all<Record<string, unknown>>(sql, params);
        const evidence = sql.includes("FROM check_result r JOIN evidence e");
        return (evidence ? [...rows, { ...rows[0], id: "ev-contrary", result: "fail" }] : rows) as T[];
      },
    });
    expect(kit.uow.read((rd) => acceptanceFacts(doctored(rd), { taskId: "t1", observation: observation() }))).toBeUndefined();
    expect(facts()).toEqual({ review_complete: false, evidence_complete: true, refusal: { code: "acceptance_requires_review" } });
  });

  it("(П5) повторный запуск дал fail — неполнота, кандидат совпадает", () => {
    run();
    run(CHANGED());
    expect(facts(CHANGED())).toEqual({ review_complete: false, evidence_complete: false, refusal: { code: "acceptance_requires_evidence", params: { criteria_json: '[{"id":"k1","reason":"failed"}]', failed: 1, unchecked: 0, changed: 0 } } });
  });

  it("(П9) последний запуск неполный — прежний полный не в счёт", () => {
    run();
    run(FAILED);
    expect(facts()).toEqual({ review_complete: false, evidence_complete: false, refusal: { code: "acceptance_requires_evidence", params: { criteria_json: '[{"id":"k1","reason":"unchecked"}]', failed: 0, unchecked: 1, changed: 0 } } });
  });

  it("(П10) запуск прежней попытки для новой не годится", () => {
    run();
    kit.st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'");
    expect(facts()).toEqual({ review_complete: false, evidence_complete: false, refusal: { code: "acceptance_requires_evidence", params: { criteria_json: '[{"id":"k1","reason":"unchecked"}]', failed: 0, unchecked: 1, changed: 0 } } });
  });
});

describe("подзадачи", () => {
  it.each([["work", false], ["review", false], ["cancelled", false], ["archived", false], ["accepted", true]])(
    "подзадача в %s: доказательства родителя полны — %s", (phase, complete) => {
      task("t2", phase, "t1");
      run();
      expect(facts()!.evidence_complete).toBe(complete);
    });

  it("приёмка другой задачи не засчитывается вместо приёмки архивной подзадачи", () => {
    task("t2", "archived", "t1");
    task("t3", "accepted");
    kit.st.port.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES ('a3', 't3', 'owner', 'pass', 1, 1, 'owner')");
    run();
    expect(facts()!.evidence_complete).toBe(false);
  });

  it("принятая и затем архивированная подзадача приёмку не держит", () => {
    task("t2", "archived", "t1");
    kit.st.port.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES ('a2', 't2', 'owner', 'pass', 1, 1, 'owner')");
    run();
    expect(facts()!.evidence_complete).toBe(true);
  });
});

describe("подтверждение проверки привязано к запуску", () => {
  const complete = () => facts()!.review_complete;

  it("(П7) pass по последнему запуску — подтверждено; ссылка названа", () => {
    run();
    expect(review("pass")).toEqual({ run_id: "run-1", run_no: 1 });
    expect(complete()).toBe(true);
  });

  it("fail после pass снимает подтверждение; новый pass возвращает", () => {
    run();
    review("pass");
    review("fail");
    expect(complete()).toBe(false);
    review("pass");
    expect(complete()).toBe(true);
  });

  it("(П8) новый запуск при тех же байтах делает подтверждение прежнего непригодным", () => {
    run();
    review("pass");
    run();
    expect(complete()).toBe(false);
  });

  it("(П11) подтверждение до первого запуска запуск не называет и не засчитывается", () => {
    expect(review("pass")).toEqual({});
    run();
    expect(complete()).toBe(false);
  });

  it("неполный последний запуск подтверждение не называет", () => {
    run(FAILED);
    expect(review("pass")).toEqual({});
  });

  it("подтверждения другой задачи не в счёт", () => {
    run();
    task("t2", "review");
    kit.uow.run((tx) => appendEvent(tx, {
      id: "ev-other", originNodeId: "n1", sourceTs: 30, receivedTs: 30, confidence: "observed", actor: { kind: "user", id: "owner" }, action: "review.verify",
      commandId: "other", correlationId: "c", entityRefs: [{ type: "task", id: "t2", rev: 1 }], result: "ok", payload: { task_id: "t2", result: "pass" },
    }));
    review("pass");
    expect(complete()).toBe(true);
  });
});

describe("запись приёмки", () => {
  it("одна строка приёмки и ссылка на запуск, по которому принята", () => {
    run();
    expect(kit.uow.run((tx) => recordAcceptance(tx, { id: "acc-1", taskId: "t1", now: 40, by: "owner" }))).toEqual({ ok: true, value: { run_id: "run-1", run_no: 1 } });
    expect(kit.rows("SELECT id, task_id, by_identity, result FROM acceptance")).toEqual([{ id: "acc-1", task_id: "t1", by_identity: "owner", result: "pass" }]);
    expect(kit.rows("SELECT subject_kind, subject_id, run_id, run_no FROM check_run_basis")).toEqual([{ subject_kind: "acceptance", subject_id: "acc-1", run_id: "run-1", run_no: 1 }]);
  });

  it("без полного запуска приёмку записать нельзя: единица откатывается", () => {
    expect(kit.uow.run((tx) => recordAcceptance(tx, { id: "acc-1", taskId: "t1", now: 40, by: "owner" }))).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "acceptance_without_run" } });
    expect(kit.rows("SELECT 1 FROM acceptance")).toEqual([]);
  });
});

describe("противоречие доказательств одного критерия (T1008)", () => {
  const view = (...records: { result: string; over?: Record<string, unknown>; criterion?: string }[]): TaskEvidenceView => {
    run();
    const real = kit.uow.read((rd) => taskEvidenceView(rd, "t1"))!;
    return {
      ...real,
      evidence: records.map(({ result, over, criterion = "k1" }, n) => ({
        record: { ...real.evidence[0]!.record, id: `e${n}`, result, ...over } as never,
        covers: [{ criterion_id: criterion, criterion_version: 1, criterion_text: "Файл отчёта создан" }],
      })),
    };
  };

  it.each([
    ["pass и fail в обоих порядках", [{ result: "pass" }, { result: "fail" }], true],
    ["fail и pass", [{ result: "fail" }, { result: "pass" }], true],
    ["третий pass конфликт не снимает", [{ result: "pass" }, { result: "fail" }, { result: "pass" }], true],
    ["замещённый fail не в счёт", [{ result: "pass" }, { result: "fail", over: { superseded_by: "e9" } }], false],
    ["неприменимый fail не в счёт", [{ result: "pass" }, { result: "fail", over: { applicability: "needs_review" } }], false],
    ["отчёт исполнителя не в счёт", [{ result: "pass" }, { result: "fail", over: { level: "claimed" } }], false],
    ["один fail — неполнота, а не противоречие", [{ result: "fail" }], false],
  ])("%s", (_name, records, expected) => {
    expect(contradicting(view(...records))).toBe(expected);
  });
});
