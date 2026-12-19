// P3B-01: application.execute — единственный путь изменения состояния (ADR-0003 §1, ADR-0006 §1–§2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../storage/unit-of-work.ts";
import { createApplication, type Application, type Guard, type GuardRequest } from "./execute.ts";
import { recordCommand } from "../storage/command-log.ts";
import { storageFail } from "../storage/sql-port.ts";
import { OperationError, adapterRejected, operationError } from "./errors.ts";
import { createOperationRegistry, type OperationContext } from "./registry.ts";
import type { Result } from "./result.ts";

let st: TestStorage;
let uow: UnitOfWork;
let app: Application;
let guardCalls: GuardRequest[];
let guard: Guard;
let ctxSeen: OperationContext[];
let registry: ReturnType<typeof createOperationRegistry>;
let allow: boolean;
let safeMode: "schema_too_new" | null;
let counter: number;
let clock: number;

const id = (n: number) => `01930000-0000-7000-8000-${String(n).padStart(12, "0")}`;

const OWNER = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;
const env = (over: Record<string, unknown> = {}) => ({
  command_id: id(1),
  name: "task.create",
  scope: { project: "p1" },
  payload: { id: "t1", title: "Первая" },
  issued_at: 1000,
  correlation_id: "corr-1",
  ...over,
});

