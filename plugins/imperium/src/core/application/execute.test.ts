// P3B-01: application.execute — единственный путь изменения состояния (ADR-0003 §1, ADR-0006 §1–§2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../storage/unit-of-work.ts";
import { createApplication, type Guard, type GuardRequest } from "./execute.ts";
import { recordCommand } from "../storage/command-log.ts";
import { StorageBusyError, storageFail } from "../storage/sql-port.ts";
import { OperationError, adapterRejected, operationError } from "./errors.ts";
import { createOperationRegistry, type OperationContext } from "./registry.ts";
import type { Result } from "./result.ts";
import { createOpsKit, createTestEvidence, OPEN_LAYERS, type DescribedApplication, type Kit, type KitOptions, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../tests/support/ops-kit.ts";
import type { ProofOpts } from "../../../tests/support/assurance-kit.ts";
import { createPermissionGuard } from "./permissions/guard.ts";
import { createEstimateOperations } from "./forecast/estimate-ops.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./ops/register.ts";
import { createSnapshotLoader } from "./ops/snapshot.ts";
import { recordExecutor } from "./ops/authors.ts";
import type { ChannelEvidence } from "./envelope.ts";
import type { SqlPort } from "../storage/sql-port.ts";
import { shownPayload } from "../../../tests/support/shown-payload.ts";

let st: TestStorage;
let uow: UnitOfWork;
let app: DescribedApplication;
let issuer: ReturnType<typeof createTestEvidence>;
/** Среда владельца, которую экземпляр границы называет агенту. */
let envMode: "P" | "G";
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
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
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
  envMode = "P";
  issuer = createTestEvidence(st, { boundary: { envMode: () => envMode } });
  app = issuer.application({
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
    // Чужого имени пользователь не назначает: иной автор на панели — запрос без доказательства (`rpc-unverified`).
    const stranger = run(env(), { ...OWNER, id: "rpc-unverified", assurance: "A0" });
    expect(stranger.error?.code).toBe("command_id_reused");
    expect(count("event")).toBe(1);
  });
  it("событие несёт команду, корреляцию, автора и ссылки на сущности", () => {
    run(env({ causation_id: "cause-7" }));
    const row = st.port.get("SELECT action, command_id, correlation_id, causation_id, result, confidence, origin_node_id, origin_seq, actor_json, entity_refs_json, payload_json, source_ts, received_ts FROM event") as Record<string, unknown>;
    expect(row).toEqual({
      action: "task.create", command_id: id(1), correlation_id: "corr-1", causation_id: "cause-7", result: "ok",
      confidence: "observed", origin_node_id: "node-1", origin_seq: 1,
      actor_json: '{"assurance":"A2","env_mode":"P","id":"owner","kind":"user","via":"ui"}',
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
    const r = issuer.application({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env({ name: "task.update" }), OWNER);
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
  it("P3D-05c: намерение команды — происхождение command: субъект, команда, узел; command_id есть в command_log", () => {
    run(env({ name: "node.dispatch", payload: {} }));
    expect(st.port.all("SELECT o.kind, g.origin_kind, g.subject_kind, g.subject_id, g.command_id, g.node_id FROM outbox o JOIN outbox_origin g ON g.outbox_id = o.id")).toEqual([
      { kind: "remote.dispatch", origin_kind: "command", subject_kind: "user", subject_id: "owner", command_id: id(1), node_id: "node-1" },
    ]);
    expect(count("outbox_origin WHERE command_id NOT IN (SELECT command_id FROM command_log)")).toBe(0);
  });
  it("P3D-05c: запись в command_log сорвалась — ни намерения, ни происхождения", () => {
    st.port.run("CREATE TRIGGER no_log BEFORE INSERT ON command_log BEGIN SELECT RAISE(ABORT, 'сбой'); END");
    let failed = false;
    try {
      failed = run(env({ name: "node.dispatch", payload: {} })).status !== "accepted_pending";
    } catch {
      failed = true;
    }
    expect([failed, count("outbox"), count("outbox_origin")]).toEqual([true, 0, 0]);
  });
  it("откат единицы убирает и намерение", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("node.dispatch", () => ({
      entityRefs: [],
      pending: [{ kind: "k", effectClass: "mutating", payload: {}, dedupeKey: "d1" }, { kind: "k2", effectClass: "mutating", payload: {}, dedupeKey: "d1" }],
    }), "node.dispatch");
    const r = issuer.application({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env({ name: "node.dispatch" }), OWNER);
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
    // Агент без попытки — это тред без основания: уровня у него нет.
    run(env(), { kind: "agent", id: "a1", via: "tool", assurance: "A0" });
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
    const r = issuer.application({ uow, registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env(), OWNER as never);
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
    const r = issuer.application({ uow, registry, guard: () => { throw new Error("guard down"); }, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined }).execute(env(), OWNER as never);
    expect(r.status).toBe("rejected");
    expect(r.error).toMatchObject({ code: "internal_error", retryable: true, original_detail: "guard down" });
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
  });
});

describe("негативные: обработчик не получает ничего мимо UnitOfWork", () => {
  it("контекст обработчика содержит ровно перечисленные поля, без порта и базы", () => {
    run(env());
    expect(Object.keys(ctxSeen[0] as object).sort()).toEqual(["actor", "attemptId", "checkRev", "envelope", "facts", "newId", "now", "tx"]);
    // Факты команды обработчику только для чтения — по типу: во время исполнения объект не заморожен и не копия.
    const facts = ctxSeen[0]!.facts!;
    const write = () => {
      // @ts-expect-error — поле фактов только для чтения
      facts.assurance = "A2";
    };
    void write;
  });
});

const mk = (over: Partial<Parameters<typeof createApplication>[0]> = {}) =>
  issuer.application({ uow, registry, guard: (r) => guard(r), originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined, ...over });
const commandLog = () => st.port.all("SELECT command_id, name, actor_json, created_at FROM command_log") as Record<string, unknown>[];

describe("D1/D2: повтор command_id сверяет значимые элементы конверта", () => {
  const variants: [string, () => { raw: Record<string, unknown>; actor: Record<string, unknown> }][] = [
    ["payload", () => ({ raw: env({ payload: { id: "t2", title: "ДРУГОЕ" } }), actor: OWNER })],
    ["scope", () => ({ raw: env({ scope: { project: "p2" } }), actor: OWNER })],
    ["expected_rev", () => ({ raw: env({ expected_rev: 5 }), actor: OWNER })],
    ["name", () => ({ raw: env({ name: "task.update" }), actor: OWNER })],
    ["actor.via", () => ({ raw: env(), actor: { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" } })],
    ["actor.kind", () => ({ raw: env(), actor: { kind: "agent", id: "a1", via: "tool", assurance: "A0" } })],
    ["actor.id", () => ({ raw: env(), actor: { kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0" } })],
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
    expect(run(env({ issued_at: 7, correlation_id: "other-1", causation_id: "c" }))).toEqual(first);
    expect(count("event")).toBe(1);
  });
  /** Исполнитель своей попытки: уровень, среда, попытка и тред у такого субъекта различимы. */
  const AGENT = {
    kind: "agent", id: "a1", via: "tool", assurance: "A1attested", attempt_id: "at1", thread_ref: { nodeId: "node-1", localId: "th-a1" },
  } as const;
  it.each([
    ["assurance", { assurance: "A1claimed", id_permanent: true }],
    ["env_mode", {}],
  ])("иной %s (задаёт транспорт) не отличает повтор → сохранённый исход", (field, extra) => {
    const first = run(env(), AGENT);
    if (field === "env_mode") envMode = "G";
    expect(run(env(), { ...AGENT, ...extra })).toEqual(first);
    expect(count("event")).toBe(1);
    expect(count("command_log")).toBe(1);
  });
  // Решение A (P3B-05d): в хэш запроса агента входят тред и основание.
  it.each([
    ["attempt_id", { attempt_id: "at2" }],
    ["thread_ref", { thread_ref: { nodeId: "node-1", localId: "l" } }],
  ])("иной %s меняет запрос агента → command_id_reused, без записи", (field, extra) => {
    expect(run(env(), AGENT).status).toBe("ok");
    // Две идущие попытки одного треда — конфликт оснований: прежняя завершается до назначения новой.
    if (field === "attempt_id") st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at1'");
    expect(run(env(), { ...AGENT, ...extra }).error?.code).toBe("command_id_reused");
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
    // Агент без основания называется идентификатором своего треда.
    const resolved = { kind: "agent", id: "thread:node-1:th-a1", via: "tool", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-a1" } };
    const r = run(env({ actor: { kind: "user", id: "u1", via: "ui", assurance: "A2" } }), resolved);
    expect(r.status).toBe("ok");
    expect((st.port.get("SELECT actor_json FROM command_log") as { actor_json: string }).actor_json).toBe('{"assurance":"A0","id":"thread:node-1:th-a1","kind":"agent","thread_ref":{"localId":"th-a1","nodeId":"node-1"},"via":"tool"}');
    expect(ctxSeen[0]?.actor).toEqual(resolved);
    expect(guardCalls[0]?.actor).toEqual(resolved);
  });
  it("неверный разрешённый субъект → invalid_envelope", () => {
    // Субъекта с неверным уровнем транспорт не выдаёт: на его месте — подделка свидетельства.
    const [, forged] = issuer.subjects.forged(issuer.subjects.rpc())[0]!;
    expect(run(env(), forged).error).toMatchObject({ code: "invalid_envelope", params: { field: "actor" } });
    expect(run(env(), undefined).error?.code).toBe("invalid_envelope");
  });
  it("сборка без границы субъекта свидетельство не принимает: invalid_envelope, записей 0", () => {
    const app = createApplication({ uow, registry, guard: (r) => guard(r), originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined });
    expect(app.execute(env(), issuer.subjects.rpc())).toMatchObject({ status: "rejected", error: { code: "invalid_envelope", params: { field: "actor" } } });
    expect(count("command_log")).toBe(0);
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
  it("исключение после выхода тела единицы (фиксация) → unknown/transaction_aborted", () => {
    const commitFails = { run: (fn: never) => { uow.run(fn); throw new Error("COMMIT refused"); }, read: uow.read.bind(uow) } as unknown as UnitOfWork;
    const r = mk({ uow: commitFails }).execute(env(), OWNER);
    expect(r.status).toBe("unknown");
    expect(r.error).toMatchObject({ code: "transaction_aborted", retryable: true, original_detail: "COMMIT refused" });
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
      expect(runMigrations({ holdBreaking: false, port: st2.port, host: st2.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
      const app2 = createTestEvidence(st2).application({ uow: createUnitOfWork(st2.port, () => null), registry, guard, originNodeId: "node-1", now: () => clock, newId: () => id(counter++), reportPersistFailure: () => undefined });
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
  ])("M36: повреждённый сохранённый исход (%s) → unknown/stored_outcome_malformed, ничего не выполнено", (_t, outcome) => {
    seed(outcome);
    const r = run(env());
    expect(r).toMatchObject({ status: "unknown", error: { code: "stored_outcome_malformed" } });
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
  });
});

describe("P3B-04g: признак immediate и блокировка до фиксации", () => {
  /** Единица работы, записывающая режим каждого открытия. */
  const recording = (seen: (boolean | undefined)[]): UnitOfWork => ({
    run: (fn, options) => (seen.push(options?.immediate), uow.run(fn, options)),
    read: uow.read.bind(uow),
  });
  const noop = () => ({ entityRefs: [] });

  it("операция с признаком открывается с BEGIN IMMEDIATE, без признака — отложенной", () => {
    const seen: (boolean | undefined)[] = [];
    const modes: (boolean | undefined)[] = [];
    registry.registerOperation("task.locked", (ctx) => (modes.push(ctx.tx.immediate), noop()), "task.create", true);
    registry.registerOperation("task.plain", (ctx) => (modes.push(ctx.tx.immediate), noop()), "task.create");
    const app2 = mk({ uow: recording(seen) });
    expect(app2.execute(env({ name: "task.locked" }), OWNER).status).toBe("ok");
    expect(app2.execute(env({ name: "task.plain", command_id: id(2) }), OWNER).status).toBe("ok");
    expect(seen).toEqual([true, false]);
    expect(modes).toEqual([true, false]);
  });

  const busy = (after: boolean): UnitOfWork => ({
    run: (fn) => {
      if (after) uow.run(fn);
      throw new StorageBusyError();
    },
    read: uow.read.bind(uow),
  });

  it("единицу открыть не удалось → storage_busy, retryable; обработчик не вызывался, исход не сохранён", () => {
    const r = mk({ uow: busy(false) }).execute(env(), OWNER);
    expect(r).toEqual({
      status: "rejected", entity_refs: [], event_id: null,
      error: { code: "storage_busy", i18n_key: "error.storage_busy", params: {}, retryable: true },
    });
    expect(ctxSeen).toHaveLength(0);
    expect(count("command_log")).toBe(0);
    expect(count("event")).toBe(0);
  });

  it("та же ошибка после тела единицы (фиксация) → unknown/transaction_aborted, не storage_busy", () => {
    const r = mk({ uow: busy(true) }).execute(env(), OWNER);
    expect(r).toMatchObject({ status: "unknown", error: { code: "transaction_aborted", retryable: true } });
  });
});

// ── P3B-05d (05d-1): путь свидетельства — подпись владельца, повтор и основание (выходы (5)–(7), проверки (8)–(11)) ──

/** Ожидания — литералы карточки; обвязка берёт свидетельства у своего экземпляра границы. */
describe("P3B-05d: путь свидетельства", () => {
  let k: Kit;
  afterEach(() => k.close());

  function setup(options: KitOptions = {}): void {
    k = createOpsKit(options);
    k.seedCampaign("c1");
    k.seedCampaign("c2", { project_id: "p2" });
    k.seedTask("t1", { phase: "work" });
    k.seedTask("t2", { phase: "work" });
    k.seedTask("t3", { phase: "work", campaign_id: "c2", project_id: "p2" });
  }
  const command = (n: string) => `01930000-0000-7000-9000-0000000000${n}`;
  const pauseOf = (task: string, n: string) => ({ command_id: command(n), name: "task.pause", scope: { task }, payload: {} });
  type Sent = { command_id: string; name: string; scope: Record<string, string>; payload: object };
  const send = (evidence: ChannelEvidence, sent: Sent) =>
    k.execute(sent.name, { evidence, command_id: sent.command_id, scope: sent.scope, payload: sent.payload });
  const signed = (sent: Sent, over?: ProofOpts) => k.subjects.rpc(k.subjects.proof(sent, over));
  const forged = (sent: Sent) => k.subjects.rpc({ ...k.subjects.proof(sent), signature: "0".repeat(64) });
  const rows = (table: string) => k.row<{ n: number }>(`SELECT count(*) n FROM ${table}`)!.n;
  const failures = () => k.row<{ failures: number }>("SELECT failures FROM approval_lockout")?.failures;
  const paused = (task = "t1") => k.row<{ availability: string }>("SELECT availability FROM task WHERE id = ?", [task])!.availability;
  const denied = (reason: string, retryable: boolean) => ({ status: "rejected", error: { code: "permission_denied", retryable, params: { reason } } });
  const OWNER_ACTOR = { assurance: "A2", env_mode: "P", id: "owner", kind: "user", via: "ui" };

  it("(8) подписанная команда: субъект — владелец со средой, пауза подписана, исход approval проставлен", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    expect(send(signed(c1), c1).status).toBe("ok");
    expect(k.row("SELECT availability, block_reason FROM task WHERE id = 't1'")).toEqual({ availability: "paused", block_reason: "paused_by_owner" });
    expect(JSON.parse(k.row<{ actor_json: string }>("SELECT actor_json FROM event")!.actor_json)).toStrictEqual(OWNER_ACTOR);
    expect(k.rows("SELECT command_id, outcome FROM approval")).toEqual([{ command_id: c1.command_id, outcome: "ok" }]);
  });

  it("(8) доказательство другой команде не подходит; повтор своей отдаёт сохранённый ответ без второй записи approval", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    const proof = k.subjects.proof(c1);
    expect(send(k.subjects.rpc(proof), pauseOf("t2", "c2"))).toMatchObject(denied("bad_signature", false));
    expect([rows("command_log"), rows("event"), rows("approval")]).toEqual([0, 1, 0]);
    expect(paused("t2")).toBe("runnable");
    const first = send(k.subjects.rpc(proof), c1);
    expect(first.status).toBe("ok");
    expect(send(k.subjects.rpc(proof), c1)).toEqual(first);
    expect(rows("approval")).toBe(1);
  });

  it("(7) совпавший повтор отдаётся раньше проверки доказательства: неверная подпись не считается", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    const first = send(signed(c1), c1);
    expect(send(forged(c1), c1)).toEqual(first);
    expect(failures()).toBeUndefined();
  });

  it("(7) тот же command_id с другим запросом — command_id_reused раньше проверки доказательства", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    expect(send(signed(c1), c1).status).toBe("ok");
    const other = pauseOf("t2", "c1");
    expect(send(forged(other), other)).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
    expect([failures(), rows("approval")]).toEqual([undefined, 1]);
  });

  it("(9) временный отказ откатывает approval: то же доказательство с той же командой принимается", () => {
    setup();
    let loaded = false;
    const app = governed(() => loaded);
    const sent = { command_id: command("c1"), name: "change.decide", scope: {}, payload: {} };
    const evidence = signed(sent);
    const run = () => app.execute({ ...sent, issued_at: 1, correlation_id: "corr" }, evidence);
    expect(run()).toMatchObject(denied("snapshot_unavailable", true));
    expect([rows("approval"), rows("command_log")]).toEqual([0, 0]);
    loaded = true;
    expect(run().status).toBe("ok");
    expect(k.rows("SELECT outcome FROM approval")).toEqual([{ outcome: "ok" }]);
  });

  it("(9) постоянный отказ обработчика: строк approval 0, повтор отдаёт сохранённый отказ с субъектом из той же единицы", () => {
    setup();
    k.st.port.run("UPDATE task SET phase = 'cancelled' WHERE id = 't1'");
    const c1 = pauseOf("t1", "c1");
    const evidence = signed(c1);
    const refused = send(evidence, c1);
    expect(refused).toMatchObject({ status: "rejected", error: { code: "task_closed", retryable: false } });
    expect([rows("approval"), rows("command_log")]).toEqual([0, 1]);
    expect(JSON.parse(k.row<{ actor_json: string }>("SELECT actor_json FROM command_log")!.actor_json)).toStrictEqual(OWNER_ACTOR);
    expect(send(evidence, c1)).toEqual(refused);
  });

  it("(10) неверная подпись не сохраняется: счётчик +1, та же команда с верной подписью исполняется", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    expect(send(forged(c1), c1)).toMatchObject(denied("bad_signature", false));
    expect([rows("command_log"), failures(), paused()]).toEqual([0, 1, "runnable"]);
    expect(send(signed(c1), c1).status).toBe("ok");
  });

  it("(10) истёкшее доказательство: proof_expired, не повторяется, записей 0", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    expect(send(signed(c1, { ttl: -1 }), c1)).toMatchObject(denied("proof_expired", false));
    expect([rows("command_log"), rows("approval"), paused()]).toEqual([0, 0, "runnable"]);
  });

  it("(10) пять неверных подряд — блокировка: шестая с верной подписью получает owner_locked", () => {
    setup();
    for (let n = 0; n < 5; n++) expect(send(forged(pauseOf("t1", `d${n}`)), pauseOf("t1", `d${n}`))).toMatchObject(denied("bad_signature", false));
    expect([failures(), rows("event"), k.row<{ n: number }>("SELECT count(*) n FROM event WHERE action = 'approval.failed'")!.n]).toEqual([5, 5, 5]);
    const c1 = pauseOf("t1", "c1");
    const locked = send(signed(c1), c1);
    expect(locked).toMatchObject(denied("owner_locked", false));
    expect(typeof locked.error?.params.locked_until).toBe("number");
    expect([rows("command_log"), rows("approval"), paused()]).toEqual([0, 0, "runnable"]);
  });

  it("(10) счётчик не записан: отказ с proof_failure_unrecorded и диагностика хоста", () => {
    const seen: unknown[] = [];
    const failing = (port: SqlPort): SqlPort => ({
      ...port,
      run: (sql, params) => {
        if (sql.includes("INTO approval_lockout")) throw new Error("диск");
        return port.run(sql, params);
      },
    } as SqlPort);
    setup({ port: failing, onProofUnrecorded: (info) => seen.push(info) });
    const c1 = pauseOf("t1", "c1");
    const refused = send(forged(c1), c1);
    expect(refused).toMatchObject(denied("bad_signature", false));
    expect(refused.error?.params.proof_failure_unrecorded).toBe(true);
    expect(seen).toEqual([{ reason: "proof_failure_unrecorded", counter_key: "owner-1|ui", actor: { kind: "user", id: "owner" }, correlation_id: "corr" }]);
  });

  it("(10) счётчик не записан и диагностика хоста бросает: ответ тот же отказ, исключение наружу не выходит (QA-03)", () => {
    const failing = (port: SqlPort): SqlPort => ({
      ...port,
      run: (sql, params) => {
        if (sql.includes("INTO approval_lockout")) throw new Error("диск");
        return port.run(sql, params);
      },
    } as SqlPort);
    setup({ port: failing, onProofUnrecorded: () => { throw new Error("host unavailable"); } });
    const c1 = pauseOf("t1", "c1");
    const refused = send(forged(c1), c1);
    expect(refused).toMatchObject(denied("bad_signature", false));
    expect(refused.error?.params.proof_failure_unrecorded).toBe(true);
    expect([rows("command_log"), rows("approval"), paused()]).toEqual([0, 0, "runnable"]);
  });

  it("доказательство без проверяющей зависимости в сборке — unconfigured, владельца нет", () => {
    setup();
    const registry = createOperationRegistry();
    registry.registerOperation("change.decide", () => ({ entityRefs: [] }), "change.decide");
    const app = createApplication({
      uow: k.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => "u-1",
      reportPersistFailure: () => undefined, boundary: k.subjects.boundary,
    });
    const sent = { command_id: command("af"), name: "change.decide", scope: {}, payload: {} };
    expect(app.execute({ ...sent, issued_at: 1, correlation_id: "corr" }, signed(sent))).toMatchObject(denied("unconfigured", false));
    expect([rows("command_log"), rows("event"), rows("approval")]).toEqual([0, 0, 0]);
  });

  it("CLI на govern получает отказ по уровню, а не «нужна подпись» (D673)", () => {
    setup();
    const result = governed().execute(
      { command_id: command("ce"), name: "change.decide", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.cli());
    expect(result).toMatchObject(denied("assurance_too_low", false));
  });

  it("владелец с доказательством получает идентификатор владельца своего экземпляра", () => {
    setup({ boundary: { ownerId: "boss" } });
    const c1 = pauseOf("t1", "c1");
    expect(send(signed(c1), c1).status).toBe("ok");
    expect(JSON.parse(k.row<{ actor_json: string }>("SELECT actor_json FROM event")!.actor_json)).toStrictEqual({ ...OWNER_ACTOR, id: "boss" });
  });

  it("параллельный писатель той же команды на пути свидетельства → сохранённый Result, своя запись откатана", () => {
    setup();
    const sent = { command_id: command("fa"), name: "view.filter", scope: { project: "p1" }, payload: {} };
    const first = send(k.subjects.cli(), sent);
    expect(first.status).toBe("ok");
    const row = k.row("SELECT * FROM command_log")!;
    k.close();
    setup();
    const racing = createOperationRegistry();
    racing.registerOperation("view.filter", (ctx) => {
      const columns = Object.keys(row);
      ctx.tx.run(`INSERT INTO command_log (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
      return { entityRefs: [] };
    }, "task.view");
    const app = createApplication({
      uow: k.uow, registry: racing, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => "r-1",
      reportPersistFailure: () => undefined, boundary: k.subjects.boundary,
    });
    expect(app.execute({ ...sent, issued_at: 1, correlation_id: "corr" }, k.subjects.cli())).toEqual(first);
    expect([rows("command_log"), rows("event")]).toEqual([0, 0]);
  });

  it("вложенная проверка приёмки агента несёт те же факты команды: команду, хэш и основание (QA-05)", () => {
    setup();
    executor("t2", "att-9", "th-9");
    k.st.port.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    const seen: GuardRequest[] = [];
    const spy: Guard = (request) => {
      seen.push(request);
      return { allowed: true, permission: { action: request.action } };
    };
    const registry = createOperationRegistry();
    registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
      authorize: authorizeWithGuard(spy),
      acceptanceQuality: () => ({ review_complete: true, evidence_complete: true }), recordAcceptance: () => ({}),
    }));
    const app = createApplication({
      uow: k.uow, registry, guard: spy, originNodeId: "node-1", now: () => 10_000, newId: () => "n-1", reportPersistFailure: () => undefined,
      boundary: k.subjects.boundary,
    });
    const sent = { command_id: command("9a"), name: "task.accept", scope: { task: "t1", project: "p1", campaign: "c1" }, payload: shownPayload(k.st.port), expected_rev: k.row<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev, issued_at: 1, correlation_id: "corr" };
    expect(app.execute(sent, k.subjects.tool("th-9")).status).toBe("ok");
    const [outer, inner] = [seen[0]!, seen.find((r) => r.action === "acceptance.record")!];
    expect(inner.facts).toBe(outer.facts);
    expect(inner.facts).toMatchObject({ commandId: command("9a"), assurance: "A1attested", basis: { type: "attempt", id: "att-9", taskId: "t2" } });
    expect(inner.attemptId).toBe("att-9");
  });

  it("операция с BEGIN IMMEDIATE (P3B-04g): субъект устанавливается внутри этой единицы", () => {
    setup();
    executor("t1", "att-1", "th-1");
    const seen: (boolean | undefined)[] = [];
    const registry = createOperationRegistry();
    registry.registerOperation("task.locked", (ctx) => (seen.push(ctx.tx.immediate), { entityRefs: [] }), "task.view", true);
    const app = createApplication({
      uow: k.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => "i-1",
      reportPersistFailure: () => undefined, boundary: k.subjects.boundary,
    });
    expect(app.execute({ command_id: command("1a"), name: "task.locked", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.tool("th-1")).status).toBe("ok");
    expect(seen).toEqual([true]);
  });

  it("занятая база на пути свидетельства — storage_busy, повторяемый, записей 0", () => {
    setup();
    const registry = createOperationRegistry();
    registry.registerOperation("task.locked", () => ({ entityRefs: [] }), "task.view", true);
    const app = createApplication({
      uow: { run: () => { throw new StorageBusyError(); }, read: k.uow.read.bind(k.uow) }, registry, guard: () => ({ allowed: true }),
      originNodeId: "node-1", now: () => 10_000, newId: () => "b-1", reportPersistFailure: () => undefined, boundary: k.subjects.boundary,
    });
    expect(app.execute({ command_id: command("2a"), name: "task.locked", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.cli()))
      .toMatchObject({ status: "rejected", error: { code: "storage_busy", retryable: true } });
    expect(rows("command_log")).toBe(0);
  });

  /** Приложение с операциями классов govern и admin: в каталоге их нет. */
  function governed(loaded: () => boolean = () => true) {
    const registry = createOperationRegistry();
    const done = () => ({ entityRefs: [] });
    for (const name of ["change.decide", "node.admit", "task.update", "task.view", "node.preflight"]) registry.registerOperation(name, done, name);
    const snapshot = { layers: OPEN_LAYERS, invariantClass: "ordinary" as const };
    let n = 0;
    return createApplication({
      uow: k.uow, registry, originNodeId: "node-1", now: () => 10_000, newId: () => `g-${++n}`, reportPersistFailure: () => undefined,
      guard: createPermissionGuard({ loadSnapshot: () => (loaded() ? snapshot : undefined), ownerConfigured: () => true, ownerProofEnabled: true }).forExecute,
      boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
    });
  }

  it.each([
    ["change.decide", { status: "rejected", error: { code: "permission_denied", params: { reason: "approval_required" } } }],
    ["node.admit", { status: "rejected", error: { code: "permission_denied", params: { reason: "approval_required" } } }],
    ["task.update", { status: "rejected", error: { code: "permission_denied", params: { reason: "assurance_too_low" } } }],
    ["task.view", { status: "ok" }],
  ])("(10) нужна подпись: панель без доказательства, %s", (name, expected) => {
    setup();
    const result = governed().execute(
      { command_id: command("e1"), name, scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.rpc());
    expect(result).toMatchObject(expected);
  });

  it("узел своим свидетельством выполняет действие, открытое узлу", () => {
    setup();
    const result = governed().execute(
      { command_id: command("ee"), name: "node.preflight", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.peer("n2"));
    expect(result.status).toBe("ok");
    expect(JSON.parse(k.row<{ actor_json: string }>("SELECT actor_json FROM event")!.actor_json))
      .toStrictEqual({ assurance: "A3", id: "n2", kind: "peer_node", via: "federation" });
  });

  it("пауза берёт владельца из проверенных фактов команды", () => {
    setup();
    const c1 = pauseOf("t1", "c1");
    expect(send(signed(c1), c1).status).toBe("ok");
    expect(k.row("SELECT block_reason FROM task WHERE id = 't1'")).toEqual({ block_reason: "paused_by_owner" });
  });

  it("оценка владельца берёт доказательство из фактов команды", () => {
    setup();
    const registry = createOperationRegistry();
    registerCatalogOperations(registry, createEstimateOperations({ originNodeId: "node-1", authorize: () => ({ allowed: true }) }));
    let n = 0;
    const app = createApplication({
      uow: k.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => `e-${++n}`,
      reportPersistFailure: () => undefined, boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
    });
    const sent = { command_id: command("e5"), name: "task.estimate.set", scope: { task: "t1" }, payload: { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false } };
    const run = (evidence: ChannelEvidence) => app.execute({ ...sent, expected_rev: 0, issued_at: 1, correlation_id: "corr" }, evidence);
    expect(run(signed({ ...sent, expected_rev: 0 } as Sent))).toMatchObject({ status: "ok", new_rev: 1 });
    expect(k.row("SELECT given_by_kind, given_by_actor FROM task_estimate")).toEqual({ given_by_kind: "owner", given_by_actor: "owner" });
  });

  // Хэши посчитаны вне проверяемого кода (`shasum -a 256`) от канонической строки значимых элементов команды: имя, область,
  // вид, идентификатор и канал субъекта, ревизия, тело; у установленного агента — ещё тред и основание.
  it.each([
    ["без треда и основания (прежняя форма)", "72ac69610f939e0b0495dbdb2886dc1eec86243a4fde0970f97dc825c127b75c", { status: "rejected", entity_refs: [], error: { code: "command_id_reused" } }],
    ["с тредом и основанием", "36536eee764ec9d06888e5faf68d1a2856b3a37f878359586ff176f6cf6e4e0a", { status: "ok", entity_refs: [] }],
  ])("(7) сохранённая запись команды агента %s: повтор отвечает по хэшу", (_form, hash, expected) => {
    setup();
    executor("t1", "att-1", "th-1");
    const record = { commandId: command("f1"), name: "view.filter", actor: { kind: "agent", id: "exec-7", via: "tool" }, expectedRev: undefined, issuedAt: 10_000 };
    k.uow.run((tx) => recordCommand(tx, record, { request_hash: hash, result: { status: "ok", entity_refs: [], event_id: "stored-1" } }));
    expect(filter("th-1")).toMatchObject(expected);
  });

  it.each([["верная подпись", undefined], ["неверная подпись", "0".repeat(64)]])(
    "доказательство без среды подписи (%s): временный отказ до проверки подписи — одноразовое значение и счётчик неверных не тронуты", (_name, signature) => {
      setup();
      const registry = createOperationRegistry();
      registry.registerOperation("change.decide", () => ({ entityRefs: [] }), "change.decide");
      let mode: "P" | undefined;
      let n = 0;
      const app = createApplication({
        uow: k.uow, registry, originNodeId: "node-1", now: () => 10_000, newId: () => `m-${++n}`, reportPersistFailure: () => undefined,
        guard: createPermissionGuard({ loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true }).forExecute,
        boundary: k.subjects.boundary, ownerProof: { ...k.subjects.ownerProof, envMode: () => mode as never },
      });
      const sent = { command_id: command("b1"), name: "change.decide", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" };
      const proof = k.subjects.proof(sent);
      expect(app.execute(sent, k.subjects.rpc(signature === undefined ? proof : { ...proof, signature }))).toMatchObject(denied("env_mode_required", true));
      expect([rows("command_log"), rows("event"), rows("approval"), rows("approval_lockout")]).toEqual([0, 0, 0, 0]);
      // То же одноразовое значение принимается, когда среда названа: отказ его не израсходовал.
      mode = "P";
      expect(app.execute(sent, k.subjects.rpc(proof)).status).toBe("ok");
      expect(k.rows("SELECT nonce, outcome FROM approval")).toEqual([{ nonce: proof.nonce, outcome: "ok" }]);
    });

  it("обработчик получает замороженную копию фактов: изменить их нельзя, приёмка подписи и журнал идут по исходным", () => {
    setup();
    const written: boolean[] = [];
    let seen: unknown;
    const registry = createOperationRegistry();
    registry.registerOperation("change.decide", (ctx) => {
      const facts = ctx.facts as unknown as { commandId: string; ownerProof: { envMode: string } | undefined };
      seen = structuredClone(ctx.facts);
      for (const write of [() => { facts.ownerProof!.envMode = "G"; }, () => { facts.commandId = "other"; }, () => { facts.ownerProof = undefined; }]) {
        try {
          write();
          written.push(true);
        } catch {
          written.push(false);
        }
      }
      return { entityRefs: [] };
    }, "change.decide");
    let n = 0;
    const app = createApplication({
      uow: k.uow, registry, originNodeId: "node-1", now: () => 10_000, newId: () => `f-${++n}`, reportPersistFailure: () => undefined,
      guard: createPermissionGuard({ loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true }).forExecute,
      boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
    });
    const sent = { command_id: command("f7"), name: "change.decide", scope: {}, payload: {}, issued_at: 1, correlation_id: "corr" };
    const proof = k.subjects.proof(sent);
    expect(app.execute(sent, k.subjects.rpc(proof)).status).toBe("ok");
    expect(seen).toMatchObject({ commandId: sent.command_id, assurance: "A2", ownerProof: { envMode: "P", kind: "primary", not_after: proof.not_after } });
    expect(written).toEqual([false, false, false]);
    expect(k.rows("SELECT command_id, outcome FROM approval")).toEqual([{ command_id: sent.command_id, outcome: "ok" }]);
    expect(JSON.parse(k.row<{ actor_json: string }>("SELECT actor_json FROM event")!.actor_json)).toStrictEqual(OWNER_ACTOR);
  });

  it("вложенная проверка приёмки видит факты команды: владелец по свидетельству принимает", () => {
    setup();
    k.seedAttempt("t1", "att-r", "finished", { assignment: "as-r" });
    k.st.port.run("INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by) VALUES ('rev-1','prof-exec',1,'published',?,'{}',1,1,'seed')", ["a".repeat(64)]);
    k.uow.run((tx) => recordExecutor(tx, {
      id: "link-1", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
    }, { task_id: "t1", assignment_id: "as-r", attempt_id: "att-r", actor_id: "exec-9" }));
    const loadSnapshot = createSnapshotLoader({ controllerNodeId: "node-1", profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) });
    const permissions = createPermissionGuard({ loadSnapshot, ownerConfigured: () => true, ownerProofEnabled: true });
    const registry = createOperationRegistry();
    registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
      authorize: authorizeWithGuard(permissions.forExecute), profileIdOf: (ctx) => `prof-${ctx.actor.id}`,
      acceptanceQuality: () => ({ review_complete: true, evidence_complete: true }), recordAcceptance: () => ({}),
    }));
    let n = 0;
    const app = createApplication({
      uow: k.uow, registry, guard: permissions.forExecute, originNodeId: "node-1", now: () => 10_000, newId: () => `acc-${++n}`,
      reportPersistFailure: () => undefined, boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
    });
    // На ревью задачу отправляет другой агент: отправивший не принимает.
    k.seedAttempt("t1", "att-c", "running", { assignment: "as-r", no: 2 });
    k.subjects.bindThread("att-c", "th-c");
    k.subjects.permanent("att-c", "exec-7");
    k.uow.run((tx) => recordExecutor(tx, {
      id: "link-2", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
    }, { task_id: "t1", assignment_id: "as-r", attempt_id: "att-c", actor_id: "exec-7" }));
    const move = (to: string, n: string) => ({ command_id: command(n), name: "task.transition", scope: { task: "t1" }, payload: { to }, issued_at: 1, correlation_id: "corr" });
    const accept = (n: string) => ({
      command_id: command(n), name: "task.accept", scope: { task: "t1", project: "p1", campaign: "c1" }, payload: shownPayload(k.st.port),
      expected_rev: k.row<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev, issued_at: 1, correlation_id: "corr",
    });
    expect(app.execute(move("review", "ab"), k.subjects.tool("th-c")).error ?? "ok").toBe("ok");
    // (S1-10) Первичное действие `task.accept` — `acceptance.record` (`govern`): предел 30 минут проверяется прямо по нему.
    const records = () => rows("acceptance");
    const before = records();
    expect(app.execute(accept("ad"), signed(accept("ad"), { ttl: 31 * 60_000 })))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "proof_ttl_too_long" } } });
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "review" });
    expect(records()).toBe(before);
    // D818: отказ за командой не записан — та же команда с годной подписью проходит.
    expect(k.row("SELECT count(*) n FROM command_log WHERE command_id = ?", [command("ad")])).toEqual({ n: 0 });
    const again = accept("ad");
    expect(app.execute(again, signed(again, { ttl: 30 * 60_000 })).error ?? "ok").toBe("ok");
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "accepted" });
  });

  /** Агент exec-7 с активной попыткой на задаче. */
  function executor(task: string, attempt: string, thread: string): void {
    k.seedAttempt(task, attempt, "running");
    k.subjects.bindThread(attempt, thread);
    k.subjects.permanent(attempt, "exec-7");
  }
  const finish = (attempt: string) => k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = ?", [attempt]);
  const filter = (thread: string) =>
    k.execute("view.filter", { evidence: k.subjects.tool(thread), command_id: command("f1"), scope: { project: "p1" } });
  const reused = { status: "rejected", entity_refs: [], error: { code: "command_id_reused" } };

  it("(11) повтор агента: тот же тред и основание — прежний ответ; смена основания — command_id_reused", () => {
    setup();
    executor("t1", "att-1", "th-1");
    const first = filter("th-1");
    expect(first.entity_refs).toHaveLength(2);
    expect(filter("th-1")).toEqual(first);
    finish("att-1");
    executor("t3", "att-2", "th-1");
    expect(filter("th-1")).toMatchObject(reused);
  });

  it("(11) другой тред того же исполнителя — command_id_reused", () => {
    setup();
    executor("t1", "att-1", "th-1");
    filter("th-1");
    finish("att-1");
    executor("t2", "att-3", "th-2");
    expect(filter("th-2")).toMatchObject(reused);
  });

  it("(11) та же попытка, перепривязанная к другому треду, — command_id_reused: тред входит в хэш", () => {
    setup();
    executor("t1", "att-1", "th-1");
    filter("th-1");
    k.subjects.bindThread("att-1", "th-2");
    expect(filter("th-2")).toMatchObject(reused);
  });

  it("безопасный режим: сохранённый исход отдаётся по тому же правилу, новая команда — safe_mode", () => {
    let closed = false;
    setup({ safeMode: () => closed });
    executor("t1", "att-1", "th-1");
    const c1 = pauseOf("t2", "c1");
    const evidence = signed(c1);
    const owned = send(evidence, c1);
    const first = filter("th-1");
    closed = true;
    expect(filter("th-1")).toEqual(first);
    expect(send(evidence, c1)).toEqual(owned);
    const c2 = pauseOf("t1", "c2");
    expect(send(signed(c2), c2)).toMatchObject({ status: "rejected", error: { code: "safe_mode", retryable: true } });
  });

  it("неизвестная операция: сохранённый исход отдаётся, иначе unknown_operation; доказательство не проверяется", () => {
    setup();
    const sent = { command_id: command("ab"), name: "change.decide", scope: {}, payload: {} };
    expect(send(forged(sent), sent)).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect([rows("command_log"), failures()]).toEqual([0, undefined]);
    const known = governed().execute({ ...sent, name: "task.view", issued_at: 1, correlation_id: "corr" }, k.subjects.cli());
    expect(known.status).toBe("ok");
    expect(send(k.subjects.cli(), { ...sent, name: "task.view" })).toEqual(known);
  });
});
