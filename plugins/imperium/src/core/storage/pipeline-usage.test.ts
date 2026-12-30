import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { seedTidy } from "../../../tests/support/tidy-fixtures.ts";
import { emptyUsage, type UsageSnapshot } from "../domain/thread-usage.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { readAttemptUsage, readMainUsage } from "./pipeline-usage-read.ts";
import { recordUsagePacket, savePipelineUsage, usageTarget } from "./pipeline-usage.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

let db: TestStorage;
const usage = (threadId: string, total: number): UsageSnapshot => ({
  ...emptyUsage(threadId), cursor: 400, at: 400,
  tokens: { seq: 400, at: 400, session: "session", turn: "turn", last: null, total: { input: total, cacheRead: 0, cacheWrite: 0, output: 0, total } },
});

beforeEach(() => {
  db = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  db.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
  db.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('run','p','Заявка','active',1,1,'seed')");
  seedTidy(db, "run", "done", "th");
  db.port.run("UPDATE pipeline_run SET rev = 7, seq = 8, ended_at = 404 WHERE campaign_id = 'run'");
});
afterEach(() => db.close());

it("при смене треда той же попытки не затирает старый снимок и параметры пуска", () => {
  const uow = createUnitOfWork(db.port, () => null);
  const old = usageTarget(db.port, "n", "th")!;
  uow.run((tx) => {
    recordUsagePacket(tx, "run-th", "run-th", "b1", { items: [], inlineBytes: 0 }, 4, 1);
    savePipelineUsage(tx, old, usage("th", 145), false, 2);
  });
  db.port.run("UPDATE execution_attempt SET thread_id = 'th2' WHERE id = 'run-th'");
  const next = usageTarget(db.port, "n", "th2")!;
  expect(uow.run((tx) => savePipelineUsage(tx, next, usage("th2", 150), false, 3))).toEqual({ ok: true, value: "stale" });
  expect(readAttemptUsage(db.port, "run-th", "th")).toMatchObject({
    bundleId: "b1", promptBytes: 4, snapshot: { tokens: { total: { total: 145 } } },
  });
});

it("объединяет окно seq 402 и расход seq 400, не дублирует сумму, видимый номер меняется без rev", () => {
  const uow = createUnitOfWork(db.port, () => null);
  const target = usageTarget(db.port, "n", "th")!;
  const window: UsageSnapshot = {
    ...emptyUsage("th"), cursor: 402, at: 402,
    window: { seq: 402, at: 402, used: 700, capacity: 1000, model: null, estimated: false },
  };
  expect(uow.run((tx) => savePipelineUsage(tx, target, window, false, 1))).toEqual({ ok: true, value: "changed" });
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("th", 145), false, 2))).toEqual({ ok: true, value: "changed" });
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("th", 145), false, 3))).toEqual({ ok: true, value: "unchanged" });
  expect(readAttemptUsage(db.port, "run-th", "th")).toMatchObject({
    snapshot: { cursor: 402, tokens: { seq: 400, total: { total: 145 } }, window: { seq: 402, used: 700 } },
    unavailable: false, promptBytes: null, round: null, bundleId: null,
  });
  const marked = db.port.get("SELECT rev, seq FROM pipeline_run WHERE campaign_id = 'run'");
  expect(marked).toEqual({ rev: 7, seq: 8 });
  const cursorOnly = { ...window, cursor: 403, at: 403 };
  uow.run((tx) => savePipelineUsage(tx, target, cursorOnly, false, 4));
  expect(db.port.get("SELECT rev, seq FROM pipeline_run WHERE campaign_id = 'run'")).toEqual({ rev: 7, seq: 8 });
  uow.run((tx) => savePipelineUsage(tx, target, emptyUsage("th"), true, 5));
  expect(readAttemptUsage(db.port, "run-th", "th")).toMatchObject({ unavailable: true, snapshot: { cursor: 403, tokens: { total: { total: 145 } } } });
});

it("при новой привязке главного старый снимок остаётся, префикс заявки точный", () => {
  const uow = createUnitOfWork(db.port, () => null);
  const target = usageTarget(db.port, "n", "main")!;
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("main", 100), false, 3))).toEqual({ ok: true, value: "changed" });
  db.port.run("UPDATE pipeline_run SET main_thread = 'main2' WHERE campaign_id = 'run'");
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("main", 150), false, 4))).toEqual({ ok: true, value: "stale" });
  expect(readMainUsage(db.port, "run").map(({ snapshot }) => [snapshot?.threadId, snapshot?.tokens?.total.total])).toEqual([["main", 100]]);
  expect(readMainUsage(db.port, "ru")).toEqual([]);
});

it("точный пакет и объём поручения принадлежат каждой попытке", () => {
  const uow = createUnitOfWork(db.port, () => null);
  db.port.run("UPDATE execution_attempt SET thread_id = 'th2' WHERE id = 'run-th'");
  db.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('a1', 'run-th', 'assignment', 2, 'n', 'n', 'th', 1, 2, 'finished', 1, 1, 'seed')");
  uow.run((tx) => {
    recordUsagePacket(tx, "a1", "run-th", "b1", { items: [{ included: "inline" }, { included: "by_ref" }], inlineBytes: 12 }, 4, 1);
    recordUsagePacket(tx, "run-th", "run-th", "b2", { items: [], inlineBytes: 0 }, 0, 2);
  });
  expect(readAttemptUsage(db.port, "a1", "th")).toMatchObject({ bundleId: "b1", inlineItems: 1, referenceItems: 1, inlineBytes: 12, promptBytes: 4, snapshot: null, round: 1 });
  expect(readAttemptUsage(db.port, "run-th", "th2")).toMatchObject({ bundleId: "b2", promptBytes: 0 });
  db.port.run("UPDATE context_measure SET usage_json = '{\"v\":2}' WHERE id = 'usage:v1:a1'");
  expect(readAttemptUsage(db.port, "a1", "th")).toBeUndefined();
});

it("двойная привязка, удалённая привязка и снимок другого треда исключаются", () => {
  const uow = createUnitOfWork(db.port, () => null);
  const target = usageTarget(db.port, "n", "th")!;
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("foreign", 100), false, 1))).toEqual({ ok: true, value: "stale" });
  db.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('dup', 'run-th', 'assignment', 2, 'n', 'n', 'th', 1, 2, 'finished', 1, 1, 'seed')");
  expect(usageTarget(db.port, "n", "th")).toBeUndefined();
  expect(uow.run((tx) => savePipelineUsage(tx, target, usage("th", 145), false, 2))).toEqual({ ok: true, value: "stale" });
  expect(readAttemptUsage(db.port, "run-th", "th")).toBeUndefined();
});
