// P3A-07, проверки (2)–(5): сверка счётчика поколения при старте и запрет мутаций в quarantined.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "./unit-of-work.ts";
import { putMeta, readMeta, setKeyState, type MetaRecord } from "./meta.ts";
import {
  checkStartupIdentity, initIdentity, mirrorPersistGen, runStartupIdentityCheck, PERSIST_GEN_KV_KEY, type KvPort,
} from "./instance-identity.ts";
import { createSafeModeState, safeModeMessage, type SafeModeReason } from "./safe-mode.ts";

const memoryKv = (initial: Record<string, unknown> = {}): KvPort & { readonly data: Map<string, unknown> } => {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    get: async <T,>(key: string) => data.get(key) as T | undefined,
    set: async (key, value) => void data.set(key, value),
  };
};

const base: MetaRecord = {
  instanceUuid: "uuid-1", nodeId: "uuid-2", clusterId: null, role: "standalone", persistGen: 5, keyState: "ok", restoredFrom: null,
};

describe("checkStartupIdentity", () => {
  it("(2) kv.persist_gen=7, meta.persist_gen=5 → quarantined(db_rollback_detected)", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 7 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
  });

  it("(3) равные значения → ok", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 5 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "ok" });
  });

  it("kv.gen < meta.gen допустим (падение между коммитом и записью kv)", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 4 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "ok" });
  });

  it("kv пуст (первый запуск) → ok", async () => {
    expect(await checkStartupIdentity(memoryKv(), base)).toEqual({ status: "ok" });
  });

  it("граница: kv.gen=6, meta=5 → откат (разница в 1)", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 6 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
  });

  it("(4) key_state='key_missing' → quarantined(key_missing)", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 5 } });
    expect(await checkStartupIdentity(kv, { ...base, keyState: "key_missing" })).toEqual({ status: "quarantined", reason: "key_missing" });
  });

  it("другой instance_uuid в kv → quarantined(instance_mismatch)", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "other", gen: 1 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "instance_mismatch" });
  });

  it("повреждённое значение kv → quarantined(kv_unreadable), а не ok", async () => {
    for (const bad of ["x", { gen: "7" }, { instance_uuid: "uuid-1", gen: -1 }, { instance_uuid: "uuid-1", gen: 1.5 }, null]) {
      const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: bad });
      expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "kv_unreadable" });
    }
  });

  it("D-01: kv.get отклонён (хост недоступен) → quarantined(kv_unreadable), а не исключение", async () => {
    const kv: KvPort = { get: async () => { throw new Error("kv недоступен"); }, set: async () => undefined };
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "kv_unreadable" });
  });

  it("D-04/M9: чужой instance_uuid важнее отката (kv.gen=9 > meta=5, но экземпляр другой) → instance_mismatch", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "other", gen: 9 } });
    expect(await checkStartupIdentity(kv, base)).toEqual({ status: "quarantined", reason: "instance_mismatch" });
  });

  it("откат важнее key_missing: при обоих признаках причина db_rollback_detected", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 9 } });
    expect(await checkStartupIdentity(kv, { ...base, keyState: "key_missing" })).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
  });
});

