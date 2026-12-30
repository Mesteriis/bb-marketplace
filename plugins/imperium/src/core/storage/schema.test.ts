// P3A-04, проверки (1), (2) и негативные: схема v1 после миграции 0001.
// Ожидаемые значения — литералы, перенесённые вручную из data-schema.md §1–§8, §7a, §0.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";
import { flattenMigrations, runMigrations, type MigrationDef } from "./migrate.ts";
import { SqlConstraintError, type SqlValue } from "./sql-port.ts";
// Только начальная группа 0001: тесты раннера и схемы v1 не зависят от миграций пакетов, зарегистрированных позже.
const MIGRATION_DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION];
const MIGRATIONS: readonly string[] = flattenMigrations(MIGRATION_DEFS);

// §1 (8) + §2 (11) + §3 (4) + §4 (11) + §5 (8) + §6 (5) + §7 (4) + §7a (8) + §8 (3) = 62
const EXPECTED_TABLES = [
  "acceptance", "agent_profile", "agent_profile_revision", "approval", "approval_lockout", "artifact",
  "artifact_availability", "assignment", "campaign", "change_request", "cluster", "cluster_node",
  "command_log", "commissar_intervention", "context_bundle", "context_bundle_item", "context_measure",
  "coordinator_session", "criterion", "decision", "effective_agent_config", "epoch_history", "event",
  "evidence", "execution_attempt", "handoff", "health_check", "health_event", "host_environment", "inbox",
  "knowledge_item", "knowledge_link", "knowledge_revision", "lease", "mcp_binding", "mcp_connection", "meta",
  "node_capability_snapshot", "outbox", "owner_credential", "permission_grant", "plan_revision",
  "product_contract_revision", "project", "project_binding", "question", "release_candidate",
  "release_candidate_evidence", "remote_dispatch", "requirement", "requirement_link", "retry_policy",
  "skill_binding", "special_assignment", "task", "task_dependency", "team", "team_membership", "tool_grant",
  "upstream_candidate", "upstream_component", "upstream_decision",
];

const AUDIT = { created_at: 1, updated_at: 1, created_by: "test" };

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  expect(r.ok).toBe(true);
});
afterEach(() => st.close());

function insert(table: string, row: Record<string, SqlValue>): void {
  const all = { ...AUDIT, ...row };
  const cols = Object.keys(all);
  st.port.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(all));
}
const rejects = (fn: () => void) => expect(fn).toThrow(SqlConstraintError);

const task = (over: Record<string, SqlValue> = {}) => ({
  id: "t1", campaign_id: "c1", project_id: "p1", title: "Задача", phase: "inbox", availability: "runnable", ...over,
});
const assignment = (over: Record<string, SqlValue> = {}) => ({
  id: "a1", task_id: "t1", profile_revision_id: "pr1", assignee_node_id: "n1", authority_json: "{}", state: "offered",
  retry_on_absence: 0, side_effecting: 0, epoch: 1, ...over,
});

describe("схема v1: множество таблиц", () => {
  it("(1) имена таблиц после 0001 равны литералу из data-schema.md", () => {
    const rows = st.port.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_bb\\_%' ESCAPE '\\' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual(EXPECTED_TABLES);
    expect(EXPECTED_TABLES).toHaveLength(62);
  });

  it("миграция 0001 — единая additive-группа версии 1, оператор на таблицу", () => {
    expect(MIGRATION_DEFS.map((d) => [d.logical, d.version, d.group])).toEqual([["0001", 1, "additive"]]);
  });

  it("число операторов 0001 — литерал 85, последний — запись версии схемы", () => {
    expect(MIGRATIONS).toHaveLength(85);
    expect(MIGRATIONS.at(-1)).toContain("'schema_version'");
  });

  it("версия схемы в meta равна 1", () => {
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "1" });
  });
});

