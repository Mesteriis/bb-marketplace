// P4-04b (4): признак «доказательства собраны» строки доски — проекция качества P7-05b по запуску проверки P7-14.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardEvidenceComplete, boardReviewComplete } from "../src/composition/board-quality.ts";
import type { CheckObservation } from "../src/core/ports/file-check.ts";
import { recordReview, reviewComplete } from "../src/core/quality/acceptance.ts";
import { mandatoryCriteria, recordRun, writeExpectation } from "../src/core/quality/check-store.ts";
import { appendEvent } from "../src/core/storage/journal.ts";
import { createOpsKit, type Kit } from "./support/ops-kit.ts";

let kit: Kit;
beforeEach(() => {
  kit = createOpsKit();
  kit.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'review', 'runnable', 0, 'at1', 1, 1, 'u1')");
  kit.st.port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k1', 't1', 'Файл создан', 1, 1, 1, 1, 'u1')");
  kit.uow.run((tx) => writeExpectation(tx, { criterionId: "k1", version: 1, path: "REPORT.md", kind: "contains", value: "Готово" }, 1, "u1"));
});
afterEach(() => kit.close());

/** Один запуск проверки с найденным файлом; `simulated` — запись двойника. */
function run(simulated: boolean, { task = "t1", attempt = "at1", criterion = "k1", runId = "run-1" } = {}): void {
  const done = kit.uow.run((tx) => {
    const observation: CheckObservation = {
      commandId: "cmd-1", attemptId: attempt, threadId: "th1", attemptHostId: "h1", lastRunNo: Number(tx.get<{ n: number }>("SELECT count(*) AS n FROM check_run WHERE task_id = ?", [task])!.n),
      environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" },
      criteria: [{ criterionId: criterion, version: 1, path: "REPORT.md", read: { hostId: "h1", rootPath: "/w/t1", answer: {
        kind: "content", path: "/w/t1/REPORT.md", content: "Готово", contentEncoding: "utf8", sha256: "a".repeat(64), sizeBytes: 12,
      } } }],
      versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" }, simulated, startedAt: 10, finishedAt: 11,
    };
    return recordRun(tx, {
      runId, taskId: task, nodeId: "n1", now: 20, newId: () => `ev-${runId}`, attempt: { id: attempt, threadNodeId: "n1", threadId: "th1" },
      observation, criteria: mandatoryCriteria(tx, task), requirementIds: ["rq1"], contractRevId: "cr1", configHash: "cfg",
    });
  });
  expect(done.ok && done.value.complete).toBe(true);
}

const complete = (taskId = "t1") => kit.uow.read((reader) => boardEvidenceComplete(reader)([taskId]).has(taskId));

/** Ещё задача с тем же набором: критерий с ожиданием и прошедший запуск. */
function another(n: number): string {
  const id = `q${n}`;
  kit.st.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_attempt_id, created_at, updated_at, created_by) VALUES ('${id}', 'c1', 'p1', 'З', 'review', 'runnable', 0, 'at-${id}', 1, 1, 'u1')`);
  kit.st.port.run(`INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k-${id}', '${id}', 'Т', 1, 1, 1, 1, 'u1')`);
  kit.uow.run((tx) => writeExpectation(tx, { criterionId: `k-${id}`, version: 1, path: "REPORT.md", kind: "contains", value: "Готово" }, 1, "u1"));
  return id;
}

describe("boardEvidenceComplete", () => {
  it("без запуска проверки — false", () => {
    expect(complete()).toBe(false);
  });
  it("запуск прошёл по всем обязательным критериям — true; чужая задача — false", () => {
    run(false);
    expect([complete(), complete("t2")]).toEqual([true, false]);
  });
  it("несколько задач одним вызовом: прошедшая названа, без запуска и с критерием без ожидания — нет", () => {
    run(false);
    const bare = another(1);
    const seen = kit.uow.read((reader) => boardEvidenceComplete(reader)(["t1", bare, "нет"]));
    expect([...seen]).toEqual(["t1"]);
  });

  it("число запросов не растёт с числом задач (D998)", () => {
    run(false);
    const ids = ["t1", ...Array.from({ length: 200 }, (_, i) => another(i))];
    const queries = (of: readonly string[]) => kit.uow.read((reader) => {
      let n = 0;
      boardEvidenceComplete({ get: (sql, params) => (n += 1, reader.get(sql, params)), all: (sql, params) => (n += 1, reader.all(sql, params)) })(of);
      return n;
    });
    const one = queries(["t1"]);
    expect(queries(ids)).toBe(one);
    expect(one).toBeLessThanOrEqual(6);
  });

  it("запись двойника признак не ставит", () => {
    run(true);
    expect(complete()).toBe(false);
  });
});

