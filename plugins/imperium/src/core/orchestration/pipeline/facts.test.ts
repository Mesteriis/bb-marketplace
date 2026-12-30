// К6 (T1575): факты карточек для шага конвейера — из базы, на настоящих миграциях.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedAssignedTask, seedLaunchWorld } from "../../../../tests/support/launch-world.ts";
import { reported } from "../../../../tests/support/reported.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { readCardFacts } from "./facts.ts";

let st: TestStorage;
let uow: UnitOfWork;

const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const exec = (sql: string, params: readonly (string | number | null)[] = []) => run((tx) => void tx.run(sql, params));
const facts = (active: readonly string[] = []) => readCardFacts(st.port, "c1", new Set(active));
const fact = (task: string, active: readonly string[] = []) => facts(active).find((card) => card.task_id === task)!;

const card = (task: string, kind = "work", round = 1) => exec(
  "INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, subject_task_id, round, created_at, updated_at, created_by) VALUES (?, 'c1', 's', ?, ?, ?, 1, 1, 'seed')",
  [task, kind, `${task}-subject`, round],
);
const attempt = (task: string, id: string, state: string, current = true) => {
  exec(
    "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, 'as1', ?, 'n1', 'h1', 3, 1, ?, 1, 1, 'seed')",
    [id, task, id.length, state],
  );
  if (current) exec("UPDATE task SET current_attempt_id = ? WHERE id = ?", [id, task]);
};

beforeEach(() => {
  st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  uow = createUnitOfWork(st.port, () => null);
  run(seedLaunchWorld);
});
afterEach(() => st.close());

describe("факты карточек заявки", () => {
  it("задача без карточки и чужая заявка в перечень не входят", () => {
    expect(facts()).toEqual([]);
    card("t1");
    expect(facts().map((one) => one.task_id)).toEqual(["t1"]);
    expect(readCardFacts(st.port, "c2", new Set())).toEqual([]);
  });

  it("новая карточка: фаза задачи, назначение есть, попыток нет", () => {
    card("t1");
    expect(fact("t1")).toMatchObject({ kind: "work", round: 1, phase: "ready", attempt: null, dispatched: false, assigned: true, after: [], runs: {}, turnActive: false });
    exec("UPDATE task SET current_assignment_id = NULL WHERE id = 't1'");
    expect(fact("t1").assigned).toBe(false);
  });

  it("снятое назначение — карточка не назначена", () => {
    card("t1");
    exec("UPDATE assignment SET state = 'withdrawn' WHERE id = 'as1'");
    expect(fact("t1").assigned).toBe(false);
  });

  it("попытка — текущая задачи; пуск отправлен — по записи исполнителя", () => {
    card("t1");
    attempt("t1", "a-old", "finished", false);
    attempt("t1", "a-now1", "queued");
    expect(fact("t1")).toMatchObject({ attempt: "queued", dispatched: false });
    exec(
      "INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, created_at, updated_at, created_by) VALUES ('d1', 'u1', 'as1', 'a-now1', 3, 3, 1, 'c', 'h', 'executor', 'bound', 1, 1, 'seed')",
    );
    expect(fact("t1").dispatched).toBe(true);
  });

  it("зависимости и запуски команд текущего круга; идёт — без исхода", () => {
    run((tx) => seedAssignedTask(tx, { task: "t2", assignment: "as2" }));
    card("t1", "work", 2);
    exec("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES ('t1', 't2', 'blocks', 1, 1, 'seed')");
    const check = (step: number, round: number, outcome: string | null) => exec(
      "INSERT INTO pipeline_check (task_id, step, round, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES ('t1', ?, ?, 'sha', 1, ?, ?, 1, 1, 'seed')",
      [step, round, outcome === null ? null : 2, outcome],
    );
    check(0, 1, "fail");
    check(0, 2, "pass");
    check(3, 2, null);
    expect(fact("t1").after).toEqual(["t2"]);
    expect(fact("t1").runs).toEqual({ 0: "pass", 3: "running" });
  });

  it("ход треда называет вызывающий", () => {
    card("t1");
    expect(fact("t1", ["t1"]).turnActive).toBe(true);
    expect(fact("t1", ["t2"]).turnActive).toBe(false);
  });
});

// Ревью hot2, находка 6: по задаче журнал не индексирован — читается он один раз на все сданные карточки, а без них не читается.
describe("слова «не выполнено»", () => {
  const counted = () => {
    let reads = 0;
    const count = (sql: string) => void (reads += sql.includes("FROM event") ? 1 : 0);
    const port = {
      ...st.port,
      all: <T>(sql: string, params?: Parameters<typeof st.port.all>[1]) => (count(sql), st.port.all(sql, params) as T[]),
      get: <T>(sql: string, params?: Parameters<typeof st.port.get>[1]) => (count(sql), st.port.get(sql, params) as T | undefined),
    } as unknown as typeof st.port;
    return { cards: readCardFacts(port, "c1", new Set()), reads };
  };
  const tasks = ["t1", "t2", "t3", "t4"];
  beforeEach(() => {
    tasks.slice(1).forEach((task, at) => run((tx) => seedAssignedTask(tx, { task, assignment: `as-${at}` })));
    tasks.forEach((task) => card(task));
  });

  it("сданных нет — журнал не читается", () => {
    expect(counted().reads).toBe(0);
  });

  it("сданных несколько — одно чтение; слова у каждой свои, последний отчёт решает", () => {
    run((tx) => {
      reported(tx, "t1", "blocked", "нет сети", 1);
      reported(tx, "t2", "fail", "не собралось", 2);
      reported(tx, "t2", "pass", "уже собралось", 3);
      reported(tx, "t3", "fail", null, 4);
    });
    exec("UPDATE task SET phase = 'review', rev = rev + 1 WHERE id IN ('t1', 't2', 't3', 't4')");
    const { cards, reads } = counted();
    expect(reads).toBe(1);
    expect(cards.map((one) => [one.task_id, one.gave_up])).toEqual([["t1", "нет сети"], ["t2", undefined], ["t3", "без пояснения"], ["t4", undefined]]);
  });
});