describe("частичные уникальные индексы и ограничения", () => {
  it("(2) вторая живая assignment на задачу — ошибка; после завершения первой — можно", () => {
    insert("assignment", assignment());
    rejects(() => insert("assignment", assignment({ id: "a2", state: "accepted" })));
    rejects(() => insert("assignment", assignment({ id: "a3", state: "active" })));
    insert("assignment", assignment({ id: "a4", state: "withdrawn" }));
    insert("assignment", assignment({ id: "a5", state: "superseded" }));
    insert("assignment", assignment({ id: "a6", task_id: "t2" }));
    st.port.run("UPDATE assignment SET state='completed' WHERE id='a1'");
    insert("assignment", assignment({ id: "a7", state: "active" }));
  });

  it("(2) второй coordinator_session с state='active' на кампанию — ошибка", () => {
    const cs = (id: string, generation: number, state: string) => ({ id, campaign_id: "c1", generation, state });
    insert("coordinator_session", cs("s1", 1, "active"));
    rejects(() => insert("coordinator_session", cs("s2", 2, "active")));
    insert("coordinator_session", cs("s3", 2, "retired"));
    insert("coordinator_session", { ...cs("s4", 1, "active"), campaign_id: "c2" });
  });

  it("(2) UNIQUE(task_id, attempt_no) у execution_attempt", () => {
    const at = (id: string, no: number, task_id = "t1") => ({
      id, task_id, assignment_id: "a1", attempt_no: no, node_id: "n1", fence_epoch: 1, fence_attempt: 1, execution_state: "queued",
    });
    insert("execution_attempt", at("e1", 1));
    rejects(() => insert("execution_attempt", at("e2", 1)));
    insert("execution_attempt", at("e3", 2));
    insert("execution_attempt", at("e4", 1, "t2"));
  });

  it("(2) UNIQUE(source, source_key) у inbox", () => {
    const ib = (id: string, source: string, source_key: string) => ({ id, source, source_key, payload_json: "{}", received_ts: 1 });
    insert("inbox", ib("i1", "bb", "bb:k:1:1"));
    rejects(() => insert("inbox", ib("i2", "bb", "bb:k:1:1")));
    insert("inbox", ib("i3", "node:n1", "bb:k:1:1"));
    insert("inbox", ib("i4", "bb", "bb:k:1:2"));
  });

  it("(2) UNIQUE(cluster_id, key_fingerprint) только для admitted и draining", () => {
    const cn = (node_id: string, admission: string, key_fingerprint = "fp1") => ({
      node_id, cluster_id: "cl1", role: "participant", key_fingerprint, admission,
    });
    insert("cluster_node", cn("n1", "admitted"));
    rejects(() => insert("cluster_node", cn("n2", "admitted")));
    rejects(() => insert("cluster_node", cn("n3", "draining")));
    insert("cluster_node", cn("n4", "revoked"));
    insert("cluster_node", cn("n5", "quarantined"));
    insert("cluster_node", cn("n6", "pending"));
    insert("cluster_node", cn("n7", "admitted", "fp2"));
  });

  it("прочие ключи: dispatch (attempt_id, side), outbox.dedupe_key, event (origin_node_id, origin_seq), project_binding", () => {
    const rd = (dispatch_id: string, side: string, attempt_id = "e1") => ({
      dispatch_id, cluster_id: "cl1", assignment_id: "a1", attempt_id, epoch: 1, fence_epoch: 1, fence_attempt: 1,
      correlation_id: "co1", payload_hash: "h", side, state: "intent",
    });
    insert("remote_dispatch", rd("d1", "controller"));
    rejects(() => insert("remote_dispatch", rd("d2", "controller")));
    insert("remote_dispatch", rd("d3", "executor"));
    rejects(() => insert("remote_dispatch", rd("d1", "executor", "e9")));

    const ob = (id: string, dedupe_key: string) => ({ id, kind: "spawn", effect_class: "mutating", payload_json: "{}", dedupe_key, state: "pending", attempts: 0 });
    insert("outbox", ob("o1", "k1"));
    rejects(() => insert("outbox", ob("o2", "k1")));

    const pb = (id: string, node_id: string, bb_project_id: string) => ({ id, project_id: "p1", node_id, bb_project_id, git_transport: "bundle", state: "ok" });
    insert("project_binding", pb("b1", "n1", "bp1"));
    rejects(() => insert("project_binding", pb("b2", "n1", "bp1")));
    insert("project_binding", pb("b3", "n1", "bp2"));
  });
});

