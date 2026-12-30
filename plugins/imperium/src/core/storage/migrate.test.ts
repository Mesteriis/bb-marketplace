// P3A-04, проверки (4), (5), (5а): раннер миграций, безопасный режим, замок migrations.lock.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";
import {
  buildMigrationLock, flattenMigrations, parseMigrationLock, runMigrations, schemaVersionStatement, verifyMigrationLock,
  type MigrationDef, type MigrationHost,
} from "./migrate.ts";
import { evaluateSchemaState } from "./safe-mode.ts";
// Только начальная группа 0001: тесты раннера и схемы v1 не зависят от миграций пакетов, зарегистрированных позже.
const MIGRATION_DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION];
const MIGRATIONS: readonly string[] = flattenMigrations(MIGRATION_DEFS);

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

/** Момент проверки: копия для `grantBreaking` проверена в тот же момент (возраст 0). */
const NOW = 1_800_000_000_000;
const run = (defs: readonly MigrationDef[]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => NOW });
const def0002: MigrationDef = { logical: "0002", version: 2, group: "additive", statements: ["CREATE TABLE extra (x TEXT)", schemaVersionStatement(2)] };
const tableCount = () =>
  (st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'") as { n: number }).n;
// Разрешение по копии — четвёрка ключей (P3A-04f); отметка проверки свежая относительно NOW.
const grantBreaking = (version: string) => {
  for (const [key, value] of [["backup_verified_for_version", version], ["backup_last_sha256", "a".repeat(64)], ["backup_last_file", "backup.db"], ["backup_last_verified_at", String(NOW)]] as const) {
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [key, value]);
  }
};
const applied = () => (st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM _bb_migrations") as { n: number }).n;

describe("раннер миграций", () => {
  it("(4) чистая база: применяет 0001, версия схемы 1", () => {
    const r = run(MIGRATION_DEFS);
    expect(r).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    expect(applied()).toBe(MIGRATIONS.length);
  });

  it("(4) повтор раннера идемпотентен: ни операторов, ни строк, ни таблиц не прибавляется", () => {
    run(MIGRATION_DEFS);
    const before = { tables: tableCount(), applied: applied() };
    const meta = st.port.all("SELECT key, value, updated_at FROM meta ORDER BY key");
    expect(run(MIGRATION_DEFS)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    expect({ tables: tableCount(), applied: applied() }).toEqual(before);
    expect(st.port.all("SELECT key, value, updated_at FROM meta ORDER BY key")).toEqual(meta);
  });

  it("(4) добавленная 0002 применяется, версия становится 2, повтор без изменений", () => {
    run(MIGRATION_DEFS);
    const defs = [...MIGRATION_DEFS, def0002];
    expect(run(defs)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "2" });
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='extra'")).toEqual({ n: 1 });
    const n = applied();
    expect(run(defs).ok).toBe(true);
    expect(applied()).toBe(n);
  });

  it("(4) изменённый текст применённого оператора — ошибка migration_modified", () => {
    run(MIGRATION_DEFS);
    const first = MIGRATION_DEFS[0] as MigrationDef;
    const edited: MigrationDef = {
      ...first,
      statements: first.statements.map((s, i) => (i === 3 ? `${s} -- правка` : s)),
    };
    const r = run([edited]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("migration_modified");
      expect(r.error.message).toContain("изменён");
    }
  });

  it("(4) оператор, вставленный в середину применённого списка, — migration_modified", () => {
    run([...MIGRATION_DEFS, def0002]);
    const mid: MigrationDef = { logical: "0001b", version: 1, group: "additive", statements: ["CREATE TABLE mid (x TEXT)"] };
    const r = run([MIGRATION_DEFS[0] as MigrationDef, mid, def0002]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("migration_modified");
  });

  it("сбой оператора — migration_failed, база не изменена этой группой", () => {
    run(MIGRATION_DEFS);
    const bad: MigrationDef = { logical: "0002", version: 2, group: "additive", statements: ["CREATE TABLE ok_t (x TEXT)", "CREATE TABLE ok_t (x TEXT)", schemaVersionStatement(2)] };
    const r = run([...MIGRATION_DEFS, bad]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("migration_failed");
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='ok_t'")).toEqual({ n: 0 });
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "1" });
  });
});

describe("R-03: версия схемы атомарна с операторами миграции", () => {
  const def0100: MigrationDef = {
    logical: "0100", version: 2, group: "additive",
    statements: ["CREATE TABLE fed_a (x TEXT)", "CREATE TABLE fed_b (x TEXT)", schemaVersionStatement(2)],
  };
  const v2 = [...MIGRATION_DEFS, def0100];
  /** Сбой посреди миграции на хосте без транзакционного DDL: применены все операторы, кроме последнего (записи версии). */
  const crashBeforeVersion = () => st.host.apply(flattenMigrations(v2).slice(0, -1));

  it("последний оператор каждой миграции — запись версии, раннер версию сам не пишет", () => {
    expect(MIGRATION_DEFS[0]?.statements.at(-1)).toBe(schemaVersionStatement(1));
    const writes: string[] = [];
    const spy = { ...st.port, run: (sql: string, params?: readonly (string | number | null)[]) => (writes.push(sql), st.port.run(sql, params)) };
    expect(runMigrations({ holdBreaking: false, port: spy, host: st.host, defs: v2, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(writes).toEqual([]);
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "2" });
  });

  it("запись версии получает время из SQLite, а не из параметров раннера", () => {
    run(MIGRATION_DEFS);
    const row = st.port.get<{ created_at: number }>("SELECT created_at FROM meta WHERE key='schema_version'");
    expect(row?.created_at).toBeGreaterThan(1_700_000_000_000);
  });

  it("сбой до записи версии: прежняя версия программы получает безопасный режим schema_too_new, а не migration_modified", () => {
    run(MIGRATION_DEFS);
    crashBeforeVersion();
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "1" });
    expect(run(MIGRATION_DEFS)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "schema_too_new" } });
  });

  it("сбой до записи версии: новая версия программы достраивает версию и стартует", () => {
    run(MIGRATION_DEFS);
    crashBeforeVersion();
    expect(run(v2)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "2" });
    expect(run(v2)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
  });

  it("изменённый применённый оператор при совпадении числа операторов — по-прежнему migration_modified", () => {
    run(v2);
    const edited: MigrationDef = { ...def0100, statements: ["CREATE TABLE fed_a (x TEXT, y TEXT)", def0100.statements[1] as string, def0100.statements[2] as string] };
    const r = run([...MIGRATION_DEFS, edited]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("migration_modified");
  });
});

