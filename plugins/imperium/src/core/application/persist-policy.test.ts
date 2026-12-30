// T217: закрытый перечень сохраняемых отказов (ADR-0006 §1), reportPersistFailure, форма сохранённого исхода,
// настоящий отказ COMMIT. Ожидаемые значения — литералы из ADR-0006 §1 и карточки P3B-02.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { createTestEvidence } from "../../../tests/support/ops-kit.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../storage/unit-of-work.ts";
import { TxAbortedError, storageFail, type SqlPort } from "../storage/sql-port.ts";
import { createApplication, type Guard } from "./execute.ts";
import { OperationError, operationError } from "./errors.ts";
import { createOperationRegistry, type OperationHandler } from "./registry.ts";

let st: TestStorage;
let issuer: ReturnType<typeof createTestEvidence>;
let port: SqlPort;
let uow: UnitOfWork;
let registry: ReturnType<typeof createOperationRegistry>;
let calls: Record<string, number>;
let behaviour: Record<string, OperationHandler>;
let counter: number;
let clock: number;
let reports: { name: string; code: string }[];

const id = (n: number) => `01930000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;
const env = (name: string, over: Record<string, unknown> = {}) => ({
  command_id: id(1), name, scope: { project: "p1" }, payload: { id: "t1" }, issued_at: 1000, correlation_id: "corr-1", ...over,
});
const count = (table: string) => (st.port.get(`SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n;
const allow: Guard = () => ({ allowed: true });
const mk = (over: Partial<Parameters<typeof createApplication>[0]> = {}) =>
  issuer.application({
    uow, registry, guard: allow, originNodeId: "node-1", now: () => clock, newId: () => id(counter++),
    reportPersistFailure: (f) => { reports.push({ ...f }); }, ...over,
  });

const OPS = ["op.domain", "op.not_found", "op.async", "op.constraint", "op.unchecked", "op.dedupe", "op.insert"] as const;

beforeEach(() => {
  st = createTestStorage();
  port = st.port;
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  issuer = createTestEvidence(st);
  uow = createUnitOfWork(port, () => null);
  registry = createOperationRegistry();
  calls = {}; behaviour = {}; reports = []; counter = 100; clock = 5000;
  for (const name of OPS) {
    registry.registerOperation(name, (ctx) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return (behaviour[name] as OperationHandler)(ctx);
    }, "task.create");
  }
  const insertTask: OperationHandler = (ctx) => {
    ctx.tx.run(
      "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'x', 'inbox', 'runnable', ?, ?, 'o')",
      [ctx.now, ctx.now],
    );
    return { entityRefs: [{ type: "task", id: "t1", rev: 1 }], newRev: 1 };
  };
  behaviour["op.insert"] = insertTask;
  behaviour["op.domain"] = () => { throw new OperationError(operationError("domain_rule", { rule: "x" })); };
  behaviour["op.not_found"] = () => { throw new OperationError(operationError("task_not_found", { id: "t1" })); };
  behaviour["op.async"] = (() => Promise.resolve({ entityRefs: [] })) as never;
  behaviour["op.constraint"] = (ctx) => {
    ctx.tx.run("INSERT INTO task (id) VALUES ('broken')");
    return { entityRefs: [] };
  };
  behaviour["op.unchecked"] = insertTask;
  behaviour["op.dedupe"] = (ctx) => ({
    entityRefs: [{ type: "task", id: "t1", rev: 1 }],
    pending: [{ kind: "remote.dispatch", effectClass: "mutating", payload: { n: ctx.now }, dedupeKey: "same" }],
  });
});
afterEach(() => st.close());

describe("T217 R2-02: сохраняются доменные отказы и constraint_violation", () => {
  it.each([["op.domain", "domain_rule"], ["op.not_found", "task_not_found"]])("%s → %s сохранён: после смены состояния повтор снова rejected, обработчик не вызван", (name, code) => {
    const app = mk();
    const first = app.execute(env(name), OWNER);
    expect(first).toMatchObject({ status: "rejected", error: { code, retryable: false } });
    expect(count("command_log")).toBe(1);
    behaviour[name] = (ctx) => { ctx.tx.run("SELECT 1"); return { entityRefs: [] }; };
    expect(app.execute(env(name), OWNER)).toEqual(first);
    expect(calls[name]).toBe(1);
  });
  it("constraint_violation сохранён: отказ не меняется при повторе", () => {
    const app = mk();
    const first = app.execute(env("op.constraint"), OWNER);
    expect(first).toMatchObject({ status: "rejected", error: { code: "constraint_violation", retryable: false } });
    expect(count("command_log")).toBe(1);
    expect(app.execute(env("op.constraint"), OWNER)).toEqual(first);
    expect(calls["op.constraint"]).toBe(1);
  });
});