describe("словари §0 как CHECK", () => {
  it("task.phase: все 8 значений допустимы, «done» — ошибка CHECK", () => {
    const phases = ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"];
    phases.forEach((phase, i) => insert("task", task({ id: `t${i}`, phase })));
    rejects(() => insert("task", task({ id: "tx", phase: "done" })));
  });

  it("task.availability вне словаря — ошибка; пара (availability, block_reason) по §0a.3", () => {
    rejects(() => insert("task", task({ availability: "busy" })));
    rejects(() => insert("task", task({ availability: "blocked", block_reason: null })));
    rejects(() => insert("task", task({ availability: "runnable", block_reason: "dependency_open" })));
    rejects(() => insert("task", task({ availability: "blocked", block_reason: "no_such_reason" })));
    insert("task", task({ id: "ok1", availability: "blocked", block_reason: "dependency_open" }));
    insert("task", task({ id: "ok2", availability: "paused", block_reason: "paused_by_owner" }));
  });

  it("execution_attempt.execution_state: 13 значений; «created» (старое имя) — ошибка", () => {
    const states = [
      "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped", "finished",
      "failed_agent", "failed_infra", "lost", "unknown", "superseded",
    ];
    const at = (id: string, no: number, execution_state: string) => ({
      id, task_id: "t1", assignment_id: "a1", attempt_no: no, node_id: "n1", fence_epoch: 0, fence_attempt: 0, execution_state,
    });
    states.forEach((s, i) => insert("execution_attempt", at(`e${i}`, i + 1, s)));
    rejects(() => insert("execution_attempt", at("ex", 99, "created")));
  });

  it("assignment.state, handoff.state, event.confidence, evidence.level/result вне словаря — ошибка", () => {
    rejects(() => insert("assignment", assignment({ state: "done" })));
    rejects(() => insert("handoff", {
      id: "h1", task_id: "t1", from_assignment_id: "a1", reason: "r", task_rev: 1, expected_outputs_json: "{}",
      acceptance_conditions_json: "{}", state: "pending",
    }));
    const ev = (id: string, seq: number, confidence: string) => ({
      id, origin_node_id: "n1", origin_seq: seq, source_ts: 1, received_ts: 1, confidence, action: "x", result: "ok",
    });
    insert("event", ev("v1", 1, "observed"));
    rejects(() => insert("event", ev("v2", 2, "guessed")));
    const evd = (id: string, level: string, result: string) => ({ id, task_id: "t1", level, applicability: "current", result });
    insert("evidence", evd("x1", "verified_by_run", "pass"));
    rejects(() => insert("evidence", evd("x2", "proven", "pass")));
    rejects(() => insert("evidence", evd("x3", "claimed", "ok")));
  });

  it("булевы колонки INTEGER принимают только 0 и 1", () => {
    rejects(() => insert("assignment", assignment({ side_effecting: 2 })));
  });
});

describe("журнал: append-only", () => {
  const ev = { id: "v1", origin_node_id: "n1", origin_seq: 1, source_ts: 1, received_ts: 1, confidence: "observed", action: "x", result: "ok" };

  it("удаление строки event — ошибка (триггер)", () => {
    insert("event", ev);
    rejects(() => st.port.run("DELETE FROM event WHERE id='v1'"));
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 1 });
  });

  it("изменение строки event — ошибка (триггер)", () => {
    insert("event", ev);
    rejects(() => st.port.run("UPDATE event SET action='y' WHERE id='v1'"));
    expect(st.port.get("SELECT action FROM event WHERE id='v1'")).toEqual({ action: "x" });
  });

  it("seq растёт сам, повтор (origin_node_id, origin_seq) — ошибка", () => {
    insert("event", ev);
    insert("event", { ...ev, id: "v2", origin_seq: 2 });
    expect(st.port.all("SELECT seq FROM event ORDER BY seq")).toEqual([{ seq: 1 }, { seq: 2 }]);
    rejects(() => insert("event", { ...ev, id: "v3" }));
  });
});

// data-schema.md §8а: имена индексов (не автоиндексы PK/UNIQUE) — литерал.
const EXPECTED_INDEXES = [
  "assignment_one_live_owner", "assignment_task", "attempt_open", "attempt_thread", "cluster_node_live_key",
  "coordinator_session_one_active", "dispatch_open", "dispatch_thread", "event_correlation", "evidence_task",
  "inbox_pending", "outbox_due", "outbox_target", "requirement_active_code", "requirement_link_req",
  "requirement_link_task", "task_board", "task_dependency_reverse", "task_parent",
];

