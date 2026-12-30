// P3D-01: порядок старта и состояние ready (ADR-0003 §3). Хранилище — настоящий SQL на better-sqlite3 в памяти; хост — двойники.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { PERSIST_GEN_KV_KEY, type KvPort } from "../../storage/instance-identity.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { appendEvent, saveJournalCheckpoints, verifyJournal } from "../../storage/journal.ts";
import { createOutboxRepository, enqueue } from "../../storage/outbox.ts";
import { createSafeModeState } from "../../storage/safe-mode.ts";
import { storageFail, storageOk, type StorageResult } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { createReadyGate, runStartup, type StartupDeps, type StartupStorage } from "./startup.ts";

let st: TestStorage;
let storage: StartupStorage;
let steps: string[];
let kvData: Map<string, unknown>;
let migrateResult: StorageResult<StartupStorage> | null;

const kv: KvPort = {
  get: async <T,>(k: string) => kvData.get(k) as T | undefined,
  set: async (k, v) => void kvData.set(k, v),
};
const gate = createReadyGate();

const mk = (over: Partial<StartupDeps<string>> = {}): StartupDeps<string> => ({
  openDb: () => (steps.push("open_db"), "handle"),
  migrate: (h) => (steps.push(`migrate:${h}`), migrateResult ?? storageOk(storage)),
  kv, clock: { now: () => 5000 }, newId: (() => { let n = 0; return () => `id-${++n}`; })(), createdBy: "orchestration",
  registerHandlers: () => void steps.push("register_handlers"),
  reconcile: {
    attempts: async () => void steps.push("reconcile:attempts"),
    artifacts: async () => void steps.push("reconcile:artifacts"),
  },
  gate,
  ...over,
});

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const safeMode = createSafeModeState();
  storage = { uow: createUnitOfWork(st.port, safeMode.current), safeMode };
  steps = []; kvData = new Map(); migrateResult = null; gate.reset();
});
afterEach(() => st.close());

const outboxRow = (id: string, state: string, cls: string) =>
  st.port.run(
    "INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'k', ?, '{}', ?, ?, 1, 0, 1, 1, 'x')",
    [id, cls, `dk-${id}`, state],
  );
const states = () => st.port.all<{ id: string; state: string }>("SELECT id, state FROM outbox ORDER BY id");

describe("порядок старта", () => {
  it("(1) open_db → migrate → load_identity → register_handlers → reconcile → ready; сверка обоих видов до ready", async () => {
    const out = await runStartup(mk({ reconcile: {
      attempts: async () => { steps.push("reconcile:attempts"); expect(gate.isReady()).toBe(false); },
      artifacts: async () => { steps.push("reconcile:artifacts"); expect(gate.isReady()).toBe(false); },
    } }));
    expect(out).toMatchObject({ status: "ready", journal: "ok" });
    expect(out.steps).toEqual(["open_db", "migrate", "load_identity", "register_handlers", "reconcile"]);
    expect(steps).toEqual(["open_db", "migrate:handle", "register_handlers", "reconcile:attempts", "reconcile:artifacts"]);
    expect(gate.isReady()).toBe(true);
  });

  it("первый запуск создаёт идентичность и зеркало поколения; повторный старт ничего не меняет", async () => {
    await runStartup(mk());
    expect(st.port.get("SELECT value FROM meta WHERE key='instance_uuid'")).toEqual({ value: "id-1" });
    expect(kvData.get(PERSIST_GEN_KV_KEY)).toEqual({ instance_uuid: "id-1", gen: 0 });
    gate.reset();
    expect(await runStartup(mk())).toMatchObject({ status: "ready" });
    expect(st.port.get("SELECT value FROM meta WHERE key='instance_uuid'")).toEqual({ value: "id-1" });
  });

  it("(5) при старте inflight mutating → unknown, inflight read и idempotent → pending", async () => {
    outboxRow("m", "inflight", "mutating"); outboxRow("r", "inflight", "read"); outboxRow("i", "inflight", "idempotent"); outboxRow("d", "done", "mutating");
    await runStartup(mk());
    expect(states()).toEqual([{ id: "d", state: "done" }, { id: "i", state: "pending" }, { id: "m", state: "unknown" }, { id: "r", state: "pending" }]);
  });
});