describe("T217 R2-02: ошибки программы не сохраняются", () => {
  it("async_handler: после исправления обработчика тот же command_id исполняется", () => {
    const app = mk();
    expect(app.execute(env("op.async"), OWNER)).toMatchObject({ status: "rejected", error: { code: "invalid_argument", params: { reason: "async_handler" } } });
    expect(count("command_log")).toBe(0);
    behaviour["op.async"] = behaviour["op.insert"] as OperationHandler;
    expect(app.execute(env("op.async"), OWNER).status).toBe("ok");
    expect(count("task")).toBe(1);
  });
  it("rev_unchecked: не сохранён, после исправления исполняется", () => {
    const app = mk();
    expect(app.execute(env("op.unchecked", { expected_rev: 3 }), OWNER).error?.code).toBe("rev_unchecked");
    expect(count("command_log")).toBe(0);
    behaviour["op.unchecked"] = (ctx) => { ctx.checkRev(3); return (behaviour["op.insert"] as OperationHandler)(ctx); };
    expect(app.execute(env("op.unchecked", { expected_rev: 3 }), OWNER).status).toBe("ok");
  });
  it("dedupe_conflict outbox: не сохранён, после исправления исполняется", () => {
    behaviour["op.dedupe"] = (ctx) => ({
      entityRefs: [{ type: "task", id: "t1", rev: 1 }],
      pending: [
        { kind: "remote.dispatch", effectClass: "mutating", payload: { n: 1 }, dedupeKey: "same" },
        { kind: "remote.dispatch", effectClass: "mutating", payload: { n: 2 }, dedupeKey: "same" },
      ],
    });
    const app = mk();
    const first = app.execute(env("op.dedupe"), OWNER);
    expect(first.status).toBe("rejected");
    expect(first.error?.code).toBe("invalid_argument");
    expect(first.error?.params).toMatchObject({ reason: "dedupe_conflict" });
    expect(count("command_log")).toBe(0);
    behaviour["op.dedupe"] = (ctx) => ({ entityRefs: [{ type: "task", id: "t1", rev: 1 }], pending: [{ kind: "remote.dispatch", effectClass: "mutating", payload: { n: ctx.now }, dedupeKey: "one" }] });
    expect(app.execute(env("op.dedupe"), OWNER).status).toBe("accepted_pending");
  });
  it("operation_failed (отказ хранения) не сохранён", () => {
    const failing = { run: () => storageFail("migration_failed", "диск", "SQLITE_IOERR"), read: uow.read.bind(uow) } as UnitOfWork;
    const r = mk({ uow: failing }).execute(env("op.insert"), OWNER);
    expect(r.error).toMatchObject({ code: "operation_failed", retryable: false });
    expect(count("command_log")).toBe(0);
  });
  it("guard вернул мусор → permission_denied/guard_invalid, не сохранён: после исправления guard команда исполняется", () => {
    const first = mk({ guard: (() => ({ allowed: 1 })) as never }).execute(env("op.insert"), OWNER);
    expect(first).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "guard_invalid" } } });
    expect(count("command_log")).toBe(0);
    expect(mk().execute(env("op.insert"), OWNER).status).toBe("ok");
  });
  it("неканонический payload → invalid_envelope (не исключение), не сохранён", () => {
    const r = mk().execute(env("op.insert", { payload: { when: undefined, fn: () => 1 } }), OWNER);
    expect(r).toMatchObject({ status: "rejected", error: { code: "invalid_envelope" } });
    expect(count("command_log")).toBe(0);
  });
});

describe("T217 N25: повтор известной команды при снятой операции", () => {
  it("операция снята с регистрации → сохранённый Result, а не unknown_operation", () => {
    const first = mk().execute(env("op.insert"), OWNER);
    expect(first.status).toBe("ok");
    const empty = createOperationRegistry();
    expect(mk({ registry: empty }).execute(env("op.insert"), OWNER)).toEqual(first);
    expect(mk({ registry: empty }).execute(env("op.insert", { command_id: id(2) }), OWNER).error?.code).toBe("unknown_operation");
  });
});

