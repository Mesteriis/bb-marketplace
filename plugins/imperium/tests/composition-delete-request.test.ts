import { afterEach, beforeEach, expect, it } from "vitest";
import { graphBuilderEnabled, setGraphBuilderEnabled } from "../src/adapters/bb/code-graph/settings.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { appendEvent, verifyJournal } from "../src/core/storage/journal.ts";
import { readChanges } from "../src/core/application/view/pipeline-changes-read.ts";
import { readJournal } from "../src/core/application/view/journal-read.ts";
import { deleteRequest, describeRequestDeletion, requestDeletionTables } from "../src/core/storage/delete-request.ts";

import { stopFirstTurn } from "../src/core/orchestration/pipeline/main-thread.ts";
import { jsonRefColumns, REQUEST_JSON_REFS } from "../src/core/storage/delete-request-json-refs.ts";
import { CAMPAIGN_REFS, REQUEST_PROJECT_TABLES, REQUEST_RULES } from "../src/core/storage/delete-request-owners.ts";

let st: TestStorage;
let uow: UnitOfWork;

beforeEach(() => {
  st = createTestStorage();
  const setup = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 1 });
  if (!setup.ok) throw Error("Не удалось подготовить базу теста");
  uow = createUnitOfWork(st.port, () => null);
  st.port.run("INSERT INTO project(id,name,created_at,updated_at,created_by) VALUES ('p','Проект',1,1,'seed')");
  st.port.run(`INSERT INTO campaign(id,project_id,title,state,created_at,updated_at,created_by) VALUES
    ('request-erase','p','Пробная заявка','active',1,1,'seed'), ('remain','p','Сохранить','active',1,1,'seed')`);
  st.port.run(`INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES
    ('card-erase','request-erase','p','Лишняя карточка','cancelled','runnable',1,1,'seed'),
    ('keep-card','remain','p','Сохранить','cancelled','runnable',1,1,'seed')`);
  st.port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,seq,main_thread,created_at,updated_at,created_by)
    VALUES ('request-erase','pipe',1,'imperium/request-erase','stopped',1,'thread-erase',1,1,'seed')`);
});
afterEach(() => st.close());

function remove(id = "request-erase") {
  return uow.run(tx => deleteRequest(tx, id, { now: 10, actor: "owner" }), { immediate: true });
}

it("сохраняет настройку построителя машины с именем удаляемой заявки", () => {
  expect(uow.run(tx => setGraphBuilderEnabled(tx, "request-erase", "fixture-builder", false, "owner", 1)).ok).toBe(true);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(graphBuilderEnabled(st.port, "request-erase", "fixture-builder")).toBe(false);
});

it("удаляет заявку, её ссылки и квитанции, оставляя проверяемую цепочку", () => {
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('forecast:request-erase','{}',1,1,'seed'), ('watch:tries:card-erase:1','{}',1,1,'seed'), ('forecast:remain','{}',1,1,'seed')`);
  st.port.run(`INSERT INTO command_log(command_id,name,outcome_json,created_at,updated_at,created_by)
    VALUES ('old-command','task.update','{}',1,1,'seed')`);
  expect(uow.run(tx => appendEvent(tx, { id: "ev", originNodeId: "node", actor: { kind: "user", id: "owner" },
    action: "task.update", reason: "Скрытый текст", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1,
    commandId: "old-command", correlationId: "co", entityRefs: [
      { type: "task", id: "card-erase", rev: 1 }, { type: "project", id: "p", rev: 1 },
    ], payload: { text: "Скрытый текст" } }))).toMatchObject({ ok: true });
  expect(describeRequestDeletion(st.port, "request-erase")).toMatchObject({
    ok: true, title: "Пробная заявка", cards: 1, threads: ["thread-erase"],
  });
  const original = st.port.get("SELECT * FROM event WHERE id='ev'");
  expect(remove()).toMatchObject({ ok: true, value: { ok: true } });
  expect(remove()).toMatchObject({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "remain" }]);
  expect(st.port.all("SELECT id FROM task ORDER BY id")).toEqual([{ id: "keep-card" }]);
  expect(st.port.get("SELECT name,actor_json,outcome_json FROM command_log WHERE command_id='old-command'")).toEqual({ name: "request_deleted", actor_json: null, outcome_json: '{"request_hash":""}' });
  expect(st.port.get("SELECT key FROM meta WHERE key LIKE '%-erase%'")).toBeUndefined();
  expect(st.port.get("SELECT * FROM event WHERE id='ev'")).toEqual(original);
  expect(verifyJournal(uow, { full: true }).ok).toBe(true);
  expect(readJournal(st.port, new Set(["p"]), { projectId: "p" })).toMatchObject({ ok: true, value: { rows: [] } });
});