describe("mirrorPersistGen (F-03: зеркало не понижается)", () => {
  it("перекрывающиеся записи: gen 5 медленная, gen 6 быстрая → в kv остаётся 6", async () => {
    const data = new Map<string, unknown>();
    let n = 0;
    const slowFirst: KvPort = {
      get: async <T,>(k: string) => data.get(k) as T | undefined,
      set: async (k, v) => {
        const delay = ++n === 1 ? 30 : 0;
        await new Promise((r) => setTimeout(r, delay));
        data.set(k, v);
      },
    };
    await Promise.all([mirrorPersistGen(slowFirst, { ...base, persistGen: 5 }), mirrorPersistGen(slowFirst, { ...base, persistGen: 6 })]);
    expect(data.get("imperium.persist_gen")).toEqual({ instance_uuid: "uuid-1", gen: 6 });
  });

  it("запись меньшего поколения после большего не понижает зеркало", async () => {
    const kv = memoryKv();
    await mirrorPersistGen(kv, { ...base, persistGen: 6 });
    await mirrorPersistGen(kv, { ...base, persistGen: 5 });
    expect(kv.data.get("imperium.persist_gen")).toEqual({ instance_uuid: "uuid-1", gen: 6 });
  });

  it("сбой одной записи не ломает очередь: следующая проходит", async () => {
    const data = new Map<string, unknown>();
    let fail = true;
    const kv: KvPort = {
      get: async <T,>(k: string) => data.get(k) as T | undefined,
      set: async (k, v) => {
        if (fail) { fail = false; throw new Error("kv недоступен"); }
        data.set(k, v);
      },
    };
    await expect(mirrorPersistGen(kv, { ...base, persistGen: 1 })).rejects.toThrow("kv недоступен");
    await mirrorPersistGen(kv, { ...base, persistGen: 2 });
    expect(data.get("imperium.persist_gen")).toEqual({ instance_uuid: "uuid-1", gen: 2 });
  });

  it("пишет {instance_uuid, gen} под ключом imperium.persist_gen", async () => {
    const kv = memoryKv();
    await mirrorPersistGen(kv, { ...base, persistGen: 3 });
    expect(PERSIST_GEN_KV_KEY).toBe("imperium.persist_gen");
    expect(kv.data.get("imperium.persist_gen")).toEqual({ instance_uuid: "uuid-1", gen: 3 });
  });
});


describe("одно состояние безопасного режима (F-01)", () => {
  it("модуль не экспортирует обходов: ни ворот, ни второй единицы работы", async () => {
    const names = Object.keys(await import("./instance-identity.ts")).sort();
    expect(names).toEqual(["PERSIST_GEN_KV_KEY", "checkStartupIdentity", "initIdentity", "mirrorPersistGen", "runStartupIdentityCheck"]);
  });

  it("каждая причина карантина имеет своё русское сообщение", () => {
    const reasons: SafeModeReason[] = ["db_rollback_detected", "key_missing", "instance_mismatch", "kv_unreadable", "identity_missing", "meta_unreadable"];
    const texts = reasons.map((r) => safeModeMessage(r));
    expect(new Set(texts).size).toBe(6);
    for (const t of texts) expect(t).toMatch(/[А-Яа-яЁё]{4,}/);
  });

  it("createSafeModeState: первая причина сохраняется, current читается без вызова", () => {
    const s = createSafeModeState();
    expect(s.current()).toBeNull();
    expect(s.enter("key_missing")).toBe(true);
    expect(s.enter("schema_too_new")).toBe(false);
    expect(s.current()).toBe("key_missing");
    expect(createSafeModeState("schema_too_new").current()).toBe("schema_too_new");
  });
});