describe("безопасный режим", () => {
  it("(5) schema_version в meta больше известной: safe_mode, ничего не применяется", () => {
    run(MIGRATION_DEFS);
    st.port.run("UPDATE meta SET value='99' WHERE key='schema_version'");
    const before = { tables: tableCount(), applied: applied() };
    const r = run([...MIGRATION_DEFS, def0002]);
    expect(r).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 99, reason: "schema_too_new" } });
    expect({ tables: tableCount(), applied: applied() }).toEqual(before);
  });

  it("(5) оценка состояния: версия выше известной → безопасный режим; равная и меньшая — нет; пустая база — версия 0", () => {
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 0, safeMode: false });
    run(MIGRATION_DEFS);
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 1, safeMode: false });
    expect(evaluateSchemaState(st.port, 2)).toEqual({ version: 1, safeMode: false });
    expect(evaluateSchemaState(st.port, 0)).toEqual({ version: 1, safeMode: true, reason: "schema_too_new" });
  });

  it("нечитаемая версия схемы — безопасный режим schema_unreadable", () => {
    run(MIGRATION_DEFS);
    st.port.run("UPDATE meta SET value='abc' WHERE key='schema_version'");
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 0, safeMode: true, reason: "schema_unreadable" });
  });

  it("breaking-группа без подтверждённой копии → safe_mode backup_required; с копией — применяется", () => {
    run(MIGRATION_DEFS);
    const breaking: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
    const defs = [...MIGRATION_DEFS, breaking];
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "backup_required" } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='after_backup'")).toEqual({ n: 0 });
    grantBreaking("2");
    expect(run(defs)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='after_backup'")).toEqual({ n: 1 });
  });
});

