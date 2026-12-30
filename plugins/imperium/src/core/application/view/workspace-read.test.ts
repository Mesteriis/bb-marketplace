// P4-13: рабочая область проекта. Ожидания — литералы карточки; настоящая база в памяти.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { readRevision } from "./revision.ts";
import { readWorkspace } from "./workspace-read.ts";

type Row = Record<string, SqlValue>;
const PHASES = { inbox: 0, analysis: 0, ready: 0, work: 0, review: 0, accepted: 0, archived: 0, cancelled: 0 };
const STATES = {
  none: 0, queued: 0, dispatching: 0, running: 0, awaiting_input: 0, stop_requested: 0, stopped: 0,
  finished: 0, failed_agent: 0, failed_infra: 0, lost: 0, unknown: 0, superseded: 0,
};

function open(): TestStorage {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  return st;
}
const put = (st: TestStorage, table: string, row: Row, at = 1) => {
  const all = { created_at: at, updated_at: at, created_by: "seed", ...row };
  const columns = Object.keys(all);
  st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
};
const project = (st: TestStorage, id: string, name: string) => put(st, "project", { id, name });
const campaign = (st: TestStorage, id: string, projectId: string, title: string, at = 1) =>
  put(st, "campaign", { id, project_id: projectId, title, goal: null, state: "active" }, at);
const task = (st: TestStorage, id: string, campaignId: string, projectId: string, phase: string) =>
  put(st, "task", { id, campaign_id: campaignId, project_id: projectId, title: id, phase, availability: "runnable" });
const attempt = (st: TestStorage, id: string, taskId: string, state: string, no = 1) =>
  put(st, "execution_attempt", { id, task_id: taskId, assignment_id: "a1", attempt_no: no, node_id: "n1", fence_epoch: 1, fence_attempt: 1, execution_state: state });

let st: TestStorage;
beforeEach(() => {
  st = open();
  project(st, "p1", "Пульт");
  put(st, "project_binding", { id: "b1", project_id: "p1", node_id: "n1", bb_project_id: "bb1", state: "active" });
  campaign(st, "c1", "p1", "Первый проход");
  task(st, "t1", "c1", "p1", "review");
  attempt(st, "at1", "t1", "finished");
});
afterEach(() => st.close());

const read = (allowed = ["p1"], input: unknown = { projectId: "p1" }) => readWorkspace(st.port, new Set(allowed), input);
const value = () => {
  const r = read();
  if (!r.ok) throw new Error(r.code);
  return r.value;
};

describe("сквозной литерал", () => {
  it("одна кампания: tasksTotal 1, review 1, finished 1, расход null", () => {
    expect(read()).toEqual({
      ok: true,
      value: {
        project: { id: "p1", name: "Пульт", rev: 1 },
        bindings: [{ id: "b1", nodeId: "n1", bbProjectId: "bb1", sourceRef: null, baseCommit: null, state: "active", rev: 1 }],
        campaigns: [{ id: "c1", title: "Первый проход", goal: null, state: "active", rev: 1, tasksTotal: 1, tasksByPhase: { ...PHASES, review: 1 }, frozen: false, ownFreeze: false, pipeline: false }],
        attemptsByState: { ...STATES, finished: 1 },
        spend: null, frozenScopes: { project: false, node: null },
      },
    });
  });

  it("проект без кампаний и привязок — пустые списки и все тринадцать состояний нулями", () => {
    project(st, "p2", "Пустой");
    expect(read(["p2"], { projectId: "p2" })).toEqual({
      ok: true, value: { project: { id: "p2", name: "Пустой", rev: 1 }, bindings: [], campaigns: [], attemptsByState: STATES, spend: null, frozenScopes: { project: false, node: null } },
    });
  });
});