describe("runStartupIdentityCheck", () => {
  let st: TestStorage;
  let uow: UnitOfWork;
  let state: ReturnType<typeof createSafeModeState>;
  let seq = 0;
  const meta0 = () => {
    st = createTestStorage();
    runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    initIdentity(uow, { newId: () => `uuid-${++seq}`, now: () => 1000, createdBy: "system" });
    uow.run((tx) => tx.run("UPDATE meta SET value='5' WHERE key='persist_gen'"));
    st.port.run("CREATE TABLE probe (x TEXT)");
  };
  beforeEach(() => {
    seq = 0;
    meta0();
  });
  afterEach(() => st.close());
  const stored = () => {
    const r = uow.read((rd) => readMeta(rd));
    if (!r.ok || r.value === null) throw new Error("нет meta");
    return r.value;
  };
  const deps = (kv: KvPort, extra: { now?: number; onQuarantine?: (r: SafeModeReason, tx: Tx) => void } = {}) => ({
    uow, kv, state, now: () => extra.now ?? 2000, createdBy: "system",
    ...(extra.onQuarantine ? { onQuarantine: extra.onQuarantine } : {}),
  });
  const write = () => uow.run((tx) => tx.run("INSERT INTO probe VALUES ('a')"));
  const rollbackKv = (gen = 7) => memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen } });
  const LITERAL = '{"reason":"db_rollback_detected","detected_at":2000,"kv_gen":7,"meta_gen":5}';

  it("ok: состояние пусто, запись проходит, restored_from не тронут", async () => {
    const kv = memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 5 } });
    expect(await runStartupIdentityCheck(deps(kv))).toEqual({ status: "ok" });
    expect(state.current()).toBeNull();
    expect(stored().restoredFrom).toBeNull();
    expect(write().ok).toBe(true);
  });

  it("откат: запись по ЛЮБОМУ пути отказывает safe_mode с причиной, чтение работает, restored_from записан", async () => {
    expect(await runStartupIdentityCheck(deps(rollbackKv()))).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
    expect(state.current()).toBe("db_rollback_detected");
    const r = write();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: "safe_mode", reason: "db_rollback_detected" });
    expect(uow.read((rd) => rd.get("SELECT COUNT(*) AS n FROM probe"))).toEqual({ n: 0 });
    expect(stored().restoredFrom).toBe(LITERAL);
  });

  it("порядок: restored_from записан ДО включения состояния", async () => {
    let seenAtEnter: string | null = "не вызвано";
    const orig = state.enter;
    state.enter = (reason) => {
      seenAtEnter = stored().restoredFrom;
      return orig(reason);
    };
    await runStartupIdentityCheck(deps(rollbackKv()));
    expect(seenAtEnter).toBe(LITERAL);
  });

  it("F-02: прежний restored_from от администратора + новый откат → значение обновлено", async () => {
    uow.run((tx) => putMeta(tx, "restored_from", "восстановлено администратором 2026-11-01", { now: 1100, createdBy: "admin" }));
    await runStartupIdentityCheck(deps(rollbackKv()));
    expect(stored().restoredFrom).toBe(LITERAL);
  });

  it("F-02: повторный старт с теми же kv/meta не перезаписывает restored_from", async () => {
    await runStartupIdentityCheck(deps(rollbackKv()));
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    await runStartupIdentityCheck(deps(rollbackKv(), { now: 9000 }));
    expect(stored().restoredFrom).toBe(LITERAL);
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("F-02: другой инцидент (kv_gen 8) → запись обновлена", async () => {
    await runStartupIdentityCheck(deps(rollbackKv()));
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    await runStartupIdentityCheck(deps(rollbackKv(8), { now: 9000 }));
    expect(stored().restoredFrom).toBe('{"reason":"db_rollback_detected","detected_at":9000,"kv_gen":8,"meta_gen":5}');
  });

  it("F-02: отказ записи restored_from виден в результате, карантин всё равно включён", async () => {
    st.port.run("CREATE TRIGGER no_restored BEFORE INSERT ON meta WHEN NEW.key='restored_from' BEGIN SELECT RAISE(ABORT,'запрет'); END");
    st.port.run("CREATE TRIGGER no_restored_u BEFORE UPDATE ON meta WHEN NEW.key='restored_from' BEGIN SELECT RAISE(ABORT,'запрет'); END");
    const v = await runStartupIdentityCheck(deps(rollbackKv()));
    expect(v).toMatchObject({ status: "quarantined", reason: "db_rollback_detected", restoredFromError: { code: "constraint_violation" } });
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("F-02: безопасный режим схемы уже включён → отказ записи виден, причина схемы остаётся", async () => {
    state = createSafeModeState("schema_too_new");
    uow = createUnitOfWork(st.port, state.current);
    const v = await runStartupIdentityCheck(deps(rollbackKv()));
    expect(v).toMatchObject({ status: "quarantined", reason: "db_rollback_detected", restoredFromError: { code: "safe_mode", reason: "schema_too_new" } });
    expect(state.current()).toBe("schema_too_new");
  });

  it("key_missing из meta: состояние включено, restored_from не пишется", async () => {
    setKeyState(uow, "key_missing", { now: 1500, createdBy: "system" });
    expect(await runStartupIdentityCheck(deps(memoryKv()))).toEqual({ status: "quarantined", reason: "key_missing" });
    expect(state.current()).toBe("key_missing");
    expect(stored().restoredFrom).toBeNull();
  });

  it("F-05: нет идентичности → identity_missing", async () => {
    st.port.run("DELETE FROM meta WHERE key IN ('instance_uuid','node_id','role','persist_gen','key_state')");
    expect(await runStartupIdentityCheck(deps(memoryKv()))).toEqual({ status: "quarantined", reason: "identity_missing" });
    expect(state.current()).toBe("identity_missing");
    expect(write().ok).toBe(false);
  });

  it("F-05: повреждённая meta → meta_unreadable, а не identity_missing", async () => {
    st.port.run("UPDATE meta SET value='abc' WHERE key='persist_gen'");
    expect(await runStartupIdentityCheck(deps(memoryKv()))).toEqual({ status: "quarantined", reason: "meta_unreadable" });
    expect(state.current()).toBe("meta_unreadable");
  });

  it("точка расширения: onQuarantine вызывается один раз с причиной, при ok — ни разу", async () => {
    const calls: string[] = [];
    await runStartupIdentityCheck(deps(memoryKv({ [PERSIST_GEN_KV_KEY]: { instance_uuid: "uuid-1", gen: 5 } }), { onQuarantine: (r) => void calls.push(r) }));
    expect(calls).toEqual([]);
    await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (r) => void calls.push(r) }));
    expect(calls).toEqual(["db_rollback_detected"]);
  });

  it("D-01: kv.get отклонён при старте → состояние включено kv_unreadable, запись запрещена", async () => {
    const kv: KvPort = { get: async () => { throw new Error("kv недоступен"); }, set: async () => undefined };
    expect(await runStartupIdentityCheck(deps(kv))).toEqual({ status: "quarantined", reason: "kv_unreadable" });
    expect(state.current()).toBe("kv_unreadable");
    expect(write().ok).toBe(false);
  });

  it("D-02: хук упал в первом старте → повторный запуск зовёт хук снова", async () => {
    let calls = 0;
    const hook = () => {
      if (++calls === 1) throw new Error("outbox недоступен");
    };
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: hook }))).rejects.toThrow("outbox недоступен");
    state = createSafeModeState(); // перезапуск плагина: состояние новое, прежнее включено только в памяти
    uow = createUnitOfWork(st.port, state.current);
    await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: hook }));
    expect(calls).toBe(2);
  });

  it("сбой хука не снимает запрет записи и виден вызывающему", async () => {
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => { throw new Error("outbox недоступен"); } }))).rejects.toThrow("outbox недоступен");
    expect(write().ok).toBe(false);
  });

  it("R-01: хук получает tx и выполняется ДО включения состояния: запись видна, после возврата запись запрещена (safe_mode)", async () => {
    let stateInHook: SafeModeReason | null | "не вызвано" = "не вызвано";
    const v = await runStartupIdentityCheck(deps(rollbackKv(), {
      onQuarantine: (_r, tx) => {
        stateInHook = state.current();
        tx.run("INSERT INTO probe VALUES ('quarantine-hook')");
      },
    }));
    expect(v).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
    expect(stateInHook).toBeNull();
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([{ x: "quarantine-hook" }]);
    expect(stored().restoredFrom).toBe(LITERAL);
    const r = write();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: "safe_mode", reason: "db_rollback_detected" });
  });

  it("R-01: для причины без отката хук пишет в своей единице работы до включения состояния", async () => {
    setKeyState(uow, "key_missing", { now: 1500, createdBy: "system" });
    await runStartupIdentityCheck(deps(memoryKv(), { onQuarantine: (_r, tx) => void tx.run("INSERT INTO probe VALUES ('k')") }));
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([{ x: "k" }]);
    expect(state.current()).toBe("key_missing");
    expect(write().ok).toBe(false);
  });

  it("R-01: хук бросил синхронно → состояние включено, ошибка видна, записи хука откатены", async () => {
    await expect(runStartupIdentityCheck(deps(rollbackKv(), {
      onQuarantine: (_r, tx) => {
        tx.run("INSERT INTO probe VALUES ('half')");
        throw new Error("outbox недоступен");
      },
    }))).rejects.toThrow("outbox недоступен");
    expect(state.current()).toBe("db_rollback_detected");
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([]);
    expect(write().ok).toBe(false);
  });

  it("R-03: хук отклонён асинхронно (async () => { throw }) → состояние включено, ошибка видна", async () => {
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (async () => { throw new Error("асинхронный сбой"); }) as () => void }))).rejects.toThrow("должен быть синхронным");
    expect(state.current()).toBe("db_rollback_detected");
    expect(write().ok).toBe(false);
  });

  it("C-02: асинхронный хук, записавший строку и бросивший → строки нет, restored_from записан, состояние включено", async () => {
    const hook = (async (_r: SafeModeReason, tx: Tx) => {
      tx.run("INSERT INTO probe VALUES ('async-half')");
      throw new Error("асинхронный сбой");
    }) as (r: SafeModeReason, tx: Tx) => void;
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: hook }))).rejects.toThrow("должен быть синхронным");
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([]);
    expect(stored().restoredFrom).toBe(LITERAL);
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("C-02: асинхронный хук, успешно записавший строку → тоже отвергнут, строки нет", async () => {
    const hook = (async (_r: SafeModeReason, tx: Tx) => void tx.run("INSERT INTO probe VALUES ('async-ok')")) as (r: SafeModeReason, tx: Tx) => void;
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: hook }))).rejects.toThrow("должен быть синхронным");
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([]);
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("C-01: хук бросил и повторная запись restored_from упала не-StorageError (SQLITE_BUSY) → запрет включён, видны обе ошибки", async () => {
    let busy = false;
    const flaky = {
      ...st.port,
      run: (sql: string, params?: readonly (string | number | null)[]) => {
        if (busy && sql.includes("INSERT INTO meta")) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
        return st.port.run(sql, params);
      },
    };
    uow = createUnitOfWork(flaky as typeof st.port, state.current);
    const err = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => { busy = true; throw new Error("outbox недоступен"); } })).then(
      () => null,
      (e: unknown) => e as Error & { restoredFromException?: Error },
    );
    expect(err?.message).toContain("outbox недоступен");
    expect(err?.restoredFromException?.message).toBe("database is locked");
    expect(state.current()).toBe("db_rollback_detected");
    expect(write().ok).toBe(false);
  });

  it("C-01: запись restored_from упала не-StorageError, хука нет → запрет включён, ошибка видна", async () => {
    const flaky = {
      ...st.port,
      run: (sql: string, params?: readonly (string | number | null)[]) => {
        if (sql.includes("INSERT INTO meta")) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
        return st.port.run(sql, params);
      },
    };
    uow = createUnitOfWork(flaky as typeof st.port, state.current);
    await expect(runStartupIdentityCheck(deps(rollbackKv()))).rejects.toThrow("database is locked");
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("C-03: безопасный режим уже включён (schema_too_new) + хук → вердикт без исключения, хук не вызван", async () => {
    state = createSafeModeState("schema_too_new");
    uow = createUnitOfWork(st.port, state.current);
    let calls = 0;
    const v = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => void calls++ }));
    expect(v).toMatchObject({ status: "quarantined", reason: "db_rollback_detected", restoredFromError: { code: "safe_mode", reason: "schema_too_new" } });
    expect(calls).toBe(0);
    expect(state.current()).toBe("schema_too_new");
  });

  it("C-04: хук нарушил UNIQUE → вызван один раз, в ошибке код хранилища, restored_from записан", async () => {
    st.port.run("CREATE TABLE uniq (x TEXT UNIQUE)");
    st.port.run("INSERT INTO uniq VALUES ('a')");
    let calls = 0;
    const err = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (_r, tx) => { calls++; tx.run("INSERT INTO uniq VALUES ('a')"); } })).then(
      () => null,
      (e: unknown) => e as Error & { cause?: { code?: string } },
    );
    expect(calls).toBe(1);
    expect(err?.cause?.code).toBe("constraint_violation");
    expect(stored().restoredFrom).toBe(LITERAL);
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("C-05: хук бросил синхронно → restored_from записан литералом", async () => {
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => { throw new Error("сбой"); } }))).rejects.toThrow("сбой");
    expect(stored().restoredFrom).toBe(LITERAL);
  });

  it("C-05: отказ restored_from и отказ хранения в хуке → ошибка видна, оба кода", async () => {
    st.port.run("CREATE TRIGGER no_restored BEFORE INSERT ON meta WHEN NEW.key='restored_from' BEGIN SELECT RAISE(ABORT,'запрет'); END");
    st.port.run("CREATE TABLE uniq (x TEXT UNIQUE)");
    st.port.run("INSERT INTO uniq VALUES ('a')");
    const err = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (_r, tx) => void tx.run("INSERT INTO uniq VALUES ('a')") })).then(
      () => null,
      (e: unknown) => e as Error & { restoredFromError?: { code: string }; cause?: { code?: string } },
    );
    expect(err?.restoredFromError?.code).toBe("constraint_violation");
    expect(err?.cause?.code).toBe("constraint_violation");
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("R-03: тот же kv_gen, другой meta_gen → restored_from обновлён", async () => {
    await runStartupIdentityCheck(deps(rollbackKv()));
    st.port.run("UPDATE meta SET value='6' WHERE key='persist_gen'");
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    await runStartupIdentityCheck(deps(rollbackKv(), { now: 9000 }));
    expect(stored().restoredFrom).toBe('{"reason":"db_rollback_detected","detected_at":9000,"kv_gen":7,"meta_gen":6}');
  });

  it("R-06: сбой хука не теряет отказ записи restored_from (restoredFromError в ошибке)", async () => {
    st.port.run("CREATE TRIGGER no_restored BEFORE INSERT ON meta WHEN NEW.key='restored_from' BEGIN SELECT RAISE(ABORT,'запрет'); END");
    const err = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => { throw new Error("outbox недоступен"); } })).then(
      () => null,
      (e: unknown) => e as Error & { restoredFromError?: { code: string } },
    );
    expect(err?.message).toContain("outbox недоступен");
    expect(err?.restoredFromError).toMatchObject({ code: "constraint_violation" });
    expect(state.current()).toBe("db_rollback_detected");
  });

  it("R-06: отказ restored_from не мешает хуку выполниться и записать своё", async () => {
    st.port.run("CREATE TRIGGER no_restored BEFORE INSERT ON meta WHEN NEW.key='restored_from' BEGIN SELECT RAISE(ABORT,'запрет'); END");
    const v = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (_r, tx) => void tx.run("INSERT INTO probe VALUES ('h')") }));
    expect(v).toMatchObject({ status: "quarantined", restoredFromError: { code: "constraint_violation" } });
    expect(uow.read((rd) => rd.all("SELECT x FROM probe"))).toEqual([{ x: "h" }]);
  });

  it("D-01: зависший async-хук (Promise не завершается) → проверка завершается, запрет записи включён", async () => {
    const hang = (() => new Promise<void>(() => undefined)) as () => void;
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: hang }))).rejects.toThrow("должен быть синхронным");
    expect(state.current()).toBe("db_rollback_detected");
    expect(write().ok).toBe(false);
  });

  it("D-01: медленный async-хук (200 мс) не ждётся: запрет записи включён сразу по возврату", async () => {
    const slow = (() => new Promise<void>((res) => setTimeout(res, 200))) as () => void;
    const t0 = Date.now();
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: slow }))).rejects.toThrow("должен быть синхронным");
    expect(Date.now() - t0).toBeLessThan(150);
    expect(write().ok).toBe(false);
  });

  it("D-03: повтор проверки в том же процессе (состояние уже включено) → quarantined без исключения, хук не вызван", async () => {
    await expect(runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => { throw new Error("сбой"); } }))).rejects.toThrow("сбой");
    let calls = 0;
    const v = await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: () => void calls++ }));
    expect(v).toEqual({ status: "quarantined", reason: "db_rollback_detected" });
    expect(calls).toBe(0);
  });

  it("D-04/M11: запись restored_from и хук — в ОДНОЙ единице работы (одна транзакция)", async () => {
    let transactions = 0;
    const counting = { ...st.port, transaction: <T,>(fn: () => T) => { transactions++; return st.port.transaction(fn); } };
    uow = createUnitOfWork(counting as typeof st.port, state.current);
    await runStartupIdentityCheck(deps(rollbackKv(), { onQuarantine: (_r, tx) => void tx.run("INSERT INTO probe VALUES ('one')") }));
    expect(transactions).toBe(1);
    expect(stored().restoredFrom).toBe(LITERAL);
  });
});
