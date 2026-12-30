// P3A-06 × P3A-07b: quarantineOutbox как хук onQuarantine(reason, tx) старта (ADR-0002 §5, ADR-0003 §3 п.2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { readMeta, setKeyState } from "./meta.ts";
import { initIdentity, runStartupIdentityCheck, PERSIST_GEN_KV_KEY, type KvPort } from "./instance-identity.ts";
import { createSafeModeState, type SafeModeState } from "./safe-mode.ts";
import { enqueue, quarantineOutbox } from "./outbox.ts";

let st: TestStorage;
let uow: UnitOfWork;
let state: SafeModeState;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  state = createSafeModeState();
  uow = createUnitOfWork(st.port, state.current);
  let seq = 0;
  initIdentity(uow, { newId: () => `uuid-${++seq}`, now: () => 1000, createdBy: "system" });
  uow.run((tx) => tx.run("UPDATE meta SET value='5' WHERE key='persist_gen'"));
  const rows: [string, string, string][] = [
    ["pm", "pending", "mutating"], ["im", "inflight", "mutating"], ["pr", "pending", "read"], ["ir", "inflight", "read"],
    ["pi", "pending", "idempotent"], ["ii", "inflight", "idempotent"], ["dm", "done", "mutating"], ["um", "unknown", "mutating"],
  ];
  for (const [id, s, c] of rows) {
    st.port.run(
      "INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'k', ?, '{}', ?, ?, 0, 0, 1, 1, 'x')",
      [id, c, `dk-${id}`, s],
    );
  }
});
afterEach(() => st.close());

const kv = (gen: number): KvPort => {
  const data = new Map<string, unknown>([[PERSIST_GEN_KV_KEY, { instance_uuid: "uuid-1", gen }]]);
  return { get: async <T,>(k: string) => data.get(k) as T | undefined, set: async (k, v) => void data.set(k, v) };
};
const deps = (extra: Parameters<typeof runStartupIdentityCheck>[0]["onQuarantine"], gen = 7) => ({
  uow, kv: kv(gen), state, now: () => 2000, createdBy: "system", ...(extra ? { onQuarantine: extra } : {}),
});
const outboxStates = () => st.port.all<{ id: string; state: string }>("SELECT id, state FROM outbox ORDER BY id");
const BEFORE = [
  { id: "dm", state: "done" }, { id: "ii", state: "inflight" }, { id: "im", state: "inflight" }, { id: "ir", state: "inflight" },
  { id: "pi", state: "pending" }, { id: "pm", state: "pending" }, { id: "pr", state: "pending" }, { id: "um", state: "unknown" },
];
const AFTER = [
  { id: "dm", state: "done" }, { id: "ii", state: "inflight" }, { id: "im", state: "unknown" }, { id: "ir", state: "inflight" },
  { id: "pi", state: "pending" }, { id: "pm", state: "unknown" }, { id: "pr", state: "pending" }, { id: "um", state: "unknown" },
];
const restoredFrom = () => {
  const r = uow.read((rd) => readMeta(rd));
  return r.ok && r.value !== null ? r.value.restoredFrom : "нет meta";
};
const refused = () => uow.run((tx) => enqueue(tx, { id: "late", kind: "k", effectClass: "mutating", payload: {}, dedupeKey: "late", createdAt: 3000, createdBy: "x" }));

describe("quarantineOutbox как onQuarantine", () => {
  it("откат базы: mutating pending|inflight → unknown ДО включения запрета, в одной единице с restored_from; read и idempotent целы; после возврата запись запрещена", async () => {
    let stateInHook: unknown = "не вызвано";
    let restoredInHook: unknown = "не вызвано";
    const v = await runStartupIdentityCheck(
      deps((_reason, tx) => {
        stateInHook = state.current();
        restoredInHook = tx.get("SELECT value FROM meta WHERE key = 'restored_from'");
        quarantineOutbox(tx);
      }),
    );
    expect(v).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
    expect(stateInHook).toBeNull();
    expect(restoredInHook).not.toBeUndefined(); // restored_from уже записан в этой же транзакции
    expect(outboxStates()).toEqual(AFTER);
    expect(restoredFrom()).toBe('{"reason":"db_rollback_detected","detected_at":2000,"kv_gen":7,"meta_gen":5}');
    const r = refused();
    expect(!r.ok && r.error.code).toBe("safe_mode");
    expect(!r.ok && r.error.reason).toBe("db_rollback_detected");
    expect(outboxStates()).toEqual(AFTER);
  });

  it("сбой quarantineOutbox (база отказывает) откатывает перевод, запись остаётся запрещённой, ошибка видна", async () => {
    st.port.run("CREATE TRIGGER no_outbox_update BEFORE UPDATE ON outbox BEGIN SELECT RAISE(ABORT, 'outbox недоступен'); END");
    await expect(runStartupIdentityCheck(deps((_r, tx) => quarantineOutbox(tx)))).rejects.toThrow();
    expect(outboxStates()).toEqual(BEFORE);
    expect(state.current()).toBe("db_rollback_detected");
    const r = refused();
    expect(!r.ok && r.error.code).toBe("safe_mode");
  });

  it("исключение после quarantineOutbox откатывает перевод, запрет включён", async () => {
    await expect(
      runStartupIdentityCheck(deps((_r, tx) => {
        quarantineOutbox(tx);
        throw new Error("сбой после перевода");
      })),
    ).rejects.toThrow("сбой после перевода");
    expect(outboxStates()).toEqual(BEFORE);
    expect(state.current()).toBe("db_rollback_detected");
    expect(refused().ok).toBe(false);
  });

  it("причина без отката (key_missing): перевод в своей единице до запрета", async () => {
    setKeyState(uow, "key_missing", { now: 1500, createdBy: "system" });
    const v = await runStartupIdentityCheck(deps((_r, tx) => quarantineOutbox(tx), 5));
    expect(v).toEqual({ status: "quarantined", reason: "key_missing" });
    expect(outboxStates()).toEqual(AFTER);
    const r = refused();
    expect(!r.ok && r.error.reason).toBe("key_missing");
  });

  it("проверка пройдена (ok): outbox не тронут, запись разрешена", async () => {
    const v = await runStartupIdentityCheck(deps((_r, tx) => quarantineOutbox(tx), 5));
    expect(v).toEqual({ status: "ok" });
    expect(outboxStates()).toEqual(BEFORE);
    expect(refused().ok).toBe(true);
  });
});