describe("порядок и счёт", () => {
  it("привязки по id; кампании по created_at, при равенстве по id; восемь фаз", () => {
    put(st, "project_binding", { id: "a0", project_id: "p1", node_id: "n2", bb_project_id: "bb2", state: "active", source_ref: "main", base_commit: "abc" });
    campaign(st, "c0", "p1", "Позже", 5);
    campaign(st, "b9", "p1", "Тогда же", 1);
    for (const [i, phase] of Object.keys(PHASES).entries()) task(st, `x${i}`, "c0", "p1", phase);
    task(st, "x8", "c0", "p1", "work");
    expect(value().bindings.map((b) => [b.id, b.sourceRef, b.baseCommit])).toEqual([["a0", "main", "abc"], ["b1", null, null]]);
    expect(value().campaigns.map((c) => [c.id, c.tasksTotal])).toEqual([["b9", 0], ["c1", 1], ["c0", 9]]);
    expect(value().campaigns[2]?.tasksByPhase).toEqual({ inbox: 1, analysis: 1, ready: 1, work: 2, review: 1, accepted: 1, archived: 1, cancelled: 1 });
  });

  it("задачи и попытки другого проекта не считаются, даже в кампании этого проекта", () => {
    project(st, "p2", "Чужой");
    task(st, "f1", "c1", "p2", "work");
    attempt(st, "fa", "f1", "running");
    expect(value().campaigns[0]).toMatchObject({ tasksTotal: 1, tasksByPhase: { ...PHASES, review: 1 } });
    expect(value().attemptsByState).toEqual({ ...STATES, finished: 1 });
  });
});

describe("заморозка новых назначений (T1410)", () => {
  const freeze = (key: string) => put(st, "meta", { key, value: "1" });
  const frozen = () => value().campaigns.map((c) => [c.id, c.frozen]);
  beforeEach(() => {
    campaign(st, "c2", "p1", "Вторая", 2);
  });

  it("заморозка кампании — только её; заморозка проекта — всех его кампаний", () => {
    expect(frozen()).toEqual([["c1", false], ["c2", false]]);
    freeze("freeze_new:campaign:c2");
    expect(frozen()).toEqual([["c1", false], ["c2", true]]);
    freeze("freeze_new:project:p1");
    expect(frozen()).toEqual([["c1", true], ["c2", true]]);
  });

  it("заморозка узла, чужого проекта и чужой кампании здесь не видна", () => {
    project(st, "p2", "Чужой");
    campaign(st, "c9", "p2", "x");
    for (const key of ["freeze_new:node:n1", "freeze_new:project:p2", "freeze_new:campaign:c9", "freeze_new:campaign:p1", "freeze_new:project:c1"]) freeze(key);
    expect(frozen()).toEqual([["c1", false], ["c2", false]]);
  });
});

describe("видимость и вход", () => {
  const NOT_FOUND = { ok: false, code: "not_found" };

  it("проект вне allowed и несуществующий неотличимы побайтно", () => {
    const hidden = JSON.stringify(read(["p2"]));
    expect(hidden).toBe(JSON.stringify(NOT_FOUND));
    expect(JSON.stringify(read(["p1"], { projectId: "ghost" }))).toBe(hidden);
    expect(JSON.stringify(read(["ghost"], { projectId: "ghost" }))).toBe(hidden);
    expect(JSON.stringify(read([]))).toBe(hidden);
  });

  it("проект вне allowed: база не читается вовсе", () => {
    const silent = { get: () => expect.unreachable(), all: () => expect.unreachable() };
    expect(readWorkspace(silent, new Set(["p2"]), { projectId: "p1" })).toEqual(NOT_FOUND);
    expect(readWorkspace(silent, undefined as never, { projectId: "p1" })).toEqual(NOT_FOUND);
  });

  it.each([{ projectId: "" }, { projectId: "  " }, {}, { projectId: 1 }, { projectId: "p1", extra: true }, null])("вход %j → invalid_input", (input) => {
    expect(read(["p1"], input)).toEqual({ ok: false, code: "invalid_input" });
  });

  it("чтение ничего не пишет", () => {
    const state = () => [st.port.get("SELECT COUNT(*) AS n FROM event"), readRevision(st.port), st.port.get("SELECT total_changes() AS n")];
    const before = state();
    read();
    read(["p2"]);
    expect(state()).toEqual(before);
  });
});

describe("рост по числу задач и попыток", () => {
  it("линейный", () => {
    expectLinearGrowth((size) => {
      const big = open();
      project(big, "p1", "Пульт");
      big.port.transaction(() => {
        for (let i = 0; i < size; i += 1) {
          campaign(big, `c${i}`, "p1", "к");
          task(big, `t${i}`, `c${i}`, "p1", "work");
          attempt(big, `a${i}`, `t${i}`, "running");
        }
      });
      return () => void readWorkspace(big.port, new Set(["p1"]), { projectId: "p1" });
    }, { sizes: [1000, 2000, 4000, 8000] });
  }, HANG_MS);
});