describe("индексы §8а", () => {
  it("имена индексов равны литералу (15 из §8а + 4 уникальных частичных)", () => {
    const rows = st.port.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual(EXPECTED_INDEXES);
  });

  const cols = (name: string) => st.port.all<{ name: string }>(`SELECT name FROM pragma_index_info('${name}') ORDER BY seqno`).map((r) => r.name);
  it("колонки индексов §8а — литералы", () => {
    expect(cols("outbox_due")).toEqual(["state", "next_at"]);
    expect(cols("outbox_target")).toEqual(["target_node_id", "state", "next_at"]);
    expect(cols("inbox_pending")).toEqual(["received_ts"]);
    expect(cols("event_correlation")).toEqual(["correlation_id"]);
    expect(cols("task_board")).toEqual(["campaign_id", "phase", "availability"]);
    expect(cols("task_parent")).toEqual(["parent_id"]);
    expect(cols("task_dependency_reverse")).toEqual(["depends_on_task_id"]);
    expect(cols("assignment_task")).toEqual(["task_id", "state"]);
    expect(cols("attempt_open")).toEqual(["execution_state"]);
    expect(cols("attempt_thread")).toEqual(["thread_node_id", "thread_id"]);
    expect(cols("dispatch_open")).toEqual(["state"]);
    expect(cols("dispatch_thread")).toEqual(["thread_node_id", "thread_id"]);
    expect(cols("requirement_link_task")).toEqual(["task_id"]);
    expect(cols("requirement_link_req")).toEqual(["requirement_id"]);
    expect(cols("evidence_task")).toEqual(["task_id"]);
    expect(cols("requirement_active_code")).toEqual(["campaign_id", "code"]);
  });

  it("частичные индексы: список по pragma_index_list.partial=1 — литерал", () => {
    const rows = st.port.all<{ name: string }>(
      "SELECT il.name AS name FROM sqlite_master m, pragma_index_list(m.name) il WHERE m.type='table' AND il.partial = 1 ORDER BY il.name",
    );
    expect(rows.map((r) => r.name)).toEqual([
      "assignment_one_live_owner", "attempt_open", "attempt_thread", "cluster_node_live_key", "coordinator_session_one_active",
      "dispatch_open", "dispatch_thread", "inbox_pending", "requirement_active_code",
    ]);
  });

  it("предикаты частичных индексов §8а — литералы", () => {
    const sql = (name: string) => (st.port.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name=?", [name]) as { sql: string }).sql;
    expect(sql("inbox_pending")).toContain("WHERE processed_at IS NULL");
    expect(sql("attempt_open")).toContain("WHERE execution_state NOT IN ('stopped','finished','failed_agent','failed_infra','superseded')");
    expect(sql("attempt_thread")).toContain("WHERE thread_id IS NOT NULL");
    expect(sql("dispatch_open")).toContain("WHERE state NOT IN ('terminal','rejected','duplicate_fenced')");
    expect(sql("dispatch_thread")).toContain("WHERE thread_id IS NOT NULL");
  });

  it("outbox_due действительно используется выборкой диспетчера", () => {
    const plan = st.port.all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT id FROM outbox WHERE state='pending' AND next_at <= 5");
    expect(plan.map((r) => r.detail).join(" ")).toContain("outbox_due");
  });
});

describe("ссылки-заместители ref_state/ref_note (R03-05)", () => {
  const tables: [string, Record<string, SqlValue>][] = [
    ["project_binding", { id: "b1", project_id: "p1", node_id: "n1", bb_project_id: "bp1", state: "ok" }],
    ["coordinator_session", { id: "s1", campaign_id: "c1", generation: 1, state: "active" }],
    ["execution_attempt", { id: "e1", task_id: "t1", assignment_id: "a1", attempt_no: 1, node_id: "n1", fence_epoch: 1, fence_attempt: 1, execution_state: "queued" }],
    ["remote_dispatch", { dispatch_id: "d1", cluster_id: "cl1", assignment_id: "a1", attempt_id: "e1", epoch: 1, fence_epoch: 1, fence_attempt: 1, correlation_id: "co", payload_hash: "h", side: "controller", state: "intent" }],
    ["evidence", { id: "x1", task_id: "t1", level: "claimed", applicability: "current", result: "pass" }],
  ];

  it.each(tables)("%s: по умолчанию ref_state='ok', ref_note NULL; 'unavailable' и 'replaced' допустимы", (table, row) => {
    insert(table, row);
    const key = Object.keys(row)[0] as string;
    expect(st.port.get(`SELECT ref_state, ref_note FROM ${table}`)).toEqual({ ref_state: "ok", ref_note: null });
    st.port.run(`UPDATE ${table} SET ref_state='unavailable', ref_note='тред удалён' WHERE ${key}=?`, [row[key] as SqlValue]);
    st.port.run(`UPDATE ${table} SET ref_state='replaced' WHERE ${key}=?`, [row[key] as SqlValue]);
    expect(st.port.get(`SELECT ref_state, ref_note FROM ${table}`)).toEqual({ ref_state: "replaced", ref_note: "тред удалён" });
  });

  it.each(tables)("%s: ref_state вне словаря и NULL — ошибка", (table, row) => {
    rejects(() => insert(table, { ...row, ref_state: "gone" }));
    rejects(() => insert(table, { ...row, ref_state: null }));
  });

  it("evidence хранит тред парой thread_node_id/thread_id, колонки thread_ref нет", () => {
    const names = st.port.all<{ name: string }>("SELECT name FROM pragma_table_info('evidence')").map((r) => r.name);
    expect(names).toContain("thread_node_id");
    expect(names).toContain("thread_id");
    expect(names).not.toContain("thread_ref");
  });

  it("context_bundle_item хранит version, commit и hash отдельными колонками", () => {
    const names = st.port.all<{ name: string }>("SELECT name FROM pragma_table_info('context_bundle_item')").map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["version", "commit", "hash"]));
  });
});

