// К1 (T1575) и README §2.4а: миграция 0342 — только новые таблицы конвейера.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { PIPELINE_MIGRATION } from "./0342-pipeline.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

const BEFORE = MIGRATION_DEFS.filter((d) => d.version < 14);

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = () => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE, PIPELINE_MIGRATION], now: () => 0 });
const columnsOf = (table: string) => st.port.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
type Row = Record<string, string | number | null>;
const accepts = (sql: string, params: readonly (string | number | null)[] = []): boolean => {
  try {
    st.port.run(sql, params);
    return true;
  } catch {
    return false;
  }
};
const insert = (table: string, row: Row): boolean => {
  const columns = Object.keys(row);
  return accepts(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns.map((c) => row[c]!));
};
const count = (table: string): number => st.port.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

const AUDIT = { created_at: 1, updated_at: 1, created_by: "owner" };
const PIPELINE = { id: "p1", name: "Мой", state: "active", head_version: 1, seq: 1, rev: 1, ...AUDIT };
const VERSION = { pipeline_id: "p1", version: 1, body_json: "{}", ...AUDIT };
const RUN = { campaign_id: "k1", pipeline_id: "p1", branch: "imperium/k1", state: "backlog", seq: 1, rev: 1, ...AUDIT };
const CARD = { task_id: "t1", campaign_id: "k1", stage_key: "s", kind: "work", round: 1, returns: 0, rev: 1, ...AUDIT };
const CHECK = { task_id: "t1", step: 0, round: 1, commit_sha: "abc", started_at: 1, rev: 1, ...AUDIT };
const TABLES: ReadonlyArray<readonly [string, Row]> = [["pipeline", PIPELINE], ["pipeline_version", VERSION], ["pipeline_run", RUN], ["pipeline_card", CARD], ["pipeline_check", CHECK]];