describe("P3A-04c: пустая база и meta без столбца value", () => {
  const breaking2: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
  const appliedVersions = () =>
    st.port.all<{ value: string }>("SELECT value FROM meta WHERE key='schema_version'").map((r) => Number(r.value));

  it("(1) пустая база и breaking version=2: без исключения и без копии, применены версии 1 и 2", () => {
    const r = run([...MIGRATION_DEFS, breaking2]);
    expect(r).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(appliedVersions()).toEqual([2]);
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='after_backup'")).toEqual({ n: 1 });
    expect(applied()).toBe(MIGRATIONS.length + 2);
  });

  it("(1) негатив: база на версии 1 (meta есть) и breaking без копии по-прежнему backup_required", () => {
    run(MIGRATION_DEFS);
    expect(run([...MIGRATION_DEFS, breaking2])).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "backup_required" } });
  });

  it("(1) граница: пустая база, breaking стоит после additive: тоже без копии, обе версии применены", () => {
    const additive: MigrationDef = { logical: "0002", version: 2, group: "additive", statements: ["CREATE TABLE extra (x TEXT)", schemaVersionStatement(2)] };
    const b3: MigrationDef = { logical: "0003", version: 3, group: "breaking", statements: ["CREATE TABLE b3 (x TEXT)", schemaVersionStatement(3)] };
    expect(run([...MIGRATION_DEFS, additive, b3])).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
  });

  const countingRun = (defs: readonly MigrationDef[], host: MigrationHost = st.host) => {
    let calls = 0;
    const r = runMigrations({ holdBreaking: false, port: st.port, host: { apply: (x) => { calls += 1; host.apply(x); }, appliedCount: () => host.appliedCount() }, defs, now: () => NOW });
    return { r, calls: () => calls };
  };
  const damagedMeta = { ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } };

  it("S-01: база с данными и применёнными операторами, meta удалена: schema_unreadable, хост не вызван, данные целы", () => {
    run(MIGRATION_DEFS);
    const before = applied();
    st.port.run("DROP TABLE meta");
    const { r, calls } = countingRun([...MIGRATION_DEFS, breaking2]);
    expect(r).toEqual(damagedMeta);
    expect(calls()).toBe(0);
    expect(applied()).toBe(before);
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('after_backup','acceptance')")).toEqual({ n: 1 });
  });

  it("S-01: meta переименована — то же: schema_unreadable, хост не вызван", () => {
    run(MIGRATION_DEFS);
    st.port.run("ALTER TABLE meta RENAME TO meta_old");
    const { r, calls } = countingRun([...MIGRATION_DEFS, breaking2]);
    expect(r).toEqual(damagedMeta);
    expect(calls()).toBe(0);
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='after_backup'")).toEqual({ n: 0 });
  });

  it("S-01: meta удалена, новых миграций нет — не ready с версией 0, а schema_unreadable", () => {
    run(MIGRATION_DEFS);
    st.port.run("DROP TABLE meta");
    expect(countingRun(MIGRATION_DEFS).r).toEqual(damagedMeta);
  });

  it("S-01: хост сообщает 3 применённых оператора при полностью пустой базе — schema_unreadable, хост не вызван", () => {
    const { r, calls } = countingRun([...MIGRATION_DEFS, breaking2], { apply: () => undefined, appliedCount: () => 3 });
    expect(r).toEqual(damagedMeta);
    expect(calls()).toBe(0);
  });

  it("S-01: настоящая пустая база (нет meta, 0 применённых) по-прежнему ready", () => {
    const { r, calls } = countingRun([...MIGRATION_DEFS, breaking2]);
    expect(r).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(calls()).toBe(1);
  });

  it("(2) meta без столбца value: schema_unreadable, не сырое исключение", () => {
    st.port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, val TEXT)");
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 0, safeMode: true, reason: "schema_unreadable" });
    expect(run(MIGRATION_DEFS)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } });
    expect(eventTableCount()).toBe(0);
  });

  it("(2) meta без столбца key: тоже schema_unreadable", () => {
    st.port.run("CREATE TABLE meta (name TEXT, value TEXT)");
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 0, safeMode: true, reason: "schema_unreadable" });
  });

  it("(2) граница: пустая meta с key и value — база пуста, не безопасный режим", () => {
    st.port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    expect(evaluateSchemaState(st.port, 1)).toEqual({ version: 0, safeMode: false });
  });

  function eventTableCount(): number {
    return (st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='event'") as { n: number }).n;
  }
});