it("при удалении заявки убирает исходные сверки и основания ревью только этой заявки", () => {
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('pipeline:card-check-baseline:request-erase:one','{}',1,1,'seed'),
    ('pipeline:card-check-base:card-erase','{}',1,1,'seed'),
    ('pipeline:card-check-reviewed:card-erase','{}',1,1,'seed'),
    ('pipeline:card-check-baseline:remain:two','{}',1,1,'seed'),
    ('pipeline:card-check-base:keep-card','{}',1,1,'seed'),
    ('pipeline:card-check-reviewed:keep-card','{}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT key FROM meta WHERE key LIKE 'pipeline:card-check-%' ORDER BY key")).toEqual([
    { key: "pipeline:card-check-base:keep-card" },
    { key: "pipeline:card-check-baseline:remain:two" },
    { key: "pipeline:card-check-reviewed:keep-card" },
  ]);
});

it.each([
  ["running", "run_not_closed"], ["paused", "run_not_closed"], ["waiting_owner", "run_not_closed"],
] as const)("отказывает в состоянии %s", (state, code) => {
  st.port.run("UPDATE pipeline_run SET state=? WHERE campaign_id='request-erase'", [state]);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code } });
});

it("не удаляет доделываемую заявку, после остановки удаляет её запись режима", () => {
  st.port.run("UPDATE pipeline_run SET state='running',finish_started=1 WHERE campaign_id='request-erase'");
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "run_not_closed" } });
  st.port.run("UPDATE pipeline_run SET state='stopped',finish_started=0 WHERE campaign_id='request-erase'");
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.get("SELECT finish_started FROM pipeline_run WHERE campaign_id='request-erase'")).toBeUndefined();
});