describe("T217 R2-03: reportPersistFailure", () => {
  const denyGuard: Guard = () => ({ allowed: false, code: "no_right" });
  it("persistRejected вернул ошибку → вызов ровно 1 раз, ответ прежний, без payload", () => {
    let runs = 0;
    const flaky = {
      run: (fn: never) => { runs += 1; return runs === 1 ? uow.run(fn) : storageFail("migration_failed", "диск", "SQLITE_IOERR"); },
      read: uow.read.bind(uow),
    } as UnitOfWork;
    const r = mk({ uow: flaky, guard: denyGuard }).execute(env("op.insert", { payload: { secret: "s3cr3t" } }), OWNER);
    expect(r).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(reports).toEqual([{ name: "op.insert", code: "permission_denied" }]);
    expect(JSON.stringify(reports)).not.toContain("s3cr3t");
    expect(count("command_log")).toBe(0);
  });
  it("N26: persistRejected бросил исключение → вызов 1 раз, ответ прежний", () => {
    let runs = 0;
    const throwing = {
      run: (fn: never) => { runs += 1; if (runs === 1) return uow.run(fn); throw new Error("boom"); },
      read: uow.read.bind(uow),
    } as UnitOfWork;
    const r = mk({ uow: throwing, guard: denyGuard }).execute(env("op.insert"), OWNER);
    expect(r).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(reports).toEqual([{ name: "op.insert", code: "permission_denied" }]);
  });
  it("успешное сохранение отказа и успех команды не порождают отчёта", () => {
    mk({ guard: denyGuard }).execute(env("op.insert"), OWNER);
    mk().execute(env("op.insert", { command_id: id(2) }), OWNER);
    expect(reports).toEqual([]);
  });
  it("сам reportPersistFailure бросил → ответ прежний", () => {
    let runs = 0;
    const throwingUow = { run: (fn: never) => (++runs === 1 ? uow.run(fn) : storageFail("migration_failed", "x")), read: uow.read.bind(uow) } as UnitOfWork;
    const r = mk({ uow: throwingUow, guard: denyGuard, reportPersistFailure: () => { throw new Error("log down"); } }).execute(env("op.insert"), OWNER);
    expect(r.error?.code).toBe("permission_denied");
  });
});

describe("T217 R2-04: время и форма сохранённого исхода", () => {
  const createdAt = () => (st.port.get("SELECT created_at FROM command_log") as { created_at: number }).created_at;
  it("отказ при issued_at в будущем → command_log.created_at = now ядра", () => {
    mk({ guard: () => ({ allowed: false, code: "no_right" }) }).execute(env("op.insert", { issued_at: 99_999_999_999 }), OWNER);
    expect(createdAt()).toBe(5000);
  });
  const seed = (outcome: string) =>
    st.port.run(
      "INSERT INTO command_log (command_id, actor_json, name, outcome_json, created_at, updated_at, created_by) VALUES (?, ?, 'op.insert', ?, 1, 1, 'owner')",
      [id(1), '{"assurance":"A2","id":"owner","kind":"user","via":"ui"}', outcome],
    );
  it.each([
    ["error без i18n_key", '{"request_hash":"h","result":{"status":"rejected","entity_refs":[],"event_id":null,"error":{"code":"x","params":{},"retryable":false}}}'],
    ["new_rev строкой", '{"request_hash":"h","result":{"status":"ok","entity_refs":[],"event_id":"e","new_rev":"5"}}'],
  ])("%s → повреждённый исход: unknown/stored_outcome_malformed, ничего не выполнено", (_t, outcome) => {
    seed(outcome);
    const r = mk().execute(env("op.insert"), OWNER);
    expect(r).toMatchObject({ status: "unknown", error: { code: "stored_outcome_malformed" } });
    expect(count("task")).toBe(0);
  });
});