describe("узаконенные ограничения (§8а) и защитные свойства", () => {
  it("project_binding.git_transport: NULL допустим, значение вне словаря — нет", () => {
    insert("project_binding", { id: "b1", project_id: "p1", node_id: "n1", bb_project_id: "bp1", state: "ok", git_transport: null });
    rejects(() => insert("project_binding", { id: "b2", project_id: "p1", node_id: "n1", bb_project_id: "bp2", state: "ok", git_transport: "ftp" }));
  });

  it("requirement: код уникален только среди активных; после withdrawn заводится заново", () => {
    const rq = (id: string, status: string) => ({ id, campaign_id: "c1", code: "R18", text: "т", status });
    insert("requirement", rq("q1", "active"));
    rejects(() => insert("requirement", rq("q2", "active")));
    insert("requirement", rq("q3", "withdrawn"));
    insert("requirement", rq("q4", "withdrawn"));
    st.port.run("UPDATE requirement SET status='withdrawn' WHERE id='q1'");
    insert("requirement", rq("q5", "active"));
  });

  it("M19: host_environment — env_mode только P|G, isolation только gateway_only|enforced", () => {
    const he = (env_mode: string, isolation: string, host_id = "h1") => ({ node_id: "n1", host_id, env_mode, isolation, at: 1 });
    insert("host_environment", he("P", "gateway_only"));
    insert("host_environment", he("G", "enforced", "h2"));
    rejects(() => insert("host_environment", he("X", "enforced", "h3")));
    rejects(() => insert("host_environment", he("P", "none", "h4")));
  });

  it("M22: agent_profile.slug уникален", () => {
    const ap = (id: string, slug: string) => ({ id, name: "n", slug, department: "hq", kind: "specialist" });
    insert("agent_profile", ap("a1", "sl"));
    rejects(() => insert("agent_profile", ap("a2", "sl")));
    insert("agent_profile", ap("a3", "other"));
  });

  it("M23: approval.nonce уникален", () => {
    const ap = (command_id: string, nonce: string) => ({ command_id, env_mode: "P", payload_hash: "h", nonce, not_after: 9, proof_kind: "passphrase_scrypt" });
    insert("approval", ap("c1", "nn"));
    rejects(() => insert("approval", ap("c2", "nn")));
    insert("approval", ap("c3", "n2"));
  });

  it("M44: rev по умолчанию 1 у изменяемых сущностей", () => {
    insert("task", task());
    insert("campaign", { id: "c1", title: "К", state: "draft" });
    expect(st.port.get("SELECT rev FROM task")).toEqual({ rev: 1 });
    expect(st.port.get("SELECT rev FROM campaign")).toEqual({ rev: 1 });
  });

  it("M46: UNIQUE(campaign_id, generation) у coordinator_session даже для ушедших сессий", () => {
    const cs = (id: string, generation: number, state: string) => ({ id, campaign_id: "c1", generation, state });
    insert("coordinator_session", cs("s1", 1, "retired"));
    rejects(() => insert("coordinator_session", cs("s2", 1, "retired")));
    insert("coordinator_session", cs("s3", 2, "retired"));
  });

  it("M43: task.priority — INTEGER, plan_rev по умолчанию 0, priority по умолчанию 0", () => {
    insert("task", task());
    expect(st.port.get("SELECT priority, plan_rev, typeof(priority) AS tp FROM task")).toEqual({ priority: 0, plan_rev: 0, tp: "integer" });
    const info = st.port.get<{ type: string }>("SELECT type FROM pragma_table_info('task') WHERE name='priority'");
    expect(info).toEqual({ type: "INTEGER" });
  });
});