const count = (table: string) => (st.port.get(`SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n;
const insertTask = (taskId: string, rev: number) =>
  st.port.run(
    "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', 'Старое', 'inbox', 'runnable', ?, 1, 1, 'seed')",
    [taskId, rev],
  );

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  safeMode = null;
  uow = createUnitOfWork(st.port, () => safeMode);
  guardCalls = [];
  ctxSeen = [];
  counter = 100;
  clock = 5000;
  allow = true;
  guard = (req) => (guardCalls.push(req), allow ? { allowed: true } : { allowed: false, code: "no_right" });
  registry = createOperationRegistry();
  registry.registerOperation(
    "task.create",
    (ctx) => {
      ctxSeen.push(ctx);
      const p = ctx.envelope.payload as { id: string; title: string };
      ctx.tx.run(
        "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'inbox', 'runnable', ?, ?, ?)",
        [p.id, p.title, ctx.now, ctx.now, ctx.envelope.actor.id],
      );
      return { entityRefs: [{ type: "task", id: p.id, rev: 1 }], newRev: 1, payload: { title: p.title } };
    },
    "task.create",
  );
  registry.registerOperation(
    "task.update",
    (ctx) => {
      ctxSeen.push(ctx);
      const p = ctx.envelope.payload as { id: string; title: string };
      const row = ctx.tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [p.id]);
      if (row === undefined) throw new OperationError(operationError("task_not_found", { id: p.id }));
      ctx.checkRev(row.rev);
      ctx.tx.updateByRev({ table: "task", key: { column: "id", value: p.id }, rev: row.rev, set: { title: p.title } });
      return { entityRefs: [{ type: "task", id: p.id, rev: row.rev + 1 }], newRev: row.rev + 1 };
    },
    "task.update",
  );
  registry.registerOperation(
    "task.boom",
    (ctx) => {
      ctx.tx.run(
        "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('tb', 'c1', 'p1', 'x', 'inbox', 'runnable', 1, 1, 'o')",
      );
      throw new Error("сбой после записи");
    },
    "task.create",
  );
  registry.registerOperation(
    "node.dispatch",
    (ctx) => ({
      entityRefs: [{ type: "assignment", id: "a1", rev: 1 }],
      newRev: 1,
      pending: [{ kind: "remote.dispatch", effectClass: "mutating", payload: { assignment: "a1" }, dedupeKey: `dispatch:${ctx.envelope.command_id}`, targetNodeId: "n2" }],
    }),
    "node.dispatch",
  );
  registry.registerOperation(
    "node.adapter_fail",
    () => {
      throw new OperationError(adapterRejected({ code: "HTTP 400 invalid_request" }));
    },
    "node.dispatch",
  );
  registry.registerOperation("task.async", (() => Promise.resolve({ entityRefs: [] })) as never, "task.create");
  app = createApplication({
    uow, registry, guard, originNodeId: "node-1",
    now: () => clock,
    newId: () => id(counter++),
    reportPersistFailure: () => undefined,
  });
});
afterEach(() => st.close());

const run = (e: unknown, ...rest: [unknown?]): Result => app.execute(e, (rest.length === 0 ? OWNER : rest[0]) as never);

describe("(1) повтор command_id (A09)", () => {
  it("возвращает сохранённый Result с тем же event_id; строка события и задача — по одной", () => {
    const first = run(env());
    expect(first).toEqual({
      status: "ok", entity_refs: [{ type: "task", id: "t1", rev: 1 }], new_rev: 1, event_id: id(100),
    });
    clock = 9999;
    const second = run(env());
    expect(second).toEqual(first);
    expect(count("event")).toBe(1);
    expect(count("task")).toBe(1);
    expect(count("command_log")).toBe(1);
    expect(ctxSeen.length).toBe(1);
  });
  it("повтор не вызывает guard и обработчик повторно", () => {
    run(env());
    run(env());
    expect(guardCalls.length).toBe(1);
  });
  it("повтор работает и в безопасном режиме (чтение доступно)", () => {
    const first = run(env());
    safeMode = "schema_too_new";
    expect(run(env())).toEqual(first);
  });
  it("тот же command_id с другим именем или автором — command_id_reused, ничего не пишется", () => {
    run(env());
    const other = run(env({ name: "task.update" }));
    expect(other.status).toBe("rejected");
    expect(other.error?.code).toBe("command_id_reused");
    const stranger = run(env(), { ...OWNER, id: "intruder" });
    expect(stranger.error?.code).toBe("command_id_reused");
    expect(count("event")).toBe(1);
  });
  it("событие несёт команду, корреляцию, автора и ссылки на сущности", () => {
    run(env({ causation_id: "cause-7" }));
    const row = st.port.get("SELECT action, command_id, correlation_id, causation_id, result, confidence, origin_node_id, origin_seq, actor_json, entity_refs_json, payload_json, source_ts, received_ts FROM event") as Record<string, unknown>;
    expect(row).toEqual({
      action: "task.create", command_id: id(1), correlation_id: "corr-1", causation_id: "cause-7", result: "ok",
      confidence: "observed", origin_node_id: "node-1", origin_seq: 1,
      actor_json: '{"assurance":"A2","id":"owner","kind":"user","via":"ui"}',
      entity_refs_json: '[{"id":"t1","rev":1,"type":"task"}]', payload_json: '{"title":"Первая"}',
      source_ts: 5000, received_ts: 5000,
    });
  });
});

describe("(2) expected_rev", () => {
  it("3 при фактическом 4 → conflict/rev_conflict, сущность не изменена; повтор с 4 → ok, new_rev 5", () => {
    insertTask("t9", 4);
    const bad = run(env({ command_id: id(2), name: "task.update", payload: { id: "t9", title: "Новое" }, expected_rev: 3 }));
    expect(bad).toEqual({
      status: "conflict", entity_refs: [], event_id: null,
      error: { code: "rev_conflict", i18n_key: "error.rev_conflict", params: { expected: 3, actual: 4 }, retryable: true },
    });
    expect(st.port.get("SELECT title, rev FROM task WHERE id = 't9'")).toEqual({ title: "Старое", rev: 4 });
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
    const good = run(env({ command_id: id(3), name: "task.update", payload: { id: "t9", title: "Новое" }, expected_rev: 4 }));
    expect(good.status).toBe("ok");
    expect(good.new_rev).toBe(5);
    expect(st.port.get("SELECT title, rev FROM task WHERE id = 't9'")).toEqual({ title: "Новое", rev: 5 });
  });
  it("без expected_rev проверка ревизии не выполняется", () => {
    insertTask("t9", 4);
    const r = run(env({ command_id: id(2), name: "task.update", payload: { id: "t9", title: "Н" } }));
    expect(r.status).toBe("ok");
    expect(r.new_rev).toBe(5);
  });
  it("устаревшая ревизия, пойманная условным обновлением, тоже даёт conflict", () => {
    insertTask("t9", 4);
    const registry = createOperationRegistry();
    registry.registerOperation("task.update", (ctx) => {
      ctx.tx.updateByRev({ table: "task", key: { column: "id", value: "t9" }, rev: 3, set: { title: "x" } });
      return { entityRefs: [] };
    }, "task.update");
    const r = createApplication({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env({ name: "task.update" }), OWNER);
    expect(r.status).toBe("conflict");
    expect(r.error?.code).toBe("rev_conflict");
    expect(count("event")).toBe(0);
  });
});

describe("(3) откат при исключении обработчика", () => {
  it("задача, событие и command_log пусты; Result — rejected/internal_error, retryable (F-05)", () => {
    const r = run(env({ name: "task.boom" }));
    expect(r.status).toBe("rejected");
    expect(r.error).toEqual({
      code: "internal_error", i18n_key: "error.internal_error", params: {}, retryable: true, original_detail: "сбой после записи",
    });
    expect(r.event_id).toBeNull();
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
  });
  it("после сбоя повтор того же command_id исполняется заново (запись не сохранена)", () => {
    run(env({ name: "task.boom" }));
    const again = run(env());
    expect(again.status).toBe("ok");
  });
  it("OperationError откатывает единицу и даёт rejected с кодом обработчика", () => {
    const r = run(env({ command_id: id(2), name: "task.update", payload: { id: "none", title: "x" } }));
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "task_not_found", i18n_key: "error.task_not_found", params: { id: "none" }, retryable: false },
    });
    expect(count("command_log")).toBe(1);
  });
  it("асинхронный обработчик отвергается хранилищем и откатывается: rejected/invalid_argument", () => {
    const r = run(env({ name: "task.async" }));
    expect(r.status).toBe("rejected");
    expect(r.error?.code).toBe("invalid_argument");
    expect(count("event")).toBe(0);
  });
  it("безопасный режим → rejected/safe_mode, ничего не пишется", () => {
    safeMode = "schema_too_new";
    const r = run(env());
    expect(r.status).toBe("rejected");
    expect(r.error?.code).toBe("safe_mode");
    expect(r.error?.i18n_key).toBe("error.safe_mode");
    expect(count("task")).toBe(0);
  });
});

describe("(4) accepted_pending", () => {
  it("намерение в outbox пишется в той же транзакции; событие и Result — accepted_pending", () => {
    const r = run(env({ name: "node.dispatch", payload: {} }));
    expect(r).toEqual({
      status: "accepted_pending", entity_refs: [{ type: "assignment", id: "a1", rev: 1 }], new_rev: 1, event_id: id(100),
    });
    expect(st.port.get("SELECT kind, effect_class, target_node_id, dedupe_key, state, correlation_id, causation_id, created_by, created_at FROM outbox")).toEqual({
      kind: "remote.dispatch", effect_class: "mutating", target_node_id: "n2", dedupe_key: `dispatch:${id(1)}`, state: "pending",
      correlation_id: "corr-1", causation_id: id(1), created_by: "owner", created_at: 5000,
    });
    expect((st.port.get("SELECT result FROM event") as { result: string }).result).toBe("accepted_pending");
  });
  it("откат единицы убирает и намерение", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("node.dispatch", () => ({
      entityRefs: [],
      pending: [{ kind: "k", effectClass: "mutating", payload: {}, dedupeKey: "d1" }, { kind: "k2", effectClass: "mutating", payload: {}, dedupeKey: "d1" }],
    }), "node.dispatch");
    const r = createApplication({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env({ name: "node.dispatch" }), OWNER);
    expect(r.status).toBe("rejected");
    expect(r.error?.code).toBe("invalid_argument");
    expect(r.error?.params).toEqual({ reason: "dedupe_conflict" });
    expect(count("outbox")).toBe(0);
    expect(count("event")).toBe(0);
  });
});

describe("(5) ошибка адаптера", () => {
  it("превращается в adapter_rejected, оригинал не меняется", () => {
    const r = run(env({ name: "node.adapter_fail" }));
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "adapter_rejected", i18n_key: "error.adapter_rejected", params: {}, retryable: false, original_detail: "HTTP 400 invalid_request" },
    });
  });
});

describe("(6) отказные пути конверта и прав", () => {
  it("неизвестное имя → rejected/unknown_operation, в журнал не пишется", () => {
    const r = run(env({ name: "task.nope" }));
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "unknown_operation", i18n_key: "error.unknown_operation", params: { name: "task.nope" }, retryable: true },
    });
    expect(count("command_log")).toBe(0);
    expect(guardCalls.length).toBe(0);
  });
  it("конверт без command_id → invalid_envelope, params.field = command_id", () => {
    const r = run(env({ command_id: undefined }));
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "invalid_envelope", i18n_key: "error.invalid_envelope", params: { field: "command_id" }, retryable: false },
    });
    expect(count("event")).toBe(0);
  });
  it("не объект → invalid_envelope", () => {
    expect(run(null).error?.code).toBe("invalid_envelope");
    expect(run("x").error?.code).toBe("invalid_envelope");
  });
  it("agent без attempt_id не получает прав попытки: ни guard, ни обработчик не видят attemptId", () => {
    run(env(), { kind: "agent", id: "a1", via: "tool", assurance: "A1attested" });
    expect(guardCalls[0]?.attemptId).toBeUndefined();
    expect(ctxSeen[0]?.attemptId).toBeUndefined();
  });
  it("agent с attempt_id — получает; не-агент с attempt_id — нет", () => {
    run(env(), { kind: "agent", id: "a1", via: "tool", assurance: "A1attested", attempt_id: "at1" });
    expect(guardCalls[0]?.attemptId).toBe("at1");
    expect(ctxSeen[0]?.attemptId).toBe("at1");
    run(env({ command_id: id(2), payload: { id: "t2", title: "x" } }), { kind: "user", id: "owner", via: "cli", assurance: "A0", attempt_id: "at1" });
    expect(guardCalls[1]?.attemptId).toBeUndefined();
    expect(ctxSeen[1]?.attemptId).toBeUndefined();
  });
  it("guard получает действие операции, автора, область и время", () => {
    run(env());
    expect(guardCalls[0]).toMatchObject({
      action: "task.create", name: "task.create", scope: { project: "p1" }, now: 5000,
      actor: { kind: "user", id: "owner", via: "ui", assurance: "A2" },
    });
  });
  it("отказ guard → rejected/permission_denied, обработчик не вызван, ничего не записано", () => {
    guard = () => ({ allowed: false, code: "unknown_action", params: { action: "task.create" } });
    const registry = createOperationRegistry();
    let called = false;
    registry.registerOperation("task.create", () => ((called = true), { entityRefs: [] }), "task.create");
    const r = createApplication({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env(), OWNER as never);
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "permission_denied", i18n_key: "error.permission_denied", params: { reason: "unknown_action", action: "task.create" }, retryable: false },
    });
    expect(called).toBe(false);
    expect(count("command_log")).toBe(1);
  });
  it("guard бросил исключение → отказ закрыт: rejected/internal_error (до фиксации), не разрешение", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("task.create", () => ({ entityRefs: [] }), "task.create");
    const r = createApplication({ uow, registry, guard: () => { throw new Error("guard down"); }, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env(), OWNER as never);
    expect(r.status).toBe("rejected");
    expect(r.error).toMatchObject({ code: "internal_error", retryable: true, original_detail: "guard down" });
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
  });
});

describe("негативные: обработчик не получает ничего мимо UnitOfWork", () => {
  it("контекст обработчика содержит ровно перечисленные поля, без порта и базы", () => {
    run(env());
    expect(Object.keys(ctxSeen[0] as object).sort()).toEqual(["actor", "attemptId", "checkRev", "envelope", "newId", "now", "tx"]);
  });
});

const mk = (over: Partial<Parameters<typeof createApplication>[0]> = {}) =>
  createApplication({ uow, registry, guard: (r) => guard(r), originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined, ...over });
const commandLog = () => st.port.all("SELECT command_id, name, actor_json, created_at FROM command_log") as Record<string, unknown>[];

describe("D1/D2: повтор command_id сверяет значимые элементы конверта", () => {
  const variants: [string, () => { raw: Record<string, unknown>; actor: Record<string, unknown> }][] = [
    ["payload", () => ({ raw: env({ payload: { id: "t2", title: "ДРУГОЕ" } }), actor: OWNER })],
    ["scope", () => ({ raw: env({ scope: { project: "p2" } }), actor: OWNER })],
    ["expected_rev", () => ({ raw: env({ expected_rev: 5 }), actor: OWNER })],
    ["name", () => ({ raw: env({ name: "task.update" }), actor: OWNER })],
    ["actor.via", () => ({ raw: env(), actor: { ...OWNER, via: "cli" } })],
    ["actor.kind", () => ({ raw: env(), actor: { ...OWNER, kind: "agent" } })],
    ["actor.id", () => ({ raw: env(), actor: { ...OWNER, id: "other" } })],
  ];
  it.each(variants)("отличие в %s → rejected/command_id_reused, без записи", (_f, make) => {
    const first = run(env());
    const { raw, actor } = make();
    const again = run(raw, actor);
    expect(again).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "command_id_reused", i18n_key: "error.command_id_reused", params: {}, retryable: false },
    });
    expect(count("task")).toBe(1);
    expect(count("event")).toBe(1);
    expect(count("command_log")).toBe(1);
    expect(run(env())).toEqual(first);
  });
  it("идентичный повтор (иные issued_at, correlation_id, causation_id) → сохранённый исход", () => {
    const first = run(env());
    expect(run(env({ issued_at: 7, correlation_id: "другая", causation_id: "c" }))).toEqual(first);
    expect(count("event")).toBe(1);
  });
  it.each([
    ["assurance", { assurance: "A0" }],
    ["attempt_id", { attempt_id: "at1" }],
    ["env_mode", { env_mode: "P" }],
    ["thread_ref", { thread_ref: { nodeId: "n", localId: "l" } }],
  ])("иной %s (задаёт транспорт) не отличает повтор → сохранённый исход", (_f, extra) => {
    const first = run(env());
    expect(run(env(), { ...OWNER, ...extra })).toEqual(first);
    expect(count("event")).toBe(1);
    expect(count("command_log")).toBe(1);
  });
  it.each(variants)("после сохранённого rejected отличие в %s → command_id_reused", (_f, make) => {
    allow = false;
    const first = run(env());
    expect(first.error?.code).toBe("permission_denied");
    allow = true;
    const { raw, actor } = make();
    expect(run(raw, actor).error?.code).toBe("command_id_reused");
    expect(run(env())).toEqual(first);
    expect(count("task")).toBe(0);
    expect(count("command_log")).toBe(1);
  });
  it("отказ command_id_reused не сохраняется как исход команды", () => {
    run(env());
    run(env({ payload: { id: "t2", title: "x" } }));
    expect(count("command_log")).toBe(1);
  });
});

describe("F-02: детерминированные отказы сохраняются", () => {
  it("permission_denied, затем выдача права и повтор того же конверта → снова rejected, задач 0", () => {
    allow = false;
    const first = run(env());
    expect(first.error?.code).toBe("permission_denied");
    expect(first.event_id).toBeNull();
    expect(count("command_log")).toBe(1);
    allow = true;
    const second = run(env());
    expect(second).toEqual(first);
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
  });
  it("отказ обработчика с retryable=true не сохраняется", () => {
    registry.registerOperation("task.busy", () => { throw new OperationError(operationError("busy", {}, { retryable: true })); }, "task.create");
    expect(run(env({ name: "task.busy" })).status).toBe("rejected");
    expect(count("command_log")).toBe(0);
  });
  it("safe_mode не сохраняется", () => {
    safeMode = "schema_too_new";
    expect(run(env()).error?.code).toBe("safe_mode");
    expect(count("command_log")).toBe(0);
  });
  it("rev_conflict не сохраняется", () => {
    insertTask("t9", 4);
    expect(run(env({ name: "task.update", payload: { id: "t9", title: "x" }, expected_rev: 3 })).status).toBe("conflict");
    expect(count("command_log")).toBe(0);
  });
  it("unknown (отказ COMMIT порта) не сохраняется", () => {
    const failing = { run: () => storageFail("transaction_aborted", "отменено", "SQLITE_BUSY"), read: uow.read.bind(uow) } as UnitOfWork;
    const r = mk({ uow: failing }).execute(env(), OWNER);
    expect(r.status).toBe("unknown");
    expect(r.error).toMatchObject({ code: "transaction_aborted", retryable: true, original_detail: "SQLITE_BUSY" });
    expect(count("command_log")).toBe(0);
  });
  it("повтор сохранённого отказа в безопасном режиме отдаётся через чтение", () => {
    allow = false;
    const first = run(env());
    safeMode = "schema_too_new";
    expect(run(env())).toEqual(first);
  });
});

describe("F-01: субъект задаёт транспорт", () => {
  it("assurance A2 в теле при разрешённом A0 → в command_log и ctx.actor ровно разрешённый субъект", () => {
    const resolved = { kind: "agent", id: "a1", via: "tool", assurance: "A0" };
    const r = run(env({ actor: { kind: "user", id: "u1", via: "ui", assurance: "A2" } }), resolved);
    expect(r.status).toBe("ok");
    expect((st.port.get("SELECT actor_json FROM command_log") as { actor_json: string }).actor_json).toBe('{"assurance":"A0","id":"a1","kind":"agent","via":"tool"}');
    expect(ctxSeen[0]?.actor).toEqual(resolved);
    expect(guardCalls[0]?.actor).toEqual(resolved);
  });
  it("неверный разрешённый субъект → invalid_envelope", () => {
    expect(run(env(), { ...OWNER, assurance: "A9" }).error).toMatchObject({ code: "invalid_envelope", params: { field: "actor.assurance" } });
    expect(run(env(), undefined).error?.code).toBe("invalid_envelope");
  });
});

describe("F-03: expected_rev без checkRev", () => {
  beforeEach(() => {
    registry.registerOperation("task.nocheck", (ctx) => {
      ctx.tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('tn', 'c1', 'p1', 'x', 'inbox', 'runnable', 1, 1, 'o')");
      return { entityRefs: [{ type: "task", id: "tn", rev: 1 }] };
    }, "task.create");
  });
  it("expected_rev=3 и обработчик не сверил → rejected/rev_unchecked, откат, не сохраняется", () => {
    const r = run(env({ name: "task.nocheck", expected_rev: 3 }));
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "rev_unchecked", i18n_key: "error.rev_unchecked", params: {}, retryable: false },
    });
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
  });
  it("без expected_rev → ok", () => {
    expect(run(env({ name: "task.nocheck" })).status).toBe("ok");
    expect(count("task")).toBe(1);
  });
});

describe("F-04: ответ guard строго allowed === true", () => {
  it.each([[{ allowed: 1 }], [{ allowed: "yes" }], [{}], [undefined], [null]])("%j → permission_denied", (decision) => {
    const r = mk({ guard: () => decision as never }).execute(env(), OWNER);
    expect(r.status).toBe("rejected");
    expect(r.error?.code).toBe("permission_denied");
    expect(count("task")).toBe(0);
  });
});

describe("F-05: unknown только при отказе COMMIT", () => {
  it("исключение после выхода тела единицы (фиксация) → unknown/internal_error", () => {
    const commitFails = { run: (fn: never) => { uow.run(fn); throw new Error("COMMIT refused"); }, read: uow.read.bind(uow) } as unknown as UnitOfWork;
    const r = mk({ uow: commitFails }).execute(env(), OWNER);
    expect(r.status).toBe("unknown");
    expect(r.error).toMatchObject({ code: "internal_error", retryable: true, original_detail: "COMMIT refused" });
  });
  it("Error('x') в обработчике → rejected/internal_error/retryable, не unknown", () => {
    registry.registerOperation("task.x", () => { throw new Error("x"); }, "task.create");
    const r = run(env({ name: "task.x" }));
    expect(r).toMatchObject({ status: "rejected", error: { code: "internal_error", retryable: true, original_detail: "x" } });
  });
});

describe("F-06: повтор — первый шаг единицы", () => {
  it("параллельный писатель той же команды → сохранённый Result, а не internal_error; своя запись откатана", () => {
    const st2 = createTestStorage();
    try {
      expect(runMigrations({ port: st2.port, host: st2.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
      const app2 = createApplication({ uow: createUnitOfWork(st2.port, () => null), registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined });
      counter = 100;
      const expected = app2.execute(env(), OWNER);
      const row = st2.port.get("SELECT * FROM command_log") as Record<string, unknown>;
      counter = 100;
      const racing = createOperationRegistry();
      racing.registerOperation("task.create", (ctx) => {
        ctx.tx.run(
          "INSERT INTO command_log (command_id, actor_json, name, expected_rev, outcome_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [row.command_id, row.actor_json, row.name, row.expected_rev, row.outcome_json, row.created_at, row.updated_at, row.created_by] as never,
        );
        ctx.tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'x', 'inbox', 'runnable', 1, 1, 'o')");
        return { entityRefs: [{ type: "task", id: "t1", rev: 1 }] };
      }, "task.create");
      const r = mk({ registry: racing }).execute(env(), OWNER);
      expect(r).toEqual(expected);
      expect(count("task")).toBe(0);
      expect(count("event")).toBe(0);
    } finally {
      st2.close();
    }
  });
});

describe("F-10: время записи команды — время ядра", () => {
  it("issued_at клиента в будущем → created_at = now ядра", () => {
    run(env({ issued_at: 99_999_999_999 }));
    expect(commandLog()[0]?.created_at).toBe(5000);
  });
});

describe("мутации QA: M07, M30, M36", () => {
  it("M07: ожидаемая ревизия больше фактической → conflict", () => {
    insertTask("t9", 4);
    const r = run(env({ name: "task.update", payload: { id: "t9", title: "x" }, expected_rev: 5 }));
    expect(r.status).toBe("conflict");
    expect(r.error?.params).toEqual({ expected: 5, actual: 4 });
  });
  const seed = (outcome: string) =>
    st.port.run(
      "INSERT INTO command_log (command_id, actor_json, name, outcome_json, created_at, updated_at, created_by) VALUES (?, ?, 'task.create', ?, 1, 1, 'owner')",
      [id(1), '{"assurance":"A2","id":"owner","kind":"user","via":"ui"}', outcome],
    );
  it.each([
    ["пустой объект", "{}"],
    ["нет request_hash", '{"result":{"status":"ok","entity_refs":[],"event_id":"e"}}'],
    ["M30: ссылка не объект", '{"request_hash":"h","result":{"status":"ok","entity_refs":["x"],"event_id":"e"}}'],
    ["M30: ссылка без rev", '{"request_hash":"h","result":{"status":"ok","entity_refs":[{"type":"t","id":"i"}],"event_id":"e"}}'],
    ["ok без события", '{"request_hash":"h","result":{"status":"ok","entity_refs":[],"event_id":null}}'],
    ["rejected без error", '{"request_hash":"h","result":{"status":"rejected","entity_refs":[],"event_id":null}}'],
    ["не JSON-объект", "7"],
  ])("M36: повреждённый сохранённый исход (%s) → unknown/internal_error, ничего не выполнено", (_t, outcome) => {
    seed(outcome);
    const r = run(env());
    expect(r).toMatchObject({ status: "unknown", error: { code: "internal_error", original_detail: "stored_outcome_malformed" } });
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
  });
});