describe("T217: ИМИТАЦИЯ отказа фиксации на уровне порта (оператор COMMIT не исполняется)", () => {
  // Это имитация, не отказ SQLite: обёртка сама делает ROLLBACK и бросает IOERR. Настоящий отказ оператора COMMIT — в блоке ниже.
  it("порт сообщил отказ фиксации → unknown, command_log и task пусты; повтор того же конверта исполняется один раз", () => {
    let failCommit = true;
    const wrapped: SqlPort = {
      run: (sql, params) => port.run(sql, params),
      get: (sql, params) => port.get(sql, params),
      all: (sql, params) => port.all(sql, params),
      transaction: (fn) => {
        port.run("BEGIN");
        let value: ReturnType<typeof fn>;
        try {
          value = fn();
        } catch (error) {
          port.run("ROLLBACK");
          throw error;
        }
        if (failCommit) {
          port.run("ROLLBACK");
          throw Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" });
        }
        port.run("COMMIT");
        return value;
      },
    };
    const app = mk({ uow: createUnitOfWork(wrapped, () => null) });
    const first = app.execute(env("op.insert"), OWNER);
    expect(first).toMatchObject({ status: "unknown", error: { code: "transaction_aborted", retryable: true, original_detail: "disk I/O error" } });
    expect(count("command_log")).toBe(0);
    expect(count("task")).toBe(0);
    expect(count("event")).toBe(0);
    failCommit = false;
    const second = app.execute(env("op.insert"), OWNER);
    expect(second.status).toBe("ok");
    expect(app.execute(env("op.insert"), OWNER)).toEqual(second);
    expect(calls["op.insert"]).toBe(2);
    expect(count("task")).toBe(1);
    expect(count("command_log")).toBe(1);
  });
});

describe("T240 R-02: временные отказы guard не сохраняются", () => {
  const snapshotGuard = (loaded: { value: boolean }): Guard => () =>
    loaded.value ? { allowed: true } : { allowed: false, code: "snapshot_unavailable" };
  it.each(["snapshot_unavailable", "env_mode_required"])("%s → retryable, не сохранён; после исправления команда исполняется (проба P7)", (code) => {
    const first = mk({ guard: () => ({ allowed: false, code }) }).execute(env("op.insert"), OWNER);
    expect(first).toMatchObject({ status: "rejected", error: { code: "permission_denied", retryable: true, params: { reason: code } } });
    expect(count("command_log")).toBe(0);
    expect(mk().execute(env("op.insert"), OWNER).status).toBe("ok");
    expect(calls["op.insert"]).toBe(1);
  });
  it("загрузчик исправлен: тот же конверт исполняется", () => {
    const loaded = { value: false };
    const app = mk({ guard: snapshotGuard(loaded) });
    expect(app.execute(env("op.insert"), OWNER).error?.retryable).toBe(true);
    loaded.value = true;
    expect(app.execute(env("op.insert"), OWNER).status).toBe("ok");
  });
  it("R-15: причина guard не перекрывается его params", () => {
    const r = mk({ guard: () => ({ allowed: false, code: "not_granted", params: { reason: "подмена", layer: "role" } }) }).execute(env("op.insert"), OWNER);
    expect(r.error?.params).toEqual({ layer: "role", reason: "not_granted" });
  });
  it("обычный отказ права по-прежнему сохраняется", () => {
    mk({ guard: () => ({ allowed: false, code: "not_granted" }) }).execute(env("op.insert"), OWNER);
    expect(count("command_log")).toBe(1);
  });
});