it("отказывает при неизвестном исходе внешней операции", () => {
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('x','thread.spawn','mutating','{"metadata":{"runId":"request-erase"}}','spawn-main:request-erase','unknown',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("при откате ни одна запись заявки не исчезает", () => {
  st.port.run(`CREATE TRIGGER no_delete_request BEFORE DELETE ON campaign BEGIN SELECT RAISE(ABORT,'отказ'); END`);
  expect(remove()).toMatchObject({ ok: false });
  expect(st.port.get("SELECT id FROM task WHERE id='card-erase'")).toEqual({ id: "card-erase" });
  expect(st.port.get("SELECT value FROM meta WHERE key='request:erase-in-progress'")).toBeUndefined();
});

it("старую кампанию со всеми отменёнными задачами можно удалить", () => {
  expect(remove("remain")).toMatchObject({ ok: true, value: { ok: true } });
  expect(st.port.get("SELECT id FROM task WHERE id='keep-card'")).toBeUndefined();
});

it("каждая таблица имеет явное решение об очистке", () => {
  const tables = st.port.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").map(row => row.name);
  expect([...requestDeletionTables].sort()).toEqual(tables);
});

const JSON_HANDLED_ELSEWHERE: Readonly<Record<string, string>> = {
  "permission_grant.scope_json": "принадлежность разрешения",
  "special_assignment.subject_json": "принадлежность назначения",
  "outbox.payload_json": "принадлежность намерения",
  "inbox.payload_json": "принадлежность наблюдения",
  "command_log.outcome_json": "квитанция",
  "command_log.actor_json": "квитанция",
  "event.entity_refs_json": "хеш-цепочка журнала",
  "event.payload_json": "хеш-цепочка журнала",
  "event.actor_json": "хеш-цепочка журнала",
  "event.permission_json": "хеш-цепочка журнала",
  "meta.value": "правила ключей",
};

it("решение о каждой ссылочной колонке сверено со схемой", async () => {
  const policies = new Map<string, Record<string, string>>([["campaign", { contract_rev_id: CAMPAIGN_REFS.contract_rev_id }]]);
  for (const rule of REQUEST_RULES) policies.set(rule[0], Object.assign({}, ...rule.slice(1)));
  const lines = [...requestDeletionTables].sort().map(table => {
    const policy = policies.get(table) ?? {};
    const json = REQUEST_JSON_REFS[table] ?? [];
    const columns = st.port.all<{ name: string }>(`PRAGMA table_info(${table})`).map(({ name }) => name);
    for (const field of [...Object.keys(policy), ...jsonRefColumns(json)]) expect(columns, table).toContain(field);
    const constraints = st.port.all<{ from: string; to: string; table: string }>(`PRAGMA foreign_key_list(${table})`);
    const classified = columns.map(name => {
      const explicit = policy[name] ?? JSON_HANDLED_ELSEWHERE[`${table}.${name}`];
      const paths = json.filter(([column]) => column === name).map(([, path, type, when]) =>
        `${path} → ${type}${when ? ` (${when.join(" ")})` : ""}`);
      if (paths.length) return `${name}={${paths.join("; ")}}`;
      if (explicit) return `${name}=${explicit}`;
      if (name === "project_id" && REQUEST_PROJECT_TABLES.has(table)) return `${name}=проверка проекта`;
      return name.endsWith("_json") ? `${name}=без входящих ссылок` : name;
    });
    const declared = constraints.map(row => `${row.from} → ${row.table}.${row.to}`);
    return `${table}: ${[...classified, ...declared].join(", ")}`.trimEnd();
  });
  await expect(lines.join("\n") + "\n").toMatchFileSnapshot("./fixtures/request-deletion-columns.txt");
});

it("прямое удаление проверок запрещено, удаление заявки снимает только её записи", () => {
  for (const [id, task] of [["erase-check", "card-erase"], ["keep-check", "keep-card"]] as const) {
    st.port.run(`INSERT INTO check_run(run_id,task_id,attempt_id,run_no,command_id,candidate,simulated,complete,version_sources_json,created_at,updated_at,created_by)
      VALUES (?,?,'test',1,'cmd',NULL,0,0,'{}',1,1,'seed')`, [id, task]);
    st.port.run(`INSERT INTO check_run_basis(subject_kind,subject_id,run_id,run_no,created_at,updated_at,created_by)
      VALUES ('review',?,?,1,1,1,'seed')`, [task, id]);
  }
  expect(() => st.port.run("DELETE FROM check_run_basis")).toThrow("check_run_basis is append-only");
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT run_id FROM check_run_basis")).toEqual([{ run_id: "keep-check" }]);
  expect(st.port.all("SELECT run_id FROM check_run")).toEqual([{ run_id: "keep-check" }]);
  expect(() => st.port.run("DELETE FROM check_run")).toThrow("check_run is append-only");
});

it("после удаления последней заявки курсор растёт и окно перечитывает список", () => {
  expect(readChanges(st.port, null, () => true)).toEqual({ seq: 1, runs: ["request-erase"], pipelines: false, list: true });
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(readChanges(st.port, 1, () => true)).toEqual({ seq: 2, runs: [], pipelines: false, list: true });
  expect(readChanges(st.port, 2, () => true)).toEqual({ seq: 2, runs: [], pipelines: false, list: false });
});

it("отказывает при начатой уборке тредов", () => {
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('tidy','thread.archive','idempotent','{"threadId":"thread-erase","campaignId":"request-erase"}','pipeline:tidy:delivery:thread-erase','pending',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("архив импорта не считается отметкой живой заявки", () => {
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('imported-request:history:p:%22Архив%22','{"run":{"description":"request-erase"}}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT value FROM meta WHERE key LIKE 'imported-request:%'")).toEqual([{ value: '{"run":{"description":"request-erase"}}' }]);
});

it("удаляет квитанцию агента из треда удаляемой заявки", () => {
  st.port.run(`INSERT INTO command_log(command_id,name,outcome_json,actor_json,created_at,updated_at,created_by)
    VALUES ('receipt','result.report','{}','{"kind":"agent","id":"thread-erase","thread_ref":{"localId":"thread-erase"}}',1,1,'thread-erase')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT command_id,name FROM command_log")).toEqual([{ command_id: "receipt", name: "request_deleted" }]);
});

it("не удаляет заявку с невыясненным удалённым запуском", () => {
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES ('attempt-erase','card-erase','assignment-erase',1,'node',1,1,'stopped',1,1,'seed')`);
  st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
    VALUES ('dispatch-erase','cluster','assignment-erase','attempt-erase',1,1,1,'remote-start','hash','controller','unknown',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("для нескольких скрытых событий заявки сохраняет только одну отметку", () => {
  for (const id of ["event-one", "event-two"]) {
    expect(uow.run(tx => appendEvent(tx, { id, originNodeId: "node", actor: { kind: "user", id: "owner" },
      action: "task.update", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1,
      correlationId: id, entityRefs: [{ type: "task", id: "card-erase", rev: 1 }] }))).toMatchObject({ ok: true });
  }
  expect(remove()).toMatchObject({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT value FROM meta WHERE key LIKE 'request-deleted:event:%'")).toEqual([{ value: '{"hidden":[1,2],"redacted":[]}' }]);
  expect(readJournal(st.port, new Set(["p"]), { projectId: "p" })).toMatchObject({ ok: true, value: { rows: [] } });
});

it("correlation_id и causation_id не дают права удалить соседнюю работающую заявку", () => {
  st.port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES ('remain','pipe',1,'imperium/remain','running',2,1,1,'seed')`);
  st.port.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
    VALUES ('keep-card','remain','work','work',1,1,1,'seed')`);
  const alive = () => [
    st.port.get("SELECT * FROM pipeline_run WHERE campaign_id='remain'"),
    st.port.get("SELECT * FROM pipeline_card WHERE task_id='keep-card'"),
  ];
  const before = alive();
  expect(uow.run(tx => appendEvent(tx, { id: "stop-a", originNodeId: "node", actor: { kind: "user", id: "owner" },
    action: "pipeline.run.stop", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1,
    correlationId: "remain", causationId: "keep-card", entityRefs: [{ type: "pipeline_run", id: "request-erase", rev: 1 }],
  }))).toMatchObject({ ok: true });
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(alive()).toEqual(before);
});

it("структурная принадлежность сохраняет ссылки и свободный текст соседней заявки побайтно", () => {
  st.port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES ('remain','pipe',1,'imperium/remain','running',2,1,1,'seed')`);
  st.port.run("UPDATE task SET phase='work' WHERE id='keep-card'");
  const fixtures = [
    `INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
      VALUES ('keep-send','thread.spawn','mutating','{"metadata":{"runId":"remain"},"firstMessage":"По образцу request-erase"}','spawn-main:remain:keep-send','pending',1,1,'seed')`,
    `INSERT INTO inbox (id,source,source_key,payload_json,received_ts,created_at,updated_at,created_by)
      VALUES ('keep-inbox','bb','keep-observation','{"kind":"unknown","text":"request-erase"}',1,1,1,'seed')`,
    `INSERT INTO command_log (command_id,name,outcome_json,created_at,updated_at,created_by)
      VALUES ('keep-command','task.update','{"result":{"entity_refs":[{"type":"task","id":"keep-card"}],"note":"request-erase"}}',1,1,'seed')`,
    `INSERT INTO permission_grant (id,subject,permission,scope_json,granted_by,created_at,updated_at,created_by)
      VALUES ('keep-grant','user','campaign.view','{"campaign":"remain","comment":"request-erase"}','seed',1,1,'seed')`,
    `INSERT INTO special_assignment (id,kind,subject_json,state,package_json,created_at,updated_at,created_by)
      VALUES ('keep-special','checking','{"task":"keep-card"}','new','{"text":"request-erase"}',1,1,'seed')`,
    `INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES
      ('pipeline:note:remain','request-erase',1,1,'seed'),
      ('imported-request:sample:p:%22Образец%22','{"run":{"description":"request-erase"}}',1,1,'seed')`,
    `INSERT INTO decision (id,campaign_id,kind,subject_json,authorized_by,decided_at,created_at,updated_at,created_by)
      VALUES ('keep-decision','remain','decision','{"from":"request-erase"}','seed',1,1,1,'seed')`,
  ];
  for (const statement of fixtures) st.port.run(statement);
  const tables = fixtures.map(statement => /^INSERT INTO (\w+)/.exec(statement)![1]!);
  const related = () => [st.port.get("SELECT * FROM pipeline_run WHERE campaign_id='remain'"), st.port.get("SELECT * FROM task WHERE id='keep-card'")];
  const other = () => [related(), ...tables.map(table => table === "meta"
    ? st.port.all("SELECT * FROM meta WHERE key IN ('pipeline:note:remain','imported-request:sample:p:%22Образец%22')")
    : st.port.all(`SELECT * FROM ${table}`))];
  const before = other();
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(other()).toEqual(before);
});

it("при удалении заявки исчезает и сохранённая сводка проверки", () => {
  st.port.run(`INSERT INTO check_run(run_id,task_id,attempt_id,run_no,command_id,candidate,simulated,complete,version_sources_json,created_at,updated_at,created_by)
    VALUES ('removed-check','card-erase','attempt-erase',1,'cmd',NULL,0,0,'{}',1,1,'seed')`);
  st.port.run(`INSERT INTO check_command_output(run_id,criterion_id,command,exit_code,timed_out,tail,duration_ms,created_at,updated_at,created_by,digest_json)
    VALUES ('removed-check','removed-criterion','npm test',1,0,'',12,1,1,'seed','{"failed":1}')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT digest_json FROM check_command_output WHERE run_id='removed-check'")).toEqual([]);
});

it("общее событие остаётся видимым, но без текста удалённой заявки", () => {
  expect(uow.run(tx => appendEvent(tx, { id: "shared", originNodeId: "node", actor: { kind: "user", id: "owner" },
    action: "task.update", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1,
    correlationId: "co", reason: "Текст удалённой заявки", entityRefs: [
      { type: "task", id: "card-erase", rev: 1 }, { type: "task", id: "keep-card", rev: 1 }, { type: "project", id: "p", rev: 1 },
    ], payload: { text: "Текст удалённой заявки" } }))).toMatchObject({ ok: true });
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(readJournal(st.port, new Set(["p"]), { projectId: "p" })).toMatchObject({
    ok: true, value: { rows: [{ id: "shared", reason: null }] },
  });
});

it("не удаляет строку с противоречивыми внешними ключами двух заявок", () => {
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES ('other-attempt','keep-card','other-assignment',1,'node',1,1,'stopped',1,1,'seed')`);
  st.port.run(`INSERT INTO check_run(run_id,task_id,attempt_id,run_no,command_id,candidate,simulated,complete,version_sources_json,created_at,updated_at,created_by)
    VALUES ('bad-check','card-erase','other-attempt',1,'cmd',NULL,0,0,'{}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
  expect(st.port.get("SELECT task_id FROM check_run WHERE run_id='bad-check'")).toEqual({ task_id: "card-erase" });
  expect(st.port.get("SELECT id FROM campaign WHERE id='request-erase'")).toEqual({ id: "request-erase" });
});

it.each([
  ["criterion_check", "criterion_id", "'a',1,'file','exists',NULL"],
  ["criterion_command", "criterion_id", "'a',1,'true'"],
  ["check_run", "run_id", "'a','task','attempt',1,'cmd',NULL,0,0,'{}'"],
  ["check_result", "run_id", "'a','criterion',1,'проверка','pass',NULL,NULL,NULL,NULL"],
  ["check_command_output", "run_id", "'a','criterion','true',0,0,'',1"],
  ["check_run_basis", "subject_id", "'review','a','run',1"],
] as const)("схема 20 защищает %s от замены через rowid", (table, key, values) => {
  st.port.run(`INSERT INTO ${table} VALUES (${values},1,1,'seed'${table === "check_run" || table === "check_command_output" ? ",NULL" : ""})`);
  const columns = st.port.all<{ name: string }>(`PRAGMA table_info(${table})`).map(({ name }) => name);
  const clone = columns.map(column => column === key ? "'b'" : table === "check_run" && column === "run_no" ? "2" : column).join(",");
  expect(() => st.port.run(`INSERT OR REPLACE INTO ${table} (rowid,${columns.join(",")}) SELECT rowid,${clone} FROM ${table}`)).toThrow(`${table} is append-only`);
  expect(st.port.all(`SELECT ${key} AS id FROM ${table}`)).toEqual([{ id: "a" }]);
});

it.each(["pending", "inflight", "unknown"])("блокирует остановку прежнего главного треда в состоянии %s", state => {
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('pipeline:change-intake:request-erase','{"cursors":[{"threadId":"previous-main","afterSeq":1,"through":5,"failed":false}]}',1,1,'seed')`);
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('stop-main','thread.stop','idempotent','{"threadId":"previous-main","firstTurnOnly":true}','main:quiet:previous-main:1',?,1,1,'pipeline')`, [state]);
  st.port.run(`INSERT INTO outbox_origin(outbox_id,origin_kind,step,node_id,created_at,updated_at,created_by)
    VALUES ('stop-main','internal','main_thread','node',1,1,'pipeline')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("блокирует любое ожидающее намерение с установленным владельцем", () => {
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('queued','thread.send','mutating','{"threadId":"thread-erase"}','sample','pending',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("отказывает при несовпадении проекта строки и проекта её заявки", () => {
  st.port.run("INSERT INTO project(id,name,created_at,updated_at,created_by) VALUES ('q','Другой',1,1,'seed')");
  st.port.run("UPDATE task SET project_id='q' WHERE id='card-erase'");
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
  expect(st.port.get("SELECT project_id FROM task WHERE id='card-erase'")).toEqual({ project_id: "q" });
});

it("сохраняет пакет контекста, пока на него ссылается назначение другой заявки", () => {
  st.port.run(`INSERT INTO context_bundle(id,task_id,state,created_at,updated_at,created_by)
    VALUES ('old-context','card-erase','current',1,1,'seed')`);
  st.port.run(`INSERT INTO assignment(id,task_id,profile_revision_id,assignee_node_id,context_bundle_id,authority_json,
    state,retry_on_absence,side_effecting,created_at,updated_at,created_by)
    VALUES ('other-assignment','keep-card','profile','node','old-context','{}','active',0,0,1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
  expect(st.port.get("SELECT context_bundle_id FROM assignment WHERE id='other-assignment'")).toEqual({ context_bundle_id: "old-context" });
});

it("убирает все формы служебных меток заявки и оставляет метку соседа", () => {
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES ('attempt-erase','card-erase','a0',1,'node',1,1,'stopped',1,1,'seed')`);
  st.port.run("INSERT INTO project_passport(project_id,updated_at,updated_by) VALUES ('p',1,'seed')");
  st.port.run("INSERT INTO project_rule(project_id,id,state,text,rev) VALUES ('p','fixed-rule','active','Проверяй закрытие',1)");
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('specialist:card-erase','{}',1,1,'seed'), ('pipeline:whole-check:request-erase:head','{}',1,1,'seed'),
    ('pipeline:whole-check:request-erase:passport-base','base',1,1,'seed'), ('pipeline:whole-check:request-erase:passport-pending','{}',1,1,'seed'),
    ('pipeline:change-intake:request-erase','{}',1,1,'seed'), ('attempt-role:attempt-erase','{}',1,1,'seed'),
    ('attempt-role-catalog:attempt-erase','{}',1,1,'seed'), ('attempt-role-pending:attempt-erase','{}',1,1,'seed'),
    ('attempt-role-report:attempt-erase','{}',1,1,'seed'), ('specialist:keep-card','{}',1,1,'seed'),
    ('watch:tries:launch:card-erase:1','1',1,1,'seed'),
    ('task_graph_rev:request-erase','2',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT key FROM meta WHERE key LIKE '%-erase%' OR key LIKE 'specialist:%'"))
    .toEqual([{ key: "specialist:keep-card" }]);
  expect(st.port.all("SELECT project_id FROM project_passport")).toEqual([{ project_id: "p" }]);
  expect(st.port.all("SELECT project_id,id,text FROM project_rule")).toEqual([{ project_id: "p", id: "fixed-rule", text: "Проверяй закрытие" }]);
});

it("закрытую заявку можно удалить, пока сверка ищет поздний тред после подтверждённого отсутствия", () => {
  st.port.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
    VALUES ('card-erase','request-erase','build','work',1,1,1,'seed')`);
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES ('attempt-erase','card-erase','a0',1,'node',1,1,'failed_infra',1,1,'seed')`);
  st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
    VALUES ('late-erase','cl','a0','attempt-erase',1,1,1,'launch-erase','hash','executor','unknown',1,1,'seed')`);
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('spawn-erase','thread.spawn','mutating','{"metadata":{"attemptId":"attempt-erase"}}','dispatch:spawn:late-erase','unknown',1,1,'seed')`);
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('dispatch_card_absence:late-erase','1',1,1,'seed'), ('dispatch_card_list:late-erase','ids',1,1,'seed'),
    ('dispatch_first_miss:late-erase','1',1,1,'seed'), ('dispatch_retry_from:attempt-erase','late-erase',1,1,'seed'),
    ('dispatch_card_list:other-dispatch','ids',1,1,'seed')`);
  expect(describeRequestDeletion(st.port, "request-erase")).toEqual({ ok: false, code: "effect_unsettled" });
  expect(uow.run(tx => appendEvent(tx, { id: "absent", originNodeId: "node", actor: { kind: "system", id: "orchestration" },
    action: "dispatch.absent_confirmed", result: "absent_confirmed", confidence: "reconciled", sourceTs: 2, receivedTs: 2,
    correlationId: "launch-erase", entityRefs: [{ type: "remote_dispatch", id: "late-erase", rev: 1 }] })).ok).toBe(true);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT 1 FROM outbox WHERE id = 'spawn-erase'")).toEqual([]);
  expect(st.port.all("SELECT key FROM meta WHERE key LIKE 'dispatch_%' ORDER BY key"))
    .toContainEqual({ key: "dispatch_card_list:other-dispatch" });
  expect(st.port.all("SELECT key FROM meta WHERE key LIKE '%-erase' AND key LIKE 'dispatch_%'")).toEqual([]);
});

it("убирает inbox для всех штатных видов BB по треду или попытке", () => {
  const events = [
    "thread.created", "thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived", "thread.deleted",
    "interaction.pending", "message.queued", "message.dispatched", "message.cancelled", "turn.failed",
    "experimental_thread.events", "experimental_thread.parentChanged", "experimental_thread.read", "experimental_thread.settled",
  ];
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES ('attempt-erase','card-erase','a0',1,'node',1,1,'stopped',1,1,'seed')`);
  for (const kind of events) for (const ref of [{ threadId: "thread-erase" }, { attemptId: "attempt-erase" }]) {
    const id = kind + ":" + Object.keys(ref)[0];
    st.port.run(`INSERT INTO inbox(id,source,source_key,payload_json,received_ts,created_at,updated_at,created_by)
      VALUES (?,'bb',?,?,1,1,1,'seed')`, [id, id, JSON.stringify({ kind, ...ref })]);
  }
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.all("SELECT id FROM inbox")).toEqual([]);
});

it("заменяет квитанцию истории схемы 19, у которой область есть только в событии", () => {
  expect(uow.run(tx => appendEvent(tx, { id: "history-event", originNodeId: "node", actor: { kind: "user", id: "owner" },
    action: "task.update", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1,
    correlationId: "history", entityRefs: [{ type: "task", id: "card-erase", rev: 1 }] }))).toMatchObject({ ok: true });
  st.port.run(`INSERT INTO command_log(command_id,name,outcome_json,created_at,updated_at,created_by)
    VALUES ('old-history','view.history','{"request_hash":"old-hash","result":{"status":"ok","entity_refs":[{"type":"event","id":"history-event","rev":1}],"event_id":"read-event"}}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.get("SELECT name,outcome_json FROM command_log WHERE command_id='old-history'"))
    .toEqual({ name: "request_deleted", outcome_json: '{"request_hash":"old-hash"}' });
});

it("заменяет квитанцию пустой истории схемы 19 по задаче в событии чтения", () => {
  expect(uow.run(tx => appendEvent(tx, { id: "empty-read", originNodeId: "node", actor: { kind: "user", id: "owner" },
    action: "view.history", result: "ok", confidence: "observed", sourceTs: 1, receivedTs: 1, commandId: "empty-history",
    correlationId: "history", entityRefs: [], payload: { task: "card-erase" } }))).toMatchObject({ ok: true });
  st.port.run(`INSERT INTO command_log(command_id,name,outcome_json,created_at,updated_at,created_by)
    VALUES ('empty-history','view.history','{"request_hash":"old-hash","result":{"status":"ok","entity_refs":[],"event_id":"empty-read"}}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.get("SELECT name,outcome_json FROM command_log WHERE command_id='empty-history'"))
    .toEqual({ name: "request_deleted", outcome_json: '{"request_hash":"old-hash"}' });
  expect(readJournal(st.port, new Set(["p"]), { projectId: "p" })).toMatchObject({ ok: true, value: { rows: [] } });
});

it("новое намерение хранит владельца после смены главного треда и закрытия старого курсора", () => {
  expect(uow.run(tx => stopFirstTurn(tx, { nodeId: "node", now: 1 }, "request-erase", "thread-erase")).ok).toBe(true);
  st.port.run("UPDATE pipeline_run SET main_thread='new-main' WHERE campaign_id='request-erase'");
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("проверяет обе стороны зависимости и позволяет удалить их вместе", () => {
  st.port.run(`INSERT INTO task_dependency(task_id,depends_on_task_id,kind,created_at,updated_at,created_by)
    VALUES ('keep-card','card-erase','requires',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
  expect(uow.run(tx => {
    const selected = new Set(["request-erase", "remain"]);
    const by = { now: 10, actor: "owner", selected };
    return [deleteRequest(tx, "request-erase", by), deleteRequest(tx, "remain", by)];
  }, { immediate: true })).toEqual({ ok: true, value: [{ ok: true }, { ok: true }] });
  expect(st.port.all("SELECT task_id FROM task_dependency")).toEqual([]);
});

function seedRequestStop(thread: string | null = null, attemptState = "stopped") {
  st.port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
    VALUES ('attempt-erase','card-erase','assignment-erase',1,'node',1,1,?,?,1,1,'seed')`, [attemptState, thread]);
  st.port.run("UPDATE task SET current_attempt_id='attempt-erase',current_assignment_id='assignment-erase' WHERE id='card-erase'");
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('stop-obligation','request_stop','idempotent',
      '{"task_id":"card-erase","attempt_id":"attempt-erase","assignment_id":"assignment-erase"}','request_stop:card-erase','pending',1,1,'seed')`);
}

it.each(["stopped", "finished", "failed_agent", "failed_infra", "superseded"])(
  "удаляет обязательство остановки попытки %s без треда и выдачи",
  state => {
    seedRequestStop(null, state);
    expect(remove()).toEqual({ ok: true, value: { ok: true } });
    expect(st.port.get("SELECT id FROM outbox WHERE id='stop-obligation'")).toBeUndefined();
  },
);

it("сохраняет обязательство остановки при известном треде", () => {
  seedRequestStop("attempt-thread");
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
  expect(st.port.get("SELECT state FROM outbox WHERE id='stop-obligation'")).toEqual({ state: "pending" });
});

it("без доказанной связи обязательства с попыткой не разрешает удаление", () => {
  seedRequestStop();
  st.port.run(`UPDATE outbox SET payload_json='{"task_id":"card-erase","attempt_id":"attempt-erase","assignment_id":"foreign-assignment"}'
    WHERE id='stop-obligation'`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it.each(["pending", "inflight", "unknown"])("блокирует выдачу пуска и удалённой остановки в состоянии %s", state => {
  seedRequestStop();
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('another-spawn','thread.spawn','mutating','{"metadata":{"attemptId":"attempt-erase"}}','dispatch:spawn:probe',?,1,1,'seed')`, [state]);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
  st.port.run("UPDATE outbox SET state='cancelled' WHERE id='another-spawn'");
  const payload = JSON.stringify({ envelope: { kind: "attempt.stop", payload: '{"attempt_id":"attempt-erase"}' } });
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('another-delivery','node.send','mutating',?,'dispatch:delivery:probe',?,1,1,'seed')`, [payload, state]);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
  st.port.run("UPDATE outbox SET state='cancelled' WHERE id='another-delivery'");
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
});

it.each([
  ["intent", false], ["delivered", false], ["registered", false], ["spawning", false], ["bound", false], ["unknown", false],
  ["absent_confirmed", false], ["rejected", true], ["duplicate_fenced", true], ["terminal", true],
] as const)("учитывает состояние удалённой выдачи %s", (state, allowed) => {
  seedRequestStop();
  st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,
    correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
    VALUES ('dispatch-erase','cluster','assignment-erase','attempt-erase',1,1,1,'correlation','hash','controller',?,1,1,'seed')`, [state]);
  expect(remove()).toEqual({ ok: true, value: allowed ? { ok: true } : { ok: false, code: "effect_unsettled" } });
});

it.each(["pending", "inflight", "unknown"])("блокирует старую остановку без владельца после дочитанного курсора: %s", state => {
  st.port.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES
    ('pipeline:change-intake:request-erase','{"cursors":[]}',1,1,'seed')`);
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('forgotten-stop','thread.stop','idempotent','{"threadId":"old-main","firstTurnOnly":true}','main:quiet:old-main:1',?,1,1,'seed')`, [state]);
  st.port.run(`INSERT INTO outbox_origin(outbox_id,origin_kind,step,node_id,created_at,updated_at,created_by)
    VALUES ('forgotten-stop','internal','main_thread','node',1,1,'pipeline')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
  expect(st.port.get("SELECT id FROM campaign WHERE id='request-erase'")).toEqual({ id: "request-erase" });
  st.port.run("UPDATE outbox SET state='done' WHERE id='forgotten-stop'");
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
  expect(st.port.get("SELECT state FROM outbox WHERE id='forgotten-stop'")).toEqual({ state: "done" });
});

it("отказывает, когда вопрос другой заявки удерживает удаляемую карточку", () => {
  st.port.run(`INSERT INTO question(id,campaign_id,addressee,text,blocks_json,status,created_at,updated_at,created_by)
    VALUES ('question-b','remain','owner','Что сделать?','["card-erase"]','open',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
  expect(st.port.get("SELECT blocks_json FROM question WHERE id='question-b'")).toEqual({ blocks_json: '["card-erase"]' });
  st.port.run("UPDATE question SET blocks_json='[]',text='card-erase' WHERE id='question-b'");
  expect(remove()).toEqual({ ok: true, value: { ok: true } });
});

it("чужое решение ответа сохраняет ссылку на вопрос", () => {
  st.port.run(`INSERT INTO question(id,campaign_id,addressee,text,blocks_json,status,created_at,updated_at,created_by)
    VALUES ('question-a','request-erase','owner','Что сделать?','[]','answered',1,1,'seed')`);
  st.port.run(`INSERT INTO decision(id,campaign_id,kind,subject_json,authorized_by,decided_at,created_at,updated_at,created_by)
    VALUES ('answer-b','remain','question.answer','{"question_id":"question-a","option_id":"option"}','user',1,1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
});

it("проверяет вложенную ссылку на задачу в основании предложения об изменении", () => {
  st.port.run(`INSERT INTO change_request(id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
    VALUES ('change-b','remain','proposal','analyzing',
      '{"basis":{"plan":{"taskId":"card-erase","round":1,"head":"head"}},"text":"Другая заявка"}',1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
});

it("блокирует отправленную на узел остановку треда без установленного владельца", () => {
  const payload = JSON.stringify({ envelope: { kind: "attempt.stop", payload: '{"attempt_id":"gone-attempt"}' } });
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('forgotten-remote-stop','node.send','mutating',?,'remote-stop','unknown',1,1,'seed')`, [payload]);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "effect_unsettled" } });
});

it("сохраняет карточку, которую другая заявка записала в полномочиях назначения", () => {
  st.port.run(`INSERT INTO assignment(id,task_id,profile_revision_id,assignee_node_id,authority_json,
    state,retry_on_absence,side_effecting,created_at,updated_at,created_by)
    VALUES ('review-b','keep-card','profile','node','{"review_tasks":["card-erase"],"granted_by_command":"cmd-b"}','active',0,0,1,1,'seed')`);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
});

it.each(["parentThreadId", "lifecycleOwnerThreadId"])("проверяет структурную ссылку %s в пуске другой заявки", field => {
  const payload = JSON.stringify({ metadata: { runId: "remain" }, [field]: "thread-erase" });
  st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('spawn-b','thread.spawn','mutating',?,'spawn-b','done',1,1,'seed')`, [payload]);
  expect(remove()).toEqual({ ok: true, value: { ok: false, code: "foreign_request_rows" } });
});