describe("P3A-04d: полный сброс не считается пустой базой", () => {
  const breaking2: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
  const damaged = { ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } };
  const hostCalls = (host: MigrationHost = st.host) => {
    let calls = 0;
    const r = runMigrations({ holdBreaking: false, port: st.port, host: { apply: (x) => { calls += 1; host.apply(x); }, appliedCount: () => host.appliedCount() }, defs: [...MIGRATION_DEFS, breaking2], now: () => NOW });
    return { r, calls: () => calls };
  };
  const userTables = () =>
    st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'") as { n: number };

  it("(1) _bb_migrations и meta удалены, пользовательские таблицы есть: schema_unreadable, breaking не исполнена, строки целы", () => {
    run(MIGRATION_DEFS);
    st.port.run("INSERT INTO cluster (cluster_id, epoch, controller_node_id, state, rev, created_at, updated_at, created_by) VALUES ('c1', 7, 'n1', 'active', 1, 1, 1, 'test')");
    st.port.run("DROP TABLE meta");
    st.port.run("DROP TABLE _bb_migrations");
    const tablesBefore = userTables().n;
    const { r, calls } = hostCalls();
    expect(r).toEqual(damaged);
    expect(calls()).toBe(0);
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='after_backup'")).toEqual({ n: 0 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='meta'")).toEqual({ n: 0 });
    expect(userTables().n).toBe(tablesBefore);
    expect(st.port.get("SELECT cluster_id, epoch FROM cluster")).toEqual({ cluster_id: "c1", epoch: 7 });
  });

  it("(1) чужая база: одна таблица без meta и без _bb_migrations — schema_unreadable, хост не вызван", () => {
    st.port.run("CREATE TABLE foreign_data (x TEXT)");
    st.port.run("INSERT INTO foreign_data VALUES ('keep')");
    const { r, calls } = hostCalls();
    expect(r).toEqual(damaged);
    expect(calls()).toBe(0);
    expect(st.port.all("SELECT x FROM foreign_data")).toEqual([{ x: "keep" }]);
  });

  it("(2) пустая база: нет таблиц вообще — ready, breaking без копии", () => {
    const { r, calls } = hostCalls();
    expect(r).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(calls()).toBe(1);
  });

  it("(2) граница: пустая база, служебная таблица хоста есть, но без строк — ready", () => {
    st.port.run("CREATE TABLE _bb_migrations (id INTEGER PRIMARY KEY, statement TEXT NOT NULL)");
    const { r } = hostCalls();
    expect(r).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
  });

  it("мутант applied > 1: ровно один применённый оператор без meta — schema_unreadable, schemaVersion 0", () => {
    const { r, calls } = hostCalls({ apply: () => undefined, appliedCount: () => 1 });
    expect(r).toEqual(damaged);
    if (r.ok) expect(r.value.schemaVersion).toBe(0);
    expect(calls()).toBe(0);
  });

  it("версия в ответе о повреждении — 0 даже когда прежде стояла версия 1 (meta переименована)", () => {
    run(MIGRATION_DEFS);
    st.port.run("ALTER TABLE meta RENAME TO meta_old");
    const r = hostCalls().r;
    expect(r.ok && r.value.schemaVersion).toBe(0);
    expect(r.ok && r.value.status).toBe("safe_mode");
  });
});