describe("журнал: обход через INSERT OR REPLACE (D2)", () => {
  const ev = { id: "v1", origin_node_id: "n1", origin_seq: 1, source_ts: 1, received_ts: 1, confidence: "observed", action: "x", result: "ok" };
  const replace = (row: Record<string, SqlValue>) => {
    const all = { ...AUDIT, ...row };
    const cols = Object.keys(all);
    st.port.run(`INSERT OR REPLACE INTO event (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(all));
  };

  it("замена по seq запрещена, строка не изменилась", () => {
    insert("event", ev);
    rejects(() => replace({ ...ev, seq: 1, result: "HACK" }));
    expect(st.port.get("SELECT result FROM event WHERE seq=1")).toEqual({ result: "ok" });
  });

  it("m01: замена по одному только id (seq и пара другие) запрещена", () => {
    insert("event", ev);
    rejects(() => replace({ ...ev, origin_seq: 9, result: "HACK" }));
    expect(st.port.get("SELECT COUNT(*) AS n, MIN(result) AS r FROM event")).toEqual({ n: 1, r: "ok" });
  });

  it("m03: замена по одному только seq (id и пара другие) запрещена", () => {
    insert("event", ev);
    rejects(() => replace({ ...ev, seq: 1, id: "v9", origin_seq: 9, result: "HACK" }));
    expect(st.port.get("SELECT COUNT(*) AS n, MIN(result) AS r FROM event")).toEqual({ n: 1, r: "ok" });
  });

  it("OR IGNORE и ON CONFLICT DO NOTHING на event тоже отвергаются (решение: дедупликация — SELECT по паре, затем INSERT)", () => {
    insert("event", ev);
    rejects(() => st.port.run("INSERT OR IGNORE INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES ('v1','n1',1,1,1,'observed','x','ok',1,1,'t')"));
    rejects(() => st.port.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES ('v1','n1',1,1,1,'observed','x','ok',1,1,'t') ON CONFLICT DO NOTHING"));
    const dup = st.port.get<{ id: string }>("SELECT id FROM event WHERE origin_node_id='n1' AND origin_seq=1");
    expect(dup).toEqual({ id: "v1" });
  });

  it("inbox, outbox, command_log: ON CONFLICT DO NOTHING работает (0 изменённых строк, без ошибки)", () => {
    const a = "created_at, updated_at, created_by";
    const cases: [string, string][] = [
      ["inbox", `INSERT INTO inbox (id, source, source_key, payload_json, received_ts, ${a}) VALUES (?, 'bb', 'k1', '{}', 1, 1, 1, 't') ON CONFLICT(source, source_key) DO NOTHING`],
      ["outbox", `INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, ${a}) VALUES (?, 'spawn', 'mutating', '{}', 'dk', 'pending', 1, 1, 't') ON CONFLICT(dedupe_key) DO NOTHING`],
      ["command_log", `INSERT INTO command_log (command_id, name, ${a}) VALUES (?, 'x', 1, 1, 't') ON CONFLICT(command_id) DO NOTHING`],
    ];
    for (const [table, sql] of cases) {
      const key = table === "command_log" ? "c1" : "i1";
      expect(st.port.run(sql, [key]).changes).toBe(1);
      const again = table === "command_log" ? "c1" : "i2";
      expect(st.port.run(sql, [again]).changes).toBe(0);
      expect(st.port.get(`SELECT COUNT(*) AS n FROM ${table}`)).toEqual({ n: 1 });
    }
  });

  it("замена по id и по (origin_node_id, origin_seq) запрещена", () => {
    insert("event", ev);
    rejects(() => replace({ ...ev, result: "HACK" }));
    rejects(() => replace({ ...ev, id: "v2", result: "HACK" }));
    expect(st.port.get("SELECT COUNT(*) AS n, MIN(result) AS r FROM event")).toEqual({ n: 1, r: "ok" });
  });

  it("INSERT OR IGNORE / REPLACE новой записи — обычная вставка, последовательность не рвётся", () => {
    insert("event", ev);
    replace({ ...ev, id: "v2", origin_seq: 2 });
    expect(st.port.all("SELECT seq, id FROM event ORDER BY seq")).toEqual([{ seq: 1, id: "v1" }, { seq: 2, id: "v2" }]);
  });
});