describe("отказы старта: ready не наступает", () => {
  it("(6) откат базы (kv.gen > meta.persist_gen) → quarantined, quarantineOutbox: mutating pending|inflight → unknown; регистрации и сверки нет", async () => {
    await runStartup(mk());
    gate.reset(); steps = [];
    kvData.set(PERSIST_GEN_KV_KEY, { instance_uuid: "id-1", gen: 9 });
    outboxRow("mp", "pending", "mutating"); outboxRow("mi", "inflight", "mutating"); outboxRow("rp", "pending", "read");
    const out = await runStartup(mk());
    expect(out).toMatchObject({ status: "quarantined", reason: "db_rollback_detected" });
    expect(out.steps).toEqual(["open_db", "migrate", "load_identity"]);
    expect(steps).toEqual(["open_db", "migrate:handle"]);
    expect(gate.isReady()).toBe(false);
    expect(states()).toEqual([{ id: "mi", state: "unknown" }, { id: "mp", state: "unknown" }, { id: "rp", state: "pending" }]);
    expect(storage.safeMode.current()).toBe("db_rollback_detected");
  });

  it("чужой instance_uuid в kv → quarantined(instance_mismatch)", async () => {
    await runStartup(mk());
    gate.reset();
    kvData.set(PERSIST_GEN_KV_KEY, { instance_uuid: "чужой", gen: 0 });
    expect(await runStartup(mk())).toMatchObject({ status: "quarantined", reason: "instance_mismatch" });
    expect(gate.isReady()).toBe(false);
  });

  it("безопасный режим схемы (schema_too_new) → status safe_mode, не ready", async () => {
    await runStartup(mk());
    gate.reset();
    storage.safeMode.enter("schema_too_new");
    const out = await runStartup(mk());
    expect(out).toMatchObject({ status: "safe_mode", reason: "schema_too_new" });
    expect(out.steps).toEqual(["open_db", "migrate", "load_identity"]);
    expect(gate.isReady()).toBe(false);
  });

  it("безопасный режим включился при регистрации обработчиков → safe_mode с этой причиной, сверки нет, не ready", async () => {
    const out = await runStartup(mk({ registerHandlers: () => void (steps.push("register_handlers"), storage.safeMode.enter("key_missing")) }));
    expect(out).toMatchObject({ status: "safe_mode", reason: "key_missing" });
    expect(out.steps).toEqual(["open_db", "migrate", "load_identity", "register_handlers"]);
    expect(steps).toEqual(["open_db", "migrate:handle", "register_handlers"]);
    expect(gate.isReady()).toBe(false);
  });

  it("отказ раннера (migration_failed): дальше migrate шагов нет, обработчики не регистрируются, ready нет", async () => {
    migrateResult = storageFail("migration_failed", "не вышло", "runner_exception");
    const out = await runStartup(mk());
    expect(out).toMatchObject({ status: "failed", step: "migrate", error: { code: "migration_failed", reason: "runner_exception" } });
    expect(out.steps).toEqual(["open_db", "migrate"]);
    expect(steps).toEqual(["open_db", "migrate:handle"]);
    expect(gate.isReady()).toBe(false);
  });

  it("исключение шага или сверки → failed на этом шаге, ready нет", async () => {
    const out = await runStartup(mk({ reconcile: { attempts: async () => { throw new Error("сверка упала"); }, artifacts: async () => undefined } }));
    expect(out).toMatchObject({ status: "failed", step: "reconcile" });
    expect(gate.isReady()).toBe(false);
  });
});

describe("проверка журнала при старте (T141, S-2)", () => {
  const ev = (seq: number) => ({
    id: `e${seq}`, originNodeId: "n1", sourceTs: 1000, receivedTs: 1001, confidence: "observed" as const, actor: { kind: "user" as const, id: "owner" },
    action: "task.created", reason: "тест", correlationId: "c", causationId: "k", entityRefs: [], result: "ok", payload: { n: seq },
  });
  it("нетронутая цепочка → journal=ok; подмена hash строки → journal=down, отчёт монитору, ready остаётся", async () => {
    for (let i = 1; i <= 3; i++) expect(storage.uow.run((tx) => appendEvent(tx, ev(i))).ok).toBe(true);
    const reports: boolean[] = [];
    expect(await runStartup(mk({ reportJournal: (v) => void reports.push(v.ok) }))).toMatchObject({ status: "ready", journal: "ok" });
    gate.reset();
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET hash = 'подмена' WHERE origin_seq = 2");
    const out = await runStartup(mk({ reportJournal: (v) => void reports.push(v.ok) }));
    expect(out).toMatchObject({ status: "ready", journal: "down" });
    expect(reports).toEqual([true, false]);
  });
});

describe("R-04: полная проверка журнала при старте", () => {
  it("подмена hash строки seq=2 НИЖЕ сохранённой точки seq=3 → journal=down (инкрементальная проверка её не видит)", async () => {
    for (let i = 1; i <= 3; i++) {
      expect(storage.uow.run((tx) => appendEvent(tx, { id: `e${i}`, originNodeId: "n1", sourceTs: 1, receivedTs: 2, confidence: "observed", actor: { kind: "user", id: "o" }, action: "a", reason: "r", correlationId: "c", causationId: "k", entityRefs: [], result: "ok", payload: { n: i } })).ok).toBe(true);
    }
    const points = verifyJournal(storage.uow).points;
    expect(points).toHaveLength(1);
    expect(storage.uow.run((tx) => saveJournalCheckpoints(tx, points, 9)).ok).toBe(true);
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET hash = 'подмена' WHERE origin_seq = 2");
    expect(verifyJournal(storage.uow).ok).toBe(true); // контроль сценария: инкрементальная проверка подмену ниже точки не видит
    expect(await runStartup(mk())).toMatchObject({ status: "ready", journal: "down" });
  });
});

describe("атомарность намерения (T047)", () => {
  it("outbox-строка записывается вместе с доменной записью: откат единицы убирает обе", () => {
    expect(() => storage.uow.run((tx) => {
      enqueue(tx, { id: "o1", kind: "thread.spawn", effectClass: "mutating", payload: {}, dedupeKey: "k", createdAt: 1, createdBy: "x" });
      throw new Error("обрыв");
    })).toThrow("обрыв");
    expect(createOutboxRepository(storage.uow).claim(10, 5)).toEqual({ ok: true, value: [] });
  });
});