describe("migrations.lock", () => {
  const d = (logical: string, stmt = `CREATE TABLE t${logical} (x TEXT)`, version = 1): MigrationDef => ({
    logical, version, group: "additive", statements: [stmt, schemaVersionStatement(version)],
  });
  const lockOf = (defs: readonly MigrationDef[]) => parseMigrationLock(buildMigrationLock(defs));

  it("(5а) новые операторы в конец, по возрастанию номера — проходят", () => {
    const lock = lockOf([d("0001")]);
    expect(verifyMigrationLock([d("0001"), d("0100", undefined, 2), d("0200", undefined, 3)], lock)).toEqual({ ok: true, value: 1 });
    expect(verifyMigrationLock([d("0001"), d("0200", undefined, 2), d("0300", undefined, 3)], lockOf([d("0001"), d("0200", undefined, 2)]))).toEqual({ ok: true, value: 2 });
  });

  it("(5а) новый номер меньше замороженного, но после него в списке и по возрастанию среди новых — допустим", () => {
    expect(verifyMigrationLock([d("0001"), d("0200", undefined, 2), d("0100", undefined, 3)], lockOf([d("0001"), d("0200", undefined, 2)])).ok).toBe(true);
  });

  const reason = (defs: readonly MigrationDef[], lock: ReturnType<typeof lockOf>) => {
    const r = verifyMigrationLock(defs, lock);
    expect(r.ok).toBe(false);
    return r.ok ? null : { code: r.error.code, reason: r.error.reason };
  };

  it("(5а) вставка в середину замороженного списка → падает", () => {
    expect(reason([d("0001"), d("0050"), d("0100")], lockOf([d("0001"), d("0100")]))).toEqual({
      code: "migration_lock_violation", reason: "reordered",
    });
  });

  it("(5а) переупорядочение → падает", () => {
    expect(reason([d("0100"), d("0001")], lockOf([d("0001"), d("0100")]))).toEqual({
      code: "migration_lock_violation", reason: "reordered",
    });
  });

  it("(5а) повторное использование номера → падает", () => {
    expect(reason([d("0001"), d("0100"), d("0001", "CREATE TABLE other (x TEXT)")], lockOf([d("0001"), d("0100")]))).toEqual({
      code: "migration_lock_violation", reason: "number_reused",
    });
    expect(reason([d("0001"), d("0200"), d("0200", "CREATE TABLE other (x TEXT)")], lockOf([d("0001")]))).toEqual({
      code: "migration_lock_violation", reason: "number_reused",
    });
  });

  it("(5а) новые не по возрастанию → падает", () => {
    expect(reason([d("0001"), d("0300"), d("0200")], lockOf([d("0001")]))).toEqual({
      code: "migration_lock_violation", reason: "new_not_ascending",
    });
  });

  it("(5а) правка текста выпущенного оператора и удаление выпущенной миграции → падают", () => {
    const lock = lockOf([d("0001"), d("0100")]);
    expect(reason([d("0001"), d("0100", "CREATE TABLE t0100 (x TEXT, y TEXT)")], lock)).toEqual({
      code: "migration_lock_violation", reason: "modified",
    });
    expect(reason([d("0001")], lock)).toEqual({ code: "migration_lock_violation", reason: "removed" });
  });

  it("R-12: version не убывает по списку", () => {
    const low = d("0150", undefined, 1);
    const high = d("0100", undefined, 2);
    expect(reason([d("0001"), high, low], lockOf([d("0001")]))).toEqual({ code: "migration_lock_violation", reason: "version_decreasing" });
  });

  it("R-12: номер вне диапазонов владельцев (README §2.4) — ошибка именно out_of_range (версия +1 корректна, правило версии не срабатывает первым)", () => {
    const outside = ["0600", "0000", "0002", "0009", "0260", "0299", "0380", "0399", "0450", "0499", "0550"];
    for (const n of outside) {
      expect(reason([d("0001"), d(n, undefined, 2)], lockOf([d("0001")])), n).toEqual({ code: "migration_lock_violation", reason: "out_of_range" });
    }
    const edges = ["0010", "0099", "0100", "0199", "0200", "0259", "0300", "0379", "0400", "0449", "0500", "0549"];
    for (const n of edges) expect(verifyMigrationLock([d("0001"), d(n, undefined, 2)], lockOf([d("0001")])).ok, n).toBe(true);
  });

  it("N-04: последний оператор КАЖДОЙ миграции — запись её версии; иначе version_statement_missing", () => {
    const lock = lockOf([d("0001")]);
    const noVersion: MigrationDef = { logical: "0100", version: 2, group: "additive", statements: ["CREATE TABLE a (x TEXT)"] };
    expect(reason([d("0001"), noVersion], lock)).toEqual({ code: "migration_lock_violation", reason: "version_statement_missing" });
    const wrongVersion: MigrationDef = { ...noVersion, statements: ["CREATE TABLE a (x TEXT)", schemaVersionStatement(1)] };
    expect(reason([d("0001"), wrongVersion], lock)).toEqual({ code: "migration_lock_violation", reason: "version_statement_missing" });
    const notLast: MigrationDef = { ...noVersion, statements: [schemaVersionStatement(2), "CREATE TABLE a (x TEXT)"] };
    expect(reason([d("0001"), notLast], lock)).toEqual({ code: "migration_lock_violation", reason: "version_statement_missing" });
    expect(verifyMigrationLock([d("0001"), d("0100", undefined, 2)], lock).ok).toBe(true);
  });

  it("N-04: правило действует и для уже замороженных миграций (замок их не прощает)", () => {
    const frozen: MigrationDef = { logical: "0001", version: 1, group: "additive", statements: ["CREATE TABLE t0001 (x TEXT)"] };
    expect(reason([frozen], lockOf([frozen]))).toEqual({ code: "migration_lock_violation", reason: "version_statement_missing" });
  });

  it("P-04: оператор — ровно одна SQL-инструкция, иначе multi_statement", () => {
    const lock = lockOf([d("0001")]);
    const multi = (stmt: string) => ({ ...d("0100", undefined, 2), statements: [stmt, schemaVersionStatement(2)] });
    expect(reason([d("0001"), multi("CREATE TABLE a (x TEXT); CREATE TABLE b (y TEXT)")], lock)).toEqual({ code: "migration_lock_violation", reason: "multi_statement" });
    expect(reason([d("0001"), multi("CREATE TABLE a (x TEXT);\nDROP TABLE a")], lock)).toEqual({ code: "migration_lock_violation", reason: "multi_statement" });
    for (const ok of [
      "CREATE TABLE a (x TEXT)",
      "CREATE TABLE a (x TEXT);",
      "CREATE TABLE a (x TEXT DEFAULT 'a;b')",
      'CREATE TABLE a ("x;y" TEXT)',
      "CREATE TABLE a (x TEXT) -- тут; точка с запятой",
      "CREATE TABLE a (x TEXT /* ; */)",
      "CREATE TRIGGER t BEFORE DELETE ON a BEGIN SELECT RAISE(ABORT, 'x'); END",
    ]) {
      expect(verifyMigrationLock([d("0001"), multi(ok)], lock).ok, ok).toBe(true);
    }
    expect(reason([d("0001"), multi("CREATE TRIGGER t BEFORE DELETE ON a BEGIN SELECT 1; END; CREATE TABLE z (x)")], lock)).toEqual({ code: "migration_lock_violation", reason: "multi_statement" });
  });

  it("R-4: CASE…END в теле триггера не закрывает тело; незакрытое тело — multi_statement", () => {
    const lock = lockOf([d("0001")]);
    const multi = (stmt: string) => ({ ...d("0100", undefined, 2), statements: [stmt, schemaVersionStatement(2)] });
    expect(
      verifyMigrationLock([d("0001"), multi("CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x = CASE WHEN 1 THEN 2 END; END")], lock).ok,
    ).toBe(true);
    expect(reason([d("0001"), multi("CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1;")], lock)).toEqual({
      code: "migration_lock_violation", reason: "multi_statement",
    });
  });

  it("D-1: runMigrations отвергает оператор из нескольких инструкций до вызова хоста (хост, принимающий всё, не вызывается)", () => {
    const calls: string[] = [];
    const permissive = {
      appliedCount: () => { calls.push("appliedCount"); return 0; },
      apply: () => { calls.push("apply"); },
    };
    const bad: MigrationDef = { logical: "0001", version: 1, group: "additive", statements: ["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)", schemaVersionStatement(1)] };
    const r = runMigrations({ holdBreaking: false, port: st.port, host: permissive, defs: [bad], now: () => 0 });
    expect(r).toEqual({
      ok: false,
      error: {
        code: "migration_lock_violation",
        message: "Оператор миграции 0001 содержит несколько SQL-инструкций: один элемент — одна инструкция.",
        reason: "multi_statement",
      },
    });
    expect(calls).toEqual([]);
    expect(tableCount()).toBe(0);
    expect(evaluateSchemaState(st.port, 1).version).toBe(0);
  });

  it("O-1: поле new.end в теле триггера не закрывает тело (ложного multi_statement нет)", () => {
    const lock = lockOf([d("0001")]);
    const multi = (stmt: string) => ({ ...d("0100", undefined, 2), statements: [stmt, schemaVersionStatement(2)] });
    expect(
      verifyMigrationLock([d("0001"), multi("CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET x = new.end; UPDATE b SET y = old.end; END")], lock).ok,
    ).toBe(true);
    expect(reason([d("0001"), multi("CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET x = new.end; END; CREATE TABLE z (x)")], lock)).toEqual({
      code: "migration_lock_violation", reason: "multi_statement",
    });
  });

  it("логический номер — ровно четыре цифры", () => {
    expect(reason([d("0001"), d("12")], lockOf([d("0001")]))).toEqual({ code: "migration_lock_violation", reason: "bad_number" });
  });

  it("разбор замка: пустые строки и комментарии пропускаются, мусор отвергается", () => {
    expect(parseMigrationLock("# комментарий\n\n0001 version=1 statements=2 fingerprint=abc\n")).toEqual([
      { logical: "0001", version: 1, statements: 2, fingerprint: "abc" },
    ]);
    expect(() => parseMigrationLock("не запись")).toThrow();
  });
});

