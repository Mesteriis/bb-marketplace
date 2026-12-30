// P7-14, выходы (1), (9), (11), (11а) и проверки (7)–(9), (11), (12): запись запуска, вид последнего запуска и состояние
// критериев. Настоящая база; наблюдение — литерал. Отпечаток и кандидат сквозного литерала посчитаны `shasum`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { CheckObservation, FileAnswer } from "../ports/file-check.ts";
import { lastRunNo, mandatoryCriteria, readCriteriaState, recordRun, taskEvidenceView, writeExpectation, type RunInput } from "./check-store.ts";
import { evidenceComplete } from "./criteria.ts";
import { validateEvidence, validateNewEvidence } from "./evidence.ts";
import { decideProof } from "./proof.ts";

const SHA = "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263";
const CANDIDATE = "files:2b45b48929bf96ff00f5ded4efd15403342a7ae327906353ce61d92e71971661";
const ENV = { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" };

let kit: Kit;
let ids = 0;
beforeEach(() => {
  kit = createOpsKit();
  ids = 0;
  kit.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'review', 'runnable', 0, 'at1', 1, 1, 'u1')");
});
afterEach(() => kit.close());

function criterion(id: string, path: string, text = "Файл отчёта создан", value = "Готово") {
  kit.st.port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES (?, 't1', ?, 1, 1, ?, 1, 'u1')", [id, text, ++ids]);
  kit.uow.run((tx) => writeExpectation(tx, { criterionId: id, version: 1, path, kind: "contains", value }, 1, "u1"));
}

const file = (path: string, over: Partial<Extract<FileAnswer, { kind: "content" }>> = {}): FileAnswer =>
  ({ kind: "content", path: `/w/t1/${path}`, content: "Готово: отчёт", contentEncoding: "utf8", sha256: SHA, sizeBytes: 24, ...over });

function observation(answers: Record<string, FileAnswer>, over: Partial<CheckObservation> = {}): CheckObservation {
  return {
    commandId: "cmd-1", attemptId: "at1", threadId: "th1", attemptHostId: "h1", lastRunNo: 0,
    environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" },
    criteria: kit.uow.read((rd) => mandatoryCriteria(rd, "t1")).map((c) => ({
      criterionId: c.id, version: c.version, path: c.expect!.path, read: { hostId: "h1", rootPath: "/w/t1", answer: answers[c.expect!.path]! },
    })),
    versions: { ...ENV }, simulated: false, startedAt: 10, finishedAt: 11, ...over,
  };
}

function record(answers: Record<string, FileAnswer>, over: Partial<CheckObservation> = {}, input: Partial<RunInput> = {}) {
  const done = kit.uow.run((tx) => recordRun(tx, {
    runId: `run-${++ids}`, taskId: "t1", nodeId: "n1", now: 20, newId: () => `ev-${++ids}`,
    attempt: { id: "at1", threadNodeId: "n1", threadId: "th1" }, observation: observation(answers, over),
    criteria: mandatoryCriteria(tx, "t1"), requirementIds: ["rq1"], contractRevId: "cr1", configHash: "cfg-hash", ...input,
  }));
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
}

const view = () => kit.uow.read((rd) => taskEvidenceView(rd, "t1"));
const complete = () => {
  const seen = view();
  return seen === undefined ? false : evidenceComplete(seen);
};
const state = () => kit.uow.read((rd) => readCriteriaState(rd, "t1"));
const count = (table: string) => kit.rows(`SELECT 1 AS x FROM ${table}`).length;