describe("0342: определение миграции", () => {
  it("логический номер 0342, версия 14 (после тринадцати выпущенных), группа additive", () => {
    expect([PIPELINE_MIGRATION.logical, PIPELINE_MIGRATION.version, PIPELINE_MIGRATION.group]).toEqual(["0342", 14, "additive"]);
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 14 } });
  });

  it("колонки, колонки аудита последними", () => {
    migrate();
    expect(TABLES.map(([table]) => columnsOf(table))).toEqual([
      ["id", "name", "state", "head_version", "seq", "rev", "created_at", "updated_at", "created_by"],
      ["pipeline_id", "version", "body_json", "created_at", "updated_at", "created_by"],
      ["campaign_id", "pipeline_id", "version", "branch", "state", "stage_key", "limits_json", "author_json", "started_at", "seq", "ended_at", "result", "deadline_at", "paused_at",
        "confirmed_stage_key", "wait_reason", "wait_params_json", "wait_since", "rev", "created_at", "updated_at", "created_by"],
      ["task_id", "campaign_id", "stage_key", "kind", "plan_key", "role", "label", "what", "commands_json", "subject_task_id", "step", "round", "merge_json",
        "no", "returns", "return_cause_json", "asked_round", "wait_reason", "wait_params_json", "wait_since", "reminded_round", "relaunched_round",
        "head_branch", "head_commit", "plan_json", "plan_round", "verdict", "verdict_text", "verdict_at", "rev", "created_at", "updated_at", "created_by"],
      ["task_id", "step", "round", "run_id", "commit_sha", "started_at", "finished_at", "outcome", "rev", "created_at", "updated_at", "created_by"],
    ]);
  });

  it.each(TABLES)("%s: строка пишется; NULL в любой обязательной колонке — отказ", (table, row) => {
    migrate();
    for (const column of Object.keys(row)) expect([column, insert(table, { ...row, [column]: null })]).toEqual([column, false]);
    expect(count(table)).toBe(0);
    expect(insert(table, row)).toBe(true);
  });

  it("версия конвейера не правится, не удаляется и не замещается", () => {
    migrate();
    insert("pipeline_version", VERSION);
    expect(accepts("UPDATE pipeline_version SET body_json = '{\"x\":1}'")).toBe(false);
    expect(accepts("DELETE FROM pipeline_version")).toBe(false);
    expect(accepts("INSERT OR REPLACE INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES ('p1', 1, '[]', 1, 1, 'owner')")).toBe(false);
    expect(st.port.get<{ body_json: string }>("SELECT body_json FROM pipeline_version")!.body_json).toBe("{}");
  });

  it("состояния закрыты; идти может только заявка с закреплённой версией", () => {
    migrate();
    expect(insert("pipeline_run", { ...RUN, state: "queued" })).toBe(false);
    for (const state of ["running", "paused", "waiting_owner", "done"]) expect([state, insert("pipeline_run", { ...RUN, state })]).toEqual([state, false]);
    expect(insert("pipeline_run", { ...RUN, state: "stopped" })).toBe(true);
    expect(insert("pipeline_run", { ...RUN, campaign_id: "k2", state: "running", version: 1 })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, kind: "review" })).toBe(false);
    expect(insert("pipeline_card", { ...CARD, round: 0 })).toBe(false);
  });

  it.each([["pipeline_run", RUN], ["pipeline_card", CARD]] as const)("%s: ожидание задаётся целиком или не задаётся", (table, row) => {
    migrate();
    const wait = { wait_reason: "silent", wait_params_json: "{}", wait_since: 5 };
    for (const column of Object.keys(wait)) expect([column, insert(table, { ...row, ...wait, [column]: null })]).toEqual([column, false]);
    expect(insert(table, { ...row, ...wait })).toBe(true);
  });

  it("исход заявки, вердикт и запуск команд — из своих перечней; номер карточки в заявке не повторяется", () => {
    migrate();
    expect(insert("pipeline_run", { ...RUN, result: "lost" })).toBe(false);
    expect(insert("pipeline_card", { ...CARD, verdict: "maybe" })).toBe(false);
    expect(insert("pipeline_card", { ...CARD, returns: -1 })).toBe(false);
    expect(insert("pipeline_check", { ...CHECK, outcome: "pass" })).toBe(false);
    expect(insert("pipeline_check", { ...CHECK, finished_at: 2 })).toBe(false);
    expect(insert("pipeline_check", { ...CHECK, outcome: "skip", finished_at: 2 })).toBe(false);
    expect(insert("pipeline_check", { ...CHECK, outcome: "fail", finished_at: 2 })).toBe(true);
    expect(insert("pipeline_check", CHECK)).toBe(false);
    expect(insert("pipeline_card", { ...CARD, no: 1 })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, task_id: "t2", plan_key: "a", no: 1 })).toBe(false);
    expect(insert("pipeline_card", { ...CARD, task_id: "t2", plan_key: "a" })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, task_id: "t3", plan_key: "b" })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, campaign_id: "k2", task_id: "t4", no: 1 })).toBe(true);
  });

  it("двух одинаковых карточек нет; проверяющие разных шагов и следующий круг — разные", () => {
    migrate();
    const verify = { ...CARD, task_id: "v1", kind: "verify", subject_task_id: "t1", step: 1 };
    expect(insert("pipeline_card", CARD)).toBe(true);
    expect(insert("pipeline_card", { ...CARD, task_id: "t2" })).toBe(false);
    expect(insert("pipeline_card", verify)).toBe(true);
    expect(insert("pipeline_card", { ...verify, task_id: "v2" })).toBe(false);
    expect(insert("pipeline_card", { ...verify, task_id: "v3", step: 2 })).toBe(true);
    expect(insert("pipeline_card", { ...verify, task_id: "v4", round: 2 })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, task_id: "t3", plan_key: "a" })).toBe(true);
    expect(insert("pipeline_card", { ...CARD, task_id: "t4", plan_key: "b" })).toBe(true);
  });
});