/** Подтверждение так, как его оставляет команда: ссылка на последний запуск и событие в одной единице. */
function verify(taskId: string, result: "pass" | "fail", commandId: string): void {
  const done = kit.uow.run((tx) => {
    const basis = recordReview(tx, { commandId, taskId, now: 30, by: "u1" });
    appendEvent(tx, {
      id: `ev-${commandId}`, originNodeId: "n1", sourceTs: 30, receivedTs: 30, confidence: "observed", actor: { kind: "user", id: "u1" },
      action: "review.verify", commandId, correlationId: "c", entityRefs: [{ type: "task", id: taskId, rev: 1 }], result: "ok",
      payload: { task_id: taskId, result, ...basis },
    });
  });
  expect(done.ok).toBe(true);
}

/** Задача с прошедшим запуском. */
function checked(n: number): string {
  const id = another(n);
  run(false, { task: id, attempt: `at-${id}`, criterion: `k-${id}`, runId: `run-${id}` });
  return id;
}

const reviewed = (ids: readonly string[]) => kit.uow.read((reader) => {
  const seen = boardReviewComplete(reader)(ids);
  return seen === null ? null : [...seen].sort();
});

describe("boardReviewComplete (D1099)", () => {
  it("названы только задачи, где последняя проверка — pass по запуску, который всё ещё последний", () => {
    const [kept, refuted, silent, rerun, unfinished] = [checked(1), checked(2), checked(3), checked(4), checked(5)];
    verify(kept, "fail", "r1");
    verify(kept, "pass", "r2");
    verify(refuted, "pass", "r3");
    verify(refuted, "fail", "r4");
    verify(rerun, "pass", "r5");
    run(false, { task: rerun, attempt: `at-${rerun}`, criterion: `k-${rerun}`, runId: "run-again" });
    verify(unfinished, "pass", "r6");
    kit.st.port.run(`INSERT INTO check_run (run_id, task_id, attempt_id, run_no, command_id, simulated, complete, version_sources_json, created_at, updated_at, created_by) VALUES ('run-broken', '${unfinished}', 'at-${unfinished}', 2, 'c2', 0, 0, '{}', 40, 40, 'u1')`);
    expect(reviewed([kept, refuted, silent, rerun, unfinished, "нет"])).toEqual([kept]);
    // Приёмка читает своей функцией — то же правило, те же ответы.
    expect(kit.uow.read((reader) => [kept, refuted, silent, rerun, unfinished].filter((id) => reviewComplete(reader, id)))).toEqual([kept]);
  });

  it("отвергнутая запись review.verify не считается; основание на неполный запуск не подтверждает", () => {
    const [kept, partial] = [checked(1), another(2)];
    verify(kept, "pass", "r1");
    kit.uow.run((tx) => appendEvent(tx, {
      id: "ev-refused", originNodeId: "n1", sourceTs: 31, receivedTs: 31, confidence: "observed", actor: { kind: "user", id: "u1" },
      action: "review.verify", commandId: "r2", correlationId: "c", entityRefs: [], result: "rejected", payload: { task_id: kept, result: "fail" },
    }));
    kit.st.port.run(`INSERT INTO check_run (run_id, task_id, attempt_id, run_no, command_id, simulated, complete, version_sources_json, created_at, updated_at, created_by) VALUES ('run-part', '${partial}', 'at-${partial}', 1, 'c3', 0, 0, '{}', 40, 40, 'u1')`);
    kit.st.port.run("INSERT INTO check_run_basis (subject_kind, subject_id, run_id, run_no, created_at, updated_at, created_by) VALUES ('review', 'r3', 'run-part', 1, 40, 40, 'u1')");
    kit.uow.run((tx) => appendEvent(tx, {
      id: "ev-part", originNodeId: "n1", sourceTs: 40, receivedTs: 40, confidence: "observed", actor: { kind: "user", id: "u1" },
      action: "review.verify", commandId: "r3", correlationId: "c", entityRefs: [], result: "ok", payload: { task_id: partial, result: "pass" },
    }));
    expect(reviewed([kept, partial])).toEqual([kept]);
  });

  it("число запросов не растёт с числом задач", () => {
    const ids = [checked(0)];
    verify(ids[0]!, "pass", "r0");
    for (let i = 1; i <= 20; i += 1) {
      ids.push(checked(i));
      verify(ids[i]!, "pass", `r${i}`);
    }
    const queries = (of: readonly string[]) => kit.uow.read((reader) => {
      let n = 0;
      const seen = boardReviewComplete({ get: (sql, params) => (n += 1, reader.get(sql, params)), all: (sql, params) => (n += 1, reader.all(sql, params)) })(of);
      return [n, seen!.size];
    });
    const [one] = queries(ids.slice(0, 1));
    expect(queries(ids)).toEqual([one, 21]);
    expect(one).toBeLessThanOrEqual(2);
  });

  it("подтверждение прочитать не удалось — null, а не пустой перечень", () => {
    kit.st.port.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, payload_json, created_at, updated_at, created_by) VALUES ('ev-broken', 'n9', 1, 1, 1, 'observed', 'review.verify', 'ok', '{', 1, 1, 'u1')");
    expect(reviewed(["t1"])).toBeNull();
  });
});