describe("запись запуска", () => {
  it("(1), (11) сквозной литерал: запуск, итог и полная запись доказательства, годная схеме и решению", () => {
    criterion("k1", "REPORT.md");
    const run = record({ "REPORT.md": file("REPORT.md") });
    expect(run).toEqual({
      runNo: 1, complete: true, candidate: CANDIDATE,
      items: [{ criterionId: "k1", version: 1, path: "REPORT.md", result: "pass", reason: null, sha256: SHA, sizeBytes: 24, evidenceId: "ev-3" }],
    });
    expect(kit.row("SELECT run_no, attempt_id, command_id, candidate, simulated, complete, version_sources_json AS sources FROM check_run")).toEqual({
      run_no: 1, attempt_id: "at1", command_id: "cmd-1", candidate: CANDIDATE, simulated: 0, complete: 1,
      sources: '{"bb_version":"observed","host_version":"observed","sdk_version":"build"}',
    });
    const linked = view()!.evidence[0]!;
    expect(linked.covers).toEqual([{ criterion_id: "k1", criterion_version: 1, criterion_text: "Файл отчёта создан" }]);
    expect(linked.record).toEqual({
      id: "ev-3", task_id: "t1", level: "verified_by_run", applicability: "current", applicability_reason: null, superseded_by: null,
      covers_paths: ["REPORT.md"], env_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), requirement_ids: ["rq1"], contract_rev_id: "cr1",
      source_commit: CANDIDATE, test_version: "file-check@1", artifact_hash: null, node_id: "n1", thread_node_id: "n1", thread_id: "th1",
      profile_rev_ids: ["imperium:file-check@1"], effective_config_hash: "cfg-hash", environment: ENV, command: "file-check contains REPORT.md",
      started_at: 10, finished_at: 11, result: "pass", log_ref: "command:cmd-1", executor: "imperium:file-check",
      limits: "один файл с диска рабочей копии, до 1 МиБ, без запуска команд", simulated: false, assessed_candidate: null,
    });
    expect([validateNewEvidence(linked.record).ok, validateEvidence(linked.record).ok]).toEqual([true, true]);
    expect(decideProof(linked.record, linked.covers, {
      task_id: "t1", candidate_sha: view()!.candidate_sha, states: "current", live_pass: true,
      criterion: { id: "k1", version: 1, text: "Файл отчёта создан", task_id: "t1" },
    })).toEqual({ applicable: true });
    expect(complete()).toBe(true);
  });

  it("запись двойника несёт simulated и условие приёмки не закрывает", () => {
    criterion("k1", "REPORT.md");
    record({ "REPORT.md": file("REPORT.md") }, { simulated: true });
    expect([view()!.evidence[0]!.record.simulated, complete(), state().criteria[0]!.passed]).toEqual([true, false, false]);
  });

  it("(9) смешанный запуск: прочитанный остаётся pass без записи, кандидата и доказательств нет", () => {
    criterion("k1", "A.md");
    criterion("k2", "B.md");
    const run = record({ "A.md": file("A.md"), "B.md": { kind: "failed" } });
    expect(run).toEqual({
      runNo: 1, complete: false, candidate: null,
      items: [
        { criterionId: "k1", version: 1, path: "A.md", result: "pass", reason: null, sha256: SHA, sizeBytes: 24, evidenceId: null },
        { criterionId: "k2", version: 1, path: "B.md", result: "inconclusive", reason: "read_failed", sha256: null, sizeBytes: null, evidenceId: null },
      ],
    });
    expect([count("check_run"), count("check_result"), count("evidence")]).toEqual([1, 2, 0]);
    expect([view(), complete()]).toEqual([undefined, false]);
    expect(kit.rows("SELECT criterion_id, result, reason, evidence_id, size_bytes FROM check_result ORDER BY criterion_id")).toEqual([
      { criterion_id: "k1", result: "pass", reason: null, evidence_id: null, size_bytes: 24 },
      { criterion_id: "k2", result: "inconclusive", reason: "read_failed", evidence_id: null, size_bytes: null },
    ]);
  });

  const facts: readonly (readonly [string, Partial<CheckObservation>, Partial<RunInput>])[] = [
    ["версия BB неизвестна", { versions: { bb_version: null, sdk_version: "0.6.255", host_version: "15.0" } }, {}],
    ["версия SDK пуста", { versions: { bb_version: "0.52.0", sdk_version: "  ", host_version: "15.0" } }, {}],
    ["версия host неизвестна", { versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: null } }, {}],
    ["требований нет", {}, { requirementIds: [] }],
    ["ревизии контракта нет", {}, { contractRevId: null }],
    ["хэша конфигурации нет", {}, { configHash: null }],
    ["узла треда нет", {}, { attempt: { id: "at1", threadNodeId: null, threadId: "th1" } }],
  ];
  it.each(facts)("(9), (11) %s → record_incomplete у прочитанных, записей доказательства 0", (_name, over, input) => {
    criterion("k1", "A.md");
    criterion("k2", "B.md");
    const run = record({ "A.md": file("A.md"), "B.md": file("B.md") }, over, input);
    expect([run.complete, run.candidate, run.items.map((item) => [item.result, item.reason, item.sha256, item.evidenceId])]).toEqual([
      false, null, [["inconclusive", "record_incomplete", SHA, null], ["inconclusive", "record_incomplete", SHA, null]],
    ]);
    expect(count("evidence")).toBe(0);
  });

  it("(9) два критерия: один запуск, один кандидат, две записи; порядок критериев в базе кандидата не меняет", () => {
    criterion("k2", "B.md");
    criterion("k1", "A.md");
    const run = record({ "A.md": file("A.md"), "B.md": file("B.md") });
    expect([run.complete, run.items.length, count("evidence")]).toEqual([true, 2, 2]);
    expect(view()!.evidence.map((link) => link.record.source_commit)).toEqual([run.candidate, run.candidate]);
    expect(complete()).toBe(true);
  });

  it("(12) отказ записи второго доказательства откатывает всё", () => {
    criterion("k1", "A.md");
    criterion("k2", "B.md");
    let n = 0;
    expect(() => record({ "A.md": file("A.md"), "B.md": file("B.md") }, {}, { newId: () => (++n === 2 ? "ev-dup" : "ev-dup") })).toThrow();
    expect([count("check_run"), count("check_result"), count("evidence")]).toEqual([0, 0, 0]);
  });
});