describe("T240 D-02: настоящий отказ оператора COMMIT (отложенное ограничение SQLite)", () => {
  // Оператор COMMIT исполняет SQLite и проваливает его сам: нарушено отложенное ограничение внешнего ключа, проверяемое
  // только при фиксации. Обёртка порта (граница адаптера) превращает этот отказ фиксации в TxAbortedError, как требует
  // C-STO-1 («транзакция снята SQLite»); `unknown` выдаётся только в этом случае.
  const setup = () => {
    port.run("PRAGMA foreign_keys = ON");
    port.run("CREATE TABLE t240_parent (id TEXT PRIMARY KEY)");
    port.run("CREATE TABLE t240_child (id TEXT PRIMARY KEY, pid TEXT REFERENCES t240_parent(id) DEFERRABLE INITIALLY DEFERRED)");
    const commitStatements: string[] = [];
    const sqliteErrors: string[] = [];
    const wrapped: SqlPort = {
      run: (sql, params) => port.run(sql, params),
      get: (sql, params) => port.get(sql, params),
      all: (sql, params) => port.all(sql, params),
      transaction: (fn) => {
        port.run("BEGIN");
        let value: ReturnType<typeof fn>;
        try {
          value = fn();
        } catch (error) {
          port.run("ROLLBACK");
          throw error;
        }
        commitStatements.push("COMMIT");
        try {
          port.run("COMMIT");
        } catch (error) {
          sqliteErrors.push(error instanceof Error ? error.message : String(error));
          port.run("ROLLBACK");
          throw new TxAbortedError();
        }
        return value;
      },
    };
    return { app: mk({ uow: createUnitOfWork(wrapped, () => null) }), commitStatements, sqliteErrors };
  };
  const childCount = () => count("t240_child");

  it("COMMIT провален SQLite → unknown/transaction_aborted; задача, событие, command_log и строка-нарушитель откатаны", () => {
    const { app, commitStatements, sqliteErrors } = setup();
    behaviour["op.insert"] = (ctx) => {
      ctx.tx.run("INSERT INTO t240_child (id, pid) VALUES ('c1', 'нет-такого-родителя')");
      return { entityRefs: [{ type: "task", id: "t1", rev: 1 }], newRev: 1 };
    };
    const r = app.execute(env("op.insert"), OWNER);
    expect(commitStatements).toEqual(["COMMIT"]);
    expect(r).toMatchObject({ status: "unknown", error: { code: "transaction_aborted", retryable: true } });
    expect(sqliteErrors).toHaveLength(1);
    expect(sqliteErrors[0]).toMatch(/FOREIGN KEY constraint failed/i);
    expect(childCount()).toBe(0);
    expect(count("event")).toBe(0);
    expect(count("command_log")).toBe(0);
  });
  it("повтор того же конверта после исправления исполняется один раз", () => {
    const { app } = setup();
    let broken = true;
    behaviour["op.insert"] = (ctx) => {
      ctx.tx.run("INSERT INTO t240_child (id, pid) VALUES ('c1', ?)", [broken ? "нет" : "p1"]);
      return { entityRefs: [{ type: "task", id: "t1", rev: 1 }], newRev: 1 };
    };
    port.run("INSERT INTO t240_parent (id) VALUES ('p1')");
    expect(app.execute(env("op.insert"), OWNER).status).toBe("unknown");
    broken = false;
    const second = app.execute(env("op.insert"), OWNER);
    expect(second.status).toBe("ok");
    expect(app.execute(env("op.insert"), OWNER)).toEqual(second);
    expect(calls["op.insert"]).toBe(2);
    expect(count("command_log")).toBe(1);
    expect(childCount()).toBe(1);
  });
  it("unknown только при отказе фиксации: ошибка обработчика до COMMIT — rejected, без COMMIT", () => {
    const { app, commitStatements } = setup();
    behaviour["op.insert"] = () => { throw new Error("до фиксации"); };
    expect(app.execute(env("op.insert"), OWNER)).toMatchObject({ status: "rejected", error: { code: "internal_error" } });
    expect(commitStatements).toEqual([]);
  });
  it("без нарушения ограничения тот же порт фиксирует успешно", () => {
    const { app, commitStatements } = setup();
    expect(app.execute(env("op.insert"), OWNER).status).toBe("ok");
    expect(commitStatements).toEqual(["COMMIT"]);
    expect(count("command_log")).toBe(1);
  });
});

describe("T240 QA M53–M58: коды программы, брошенные самим обработчиком, не сохраняются", () => {
  it.each(["invalid_argument", "operation_failed", "command_id_reused", "internal_error", "invalid_envelope", "rev_unchecked"])(
    "%s (retryable=false) → rejected, command_log пуст, после исправления исполняется", (code) => {
      behaviour["op.domain"] = () => { throw new OperationError(operationError(code)); };
      const app = mk();
      expect(app.execute(env("op.domain"), OWNER)).toMatchObject({ status: "rejected", error: { code, retryable: false } });
      expect(count("command_log")).toBe(0);
      behaviour["op.domain"] = behaviour["op.insert"] as OperationHandler;
      expect(app.execute(env("op.domain"), OWNER).status).toBe("ok");
    },
  );
  it("доменный код того же вида (retryable=false) сохраняется — граница перечня", () => {
    behaviour["op.domain"] = () => { throw new OperationError(operationError("illegal_transition")); };
    mk().execute(env("op.domain"), OWNER);
    expect(count("command_log")).toBe(1);
  });
});