describe("P3A-04e: порядковая версия миграции в замке", () => {
  const mk = (logical: string, version: number, group: "additive" | "breaking" = "additive"): MigrationDef => ({
    logical, version, group, statements: [`CREATE TABLE t${logical} (x TEXT)`, schemaVersionStatement(version)],
  });
  const lockOf = (defs: readonly MigrationDef[]) => parseMigrationLock(buildMigrationLock(defs));
  const verdict = (defs: readonly MigrationDef[], lock: ReturnType<typeof lockOf>) => {
    const r = verifyMigrationLock(defs, lock);
    return r.ok ? "ok" : `${r.error.code}/${r.error.reason}`;
  };
  const lock1 = lockOf([mk("0001", 1)]);

  it("(1) после 0001 version=1: 0101 version=3 — пропуск, 0101 version=1 — повтор, 0101 version=2 — принят", () => {
    expect(verdict([mk("0001", 1), mk("0101", 3)], lock1)).toBe("migration_lock_violation/version_not_sequential");
    expect(verdict([mk("0001", 1), mk("0101", 1)], lock1)).toBe("migration_lock_violation/version_not_sequential");
    expect(verdict([mk("0001", 1), mk("0101", 2)], lock1)).toBe("ok");
  });

  it("(1) первая миграция обязана иметь version=1; убывание отвергается, цепочка 1,2,3 принимается", () => {
    expect(verdict([mk("0001", 2)], [])).toBe("migration_lock_violation/version_not_sequential");
    expect(verdict([mk("0001", 1), mk("0101", 2), mk("0102", 3)], lock1)).toBe("ok");
    expect(verdict([mk("0001", 1), mk("0101", 2), mk("0102", 1)], lock1)).toBe("migration_lock_violation/version_decreasing");
  });

  it("(1) version замороженной записи правке не подлежит: расхождение с замком = modified", () => {
    expect(verdict([mk("0001", 1), mk("0101", 3)], lockOf([mk("0001", 1), mk("0101", 2)]))).toBe("migration_lock_violation/modified");
  });

  it("(4) формат замка дословно: version= перед statements=; запись 0001 из репозитория — version=1", () => {
    expect(buildMigrationLock([mk("0001", 1)]).split("\n")[1]).toBe(`0001 version=1 statements=2 fingerprint=${lock1[0]?.fingerprint}`);
    expect(parseMigrationLock("0001 version=1 statements=85 fingerprint=5a4eee91101c155d\n")).toEqual([
      { logical: "0001", version: 1, statements: 85, fingerprint: "5a4eee91101c155d" },
    ]);
    expect(() => parseMigrationLock("0001 statements=85 fingerprint=5a4eee91101c155d\n")).toThrow();
  });

  it("(2) оператор версии 3 при schema_version=5 не понижает значение; повышает с 2 до 3; создаёт при отсутствии", () => {
    run(MIGRATION_DEFS);
    st.port.run("UPDATE meta SET value='5' WHERE key='schema_version'");
    st.port.run(schemaVersionStatement(3));
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "5" });
    st.port.run("UPDATE meta SET value='2' WHERE key='schema_version'");
    st.port.run(schemaVersionStatement(3));
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "3" });
    st.port.run("DELETE FROM meta WHERE key='schema_version'");
    st.port.run(schemaVersionStatement(3));
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "3" });
  });

  it("S-1: сравнение числовое, не строковое: 9→10 растёт, 10→9 не понижается, 99→100 растёт", () => {
    run(MIGRATION_DEFS);
    const version = () => st.port.get("SELECT value FROM meta WHERE key='schema_version'");
    const setTo = (v: string) => st.port.run("UPDATE meta SET value=? WHERE key='schema_version'", [v]);
    setTo("9");
    st.port.run(schemaVersionStatement(10));
    expect(version()).toEqual({ value: "10" });
    st.port.run(schemaVersionStatement(9));
    expect(version()).toEqual({ value: "10" });
    setTo("99");
    st.port.run(schemaVersionStatement(100));
    expect(version()).toEqual({ value: "100" });
    st.port.run(schemaVersionStatement(99));
    expect(version()).toEqual({ value: "100" });
  });

  it("M-1: когда версия не растёт, строка meta не перезаписывается (updated_at прежний); при росте обновляется", () => {
    run(MIGRATION_DEFS);
    st.port.run("UPDATE meta SET value='5', updated_at=1234 WHERE key='schema_version'");
    st.port.run(schemaVersionStatement(3));
    expect(st.port.get("SELECT value, updated_at FROM meta WHERE key='schema_version'")).toEqual({ value: "5", updated_at: 1234 });
    st.port.run(schemaVersionStatement(5));
    expect(st.port.get("SELECT value, updated_at FROM meta WHERE key='schema_version'")).toEqual({ value: "5", updated_at: 1234 });
    st.port.run(schemaVersionStatement(6));
    const row = st.port.get<{ value: string; updated_at: number }>("SELECT value, updated_at FROM meta WHERE key='schema_version'");
    expect(row?.value).toBe("6");
    expect(row?.updated_at).toBeGreaterThan(1234);
  });

  it("(2) текст оператора версии 1 (последний в 0001) не изменился", () => {
    expect(schemaVersionStatement(1)).toBe(
      "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES " +
      "('schema_version', '1', CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000, 'system') " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    );
  });

  it("(3) breaking версии 3 не обходит копию, пока schema_version=2; после применения при schema_version=4 снова не блокируется", () => {
    const d2 = mk("0101", 2);
    const d3 = mk("0102", 3, "breaking");
    const d4 = mk("0103", 4);
    const tableExists = (n: string) => (st.port.get<{ c: number }>("SELECT COUNT(*) AS c FROM sqlite_master WHERE name=?", [n]) as { c: number }).c;
    expect(run([...MIGRATION_DEFS, d2])).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    const all = [...MIGRATION_DEFS, d2, d3, d4];
    expect(run(all)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "backup_required" } });
    expect([tableExists("t0102"), tableExists("t0103")]).toEqual([0, 0]);
    grantBreaking("3");
    expect(run(all)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
    st.port.run("DELETE FROM meta WHERE key='backup_verified_for_version'");
    expect(run(all)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
  });
});