describe("(7) решает последний запуск текущей попытки", () => {
  const pass = () => record({ "REPORT.md": file("REPORT.md") });
  const fail = () => record({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "b".repeat(64) }) });
  const broken = () => record({ "REPORT.md": file("REPORT.md", { contentEncoding: "base64" }) });
  beforeEach(() => criterion("k1", "REPORT.md"));

  it("запусков нет — вида нет; состояние называет критерий непройденным", () => {
    expect([view(), state()]).toEqual([undefined, { runNo: null, complete: false, criteria: [{ criterionId: "k1", version: 1, passed: false }] }]);
  });

  it("pass, затем inconclusive: прежний pass не действует", () => {
    pass();
    expect(state()).toEqual({ runNo: 1, complete: true, criteria: [{ criterionId: "k1", version: 1, passed: true }] });
    expect(broken().items[0]!.reason).toBe("not_text");
    expect([view(), complete()]).toEqual([undefined, false]);
    expect(state()).toEqual({ runNo: 2, complete: false, criteria: [{ criterionId: "k1", version: 1, passed: false }] });
  });

  it("pass, затем fail: вид — только запуск 2; записи запуска 1 не изменились", () => {
    pass();
    const first = kit.rows("SELECT * FROM evidence");
    const second = fail();
    expect([second.runNo, second.items[0]!.reason, second.candidate === CANDIDATE]).toEqual([2, "text_missing", false]);
    expect([view()!.candidate_sha, view()!.evidence.map((link) => link.record.result), complete()]).toEqual([second.candidate, ["fail"], false]);
    expect(kit.rows("SELECT * FROM evidence WHERE source_commit = ?", [CANDIDATE])).toEqual(first);
  });

  it("fail, затем pass — закрыто; два запуска в одну миллисекунду получают номера 1 и 2", () => {
    fail();
    pass();
    expect(kit.rows("SELECT run_no, created_at FROM check_run ORDER BY run_no")).toEqual([{ run_no: 1, created_at: 20 }, { run_no: 2, created_at: 20 }]);
    expect([kit.uow.read((rd) => lastRunNo(rd, "t1")), complete()]).toEqual([2, true]);
  });

  it("новая попытка без запуска — прежний запуск не годится", () => {
    pass();
    kit.st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'");
    expect([view(), state()]).toEqual([undefined, { runNo: null, complete: false, criteria: [{ criterionId: "k1", version: 1, passed: false }] }]);
  });

  it("обязательный критерий без ожидания — вида нет", () => {
    pass();
    kit.st.port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k9', 't1', 'без ожидания', 1, 1, 9, 1, 'u1')");
    expect([view(), complete()]).toEqual([undefined, false]);
  });

  it("(8) отчёт исполнителя доказательством не становится", () => {
    kit.st.port.run("INSERT INTO evidence (id, task_id, level, applicability, result, created_at, updated_at, created_by) VALUES ('claimed', 't1', 'claimed', 'current', 'pass', 1, 1, 'a1')");
    expect([view(), complete()]).toEqual([undefined, false]);
    fail();
    expect(view()!.evidence.map((link) => link.record.id)).not.toContain("claimed");
  });
});
