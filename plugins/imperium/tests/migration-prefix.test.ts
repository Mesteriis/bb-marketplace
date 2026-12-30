// P3A-04j, T666-01. Настоящий раннер SDK пропускает отдельные id, включая записи за разрывом.
import { readFileSync } from "node:fs";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { afterEach, expect, it, vi } from "vitest";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { startStorage } from "../src/adapters/bb/storage-start.ts";
import { verifiedMigrationCount, migrationPrefixLength, MigrationJournalGap, blockedBreakingGroup, runMigrations, schemaVersionStatement as v, type MigrationDef } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createTestBackupFiles, makeTempDir, removeTempDirs } from "./support/backup-files.ts";
import { INITIAL_MIGRATION } from "../src/core/storage/migrations/0001-initial.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

afterEach(disposeStorageHosts);
afterEach(removeTempDirs);

function open() {
  return createHostSql(createStorageHost().storage);
}

const meta = "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT,created_at,updated_at,created_by)";
const defs: MigrationDef[] = [
  { logical: "0001", version: 1, group: "additive", statements: [meta, v(1)] },
  { logical: "0010", version: 2, group: "breaking", statements: ["CREATE TABLE danger(x)", v(2)] },
  { logical: "0011", version: 3, group: "additive", statements: [v(3)] },
];

function snapshot(schema: number, journal: string, quarantinedRun = false) {
  const sql = open();
  const { port, host } = sql;
  if (journal === "нет") port.run(meta);
  else host.apply(defs.flatMap(d => d.statements).slice(0, journal === "0134" ? 5 : journal.length));
  if (journal === "0134") {
    port.run("DELETE FROM _bb_migrations WHERE id=2");
    port.run("DROP TABLE danger");
  }
  port.run("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)", [String(schema)]);
  port.run("INSERT INTO meta(key,value) VALUES('backup_verified_for_version','2'),('backup_last_sha256','a'),('backup_last_file','b'),('backup_last_verified_at','0')");
  const backup = () => port.all("SELECT key,value FROM meta WHERE key LIKE 'backup_%' ORDER BY key");
  const danger = () => port.get("SELECT name FROM sqlite_master WHERE name='danger'");
  const permits = backup();
  const before = danger();
  const apply = vi.spyOn(host, "apply");
  const writes = vi.spyOn(port, "run");
  const now = vi.fn(() => quarantinedRun ? NaN : 0);
  function unchanged() {
    expect(apply).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(danger()).toBeUndefined();
    expect(backup()).toEqual(permits);
    expect(now).not.toHaveBeenCalled();
  }
  function held() {
    expect(now).not.toHaveBeenCalled();
    expect(danger()).toEqual(before);
    expect(backup()).toEqual(permits);
  }
  return { port, host, now, unchanged, held, release: sql.release };
}

const gap = "migration_journal_gap";
const H = [true, "breaking_held"] as const;
const N = [false, "ready"] as const;
const B = [false, "backup_required"] as const;
const E = [gap, gap] as const;
const matrix = [
  [1,true,false,[H,H,H,H,E]], [1,true,true,[H,H,H,H,E]],
  [2,true,false,[H,H,N,N,E]], [2,true,true,[H,H,N,N,E]],
  [3,true,false,[H,H,N,N,E]], [3,true,true,[H,H,N,N,E]],
  [1,false,false,[N,N,N,N,E]], [1,false,true,[B,B,B,B,E]],
  [2,false,false,[N,N,N,N,E]], [2,false,true,[N,N,N,N,E]],
  [3,false,false,[N,N,N,N,E]], [3,false,true,[N,N,N,N,E]],
] as const;

for (const [schema, holdBreaking, quarantine, row] of matrix) {
  for (const [index, journal] of ["нет", "01", "0123", "01234", "0134"].entries()) {
    const title = "v" + schema + " hold=" + holdBreaking + " карантин=" + quarantine + " журнал=" + journal;
    const [copy, run] = row[index]!;
    it("копия " + title, () => {
      const st = snapshot(schema, journal);
      try {
        const answer = blockedBreakingGroup(defs, st.host, { reader: st.port, now: st.now, holdBreaking });
        expect(answer).toEqual(copy === gap ? gap : copy ? { version: 2 } : null);
        if (copy === gap) st.unchanged();
        if (holdBreaking) st.held();
      } finally { st.release(); }
    });
    it("запуск " + title, () => {
      const st = snapshot(schema, journal, quarantine);
      try {
        const result = runMigrations({ ...st, defs, holdBreaking });
        expect(result.ok ? result.value.reason ?? result.value.status : result.error.reason).toBe(run);
        if (run === gap) st.unchanged();
        if (holdBreaking) st.held();
      } finally { st.release(); }
    });
  }
}

// SQLite разбирает квалификаторы и кавычки до записи имени в каталог.
const journalNames = [
  ["J01 штатное", "_bb_migrations"],
  ["J02 верхний регистр", "_BB_MIGRATIONS"],
  ["J03 смешанный регистр", "_Bb_MiGrAtIoNs"],
  ["J04 двойные кавычки", '"_BB_Migrations"'],
  ["J05 скобки", "[_Bb_Migrations]"],
  ["J06 обратные апострофы", "`_BB_migrations`"],
  ["J07 одинарные кавычки", "'_BB_migrations'"],
  ["J08 main", "_BB_MIGRATIONS", "main._BB_MIGRATIONS"],
  ["J09 пробелы", "  _Bb_Migrations  ", "  main  .  _Bb_Migrations  "],
  ["J10 комментарии", '/* имя */ "_BB_Migrations"', '/* журнал */ main /* схема */ . "_BB_Migrations" /* конец */'],
  ["J11 строчный комментарий", "-- журнал\n_BB_migrations -- конец\n"],
  ["J12 комбинация", "[_BB_migrations]", "[main]/*x*/. --y\n[_BB_migrations]"],
] as const;

it("T755-02: отказ проверки копии завершает старт без повторной проверки в migrate", () => {
  const st = snapshot(1, "0134");
  const count = vi.spyOn(st.host, "appliedCount");
  try {
    expect(startStorage({ quarantine: null, ...st, defs, backup: null, register: vi.fn() })).toMatchObject({ ok: false, error: { reason: gap } });
    expect(count).toHaveBeenCalledTimes(1);
    st.unchanged();
  } finally { st.release(); }
});

function configuredBackup() {
  const sql = open();
  const { port, host } = sql;
  const released = MIGRATION_DEFS.slice(0, 3);
  host.apply(released.flatMap(d => d.statements));
  port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('instance_uuid','aaaaaaaa-0000-4000-8000-000000000000',1,1,'t'),('backup_last_file','old',1,1,'t')");
  const path = makeTempDir();
  const readPath = vi.fn(() => path);
  const backup = { get path() { return readPath(); }, files: createTestBackupFiles(), pluginDirs: ["/nonexistent-plugin"] };
  const later: MigrationDef = { logical: "0011", version: 4, group: "breaking", statements: ["CREATE TABLE later(x)", v(4)] };
  const run = vi.spyOn(port, "run");
  const vacuums = () => run.mock.calls.filter(([q]) => /^\s*VACUUM\s+INTO\b/i.test(q)).length;
  const start = () => startStorage({ quarantine: null, port, host, defs: [...released, later], backup, now: () => 1_800_000_000_000, register: vi.fn() });
  return { ...sql, readPath, vacuums, start };
}

it("T755-02: разрыв останавливает запуск до чтения пути копии", () => {
  const st = configuredBackup();
  try {
    st.port.run("DELETE FROM _bb_migrations WHERE id=85");
    expect(st.start()).toMatchObject({ ok: false, error: { reason: gap } });
    expect(st.readPath).not.toHaveBeenCalled();
  } finally { st.release(); }
});

it.each([[true, 0], [false, 1]] as const)("T756-02: разрыв %s, VACUUM INTO вызывается %i раз", (hole, expected) => {
  const st = configuredBackup();
  try {
    if (hole) st.port.run("DELETE FROM _bb_migrations WHERE id=85");
    const result = st.start();
    expect(st.vacuums()).toBe(expected);
    if (hole) {
      expect(result).toMatchObject({ ok: false, error: { reason: gap } });
      expect(st.port.all("SELECT key,value FROM meta WHERE key LIKE 'backup_%'")).toEqual([{ key: "backup_last_file", value: "old" }]);
    } else {
      expect(result).toMatchObject({ ok: true, value: { backup: { status: "done" } } });
    }
  } finally { st.release(); }
});

it.each([null, "meta_unreadable"] as const)("старт останавливается до регистрации при разрыве, карантин %s", quarantine => {
  const st = snapshot(1, "0134");
  const register = vi.fn();
  try {
    expect(startStorage({ ...st, defs, register, quarantine, backup: null })).toMatchObject({ ok: false, error: { reason: gap } });
    expect(register).not.toHaveBeenCalled();
    st.unchanged();
  } finally { st.release(); }
});

it("ошибки определения и схемы имеют приоритет над разрывом", () => {
  const st = snapshot(4, "0134");
  const count = vi.spyOn(st.host, "appliedCount");
  const deps = { ...st, reader: st.port, holdBreaking: false };
  try {
    const duplicate = [...defs, { logical: "0010", version: 4, group: "breaking" as const, statements: [v(4)] }];
    expect(blockedBreakingGroup(duplicate, st.host, deps)).toBeNull();
    expect(runMigrations({ ...deps, defs: duplicate })).toMatchObject({ ok: false, error: { reason: "duplicate_logical" } });
    expect(blockedBreakingGroup(defs, st.host, deps)).toBeNull();
    expect(runMigrations({ ...deps, defs })).toMatchObject({ ok: true, value: { reason: "schema_too_new" } });
    expect(count).not.toHaveBeenCalled();
    st.unchanged();
  } finally { st.release(); }
});

const chain: MigrationDef[] = [
  INITIAL_MIGRATION,
  { logical: "0010", version: 2, group: "breaking", statements: ["UPDATE marker SET n=n+1", v(2)] },
  { logical: "0011", version: 3, group: "additive", statements: [v(3)] },
];
const sdkColumns = "id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, statement_hash TEXT";
const testColumns = "id INTEGER PRIMARY KEY, statement TEXT NOT NULL";
const original = "ALTER TABLE _bb_migrations RENAME TO original";
const view = "CREATE VIEW _bb_migrations AS SELECT * FROM original";
const temporary = "CREATE TEMP TABLE _bb_migrations AS SELECT * FROM main._bb_migrations";
const failure = { ok: false, error: { code: "migration_failed", reason: gap } };

function substitutions(sdk: boolean): [string, string[]][] {
  const columns = sdk ? sdkColumns : testColumns;
  const values = sdk ? "NEW.id,NEW.applied_at,NEW.statement_hash" : "NEW.id,NEW.statement";
  const replace = "CREATE TABLE _bb_migrations (" + columns + ")";
  const fill = "INSERT INTO _bb_migrations SELECT * FROM original";
  return [
    ["J13 main VIEW", [original, view]],
    ["J14 записываемое представление", [original, view,
      "CREATE TRIGGER ins INSTEAD OF INSERT ON _bb_migrations BEGIN INSERT INTO original VALUES (" + values + "); END",
      "CREATE TRIGGER upd INSTEAD OF UPDATE ON _bb_migrations BEGIN SELECT 1; END"]],
    ["J15 только TEMP TABLE", [original, "CREATE TEMP TABLE _bb_migrations AS SELECT * FROM original"]],
    ["J16 TEMP TABLE над main", [temporary]],
    ["J17 TEMP VIEW над main", ["CREATE TEMP VIEW _bb_migrations AS SELECT * FROM main._bb_migrations"]],
    ["J18 триггер main", ["CREATE TRIGGER block BEFORE INSERT ON _bb_migrations BEGIN SELECT RAISE(IGNORE); END"]],
    ["J19 триггер temp", ["CREATE TEMP TRIGGER changed AFTER UPDATE ON main._bb_migrations BEGIN SELECT 1; END"]],
    ["J20 одноимённый индекс", [original, "CREATE INDEX _bb_migrations ON marker(n)"]],
    ["J21 дополнительный индекс", ["CREATE INDEX extra ON _bb_migrations(id)"]],
    ["J22 WITHOUT ROWID", [original, replace + " WITHOUT ROWID", fill]],
    ["J23 STRICT", [original, replace + " STRICT", fill]],
    ["J24 виртуальная таблица", [original, "CREATE VIRTUAL TABLE _bb_migrations USING fts5(id)", "INSERT INTO _bb_migrations SELECT id FROM original"]],
  ];
}

function invalidColumns(sdk: boolean): [string, string[]][] {
  const rest = sdk ? "applied_at INTEGER NOT NULL, statement_hash TEXT" : "statement TEXT NOT NULL";
  const id = "id INTEGER PRIMARY KEY";
  const bad = [
    "id", rest, rest + ", " + id, "id INT PRIMARY KEY, " + rest, "id INTEGER, " + rest,
    id + " NOT NULL, " + rest, id + " DEFAULT 0, " + rest, id + ", " + rest + ", x AS (id)",
    id + ", " + rest + ", extra TEXT", id + ", " + rest + ", FOREIGN KEY(id) REFERENCES original(id)",
    "missing INTEGER PRIMARY KEY, " + rest,
  ];
  if (sdk) bad.push("id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, STATEMENT_HASH TEXT");
  return bad.map(columns => ["J25 " + columns, [original, "CREATE TABLE _bb_migrations(" + columns + ")"]]);
}

function fixture(sdk: boolean) {
  if (!sdk) return createTestStorage();
  const storage = createStorageHost({ directory: false }).storage;
  const sql = createHostSql(storage);
  return { ...sql, close() { sql.release(); storage.database().close(); } };
}

function seeded(sdk: boolean) {
  const st = fixture(sdk);
  st.port.run("CREATE TABLE marker(n INTEGER)");
  st.port.run("INSERT INTO marker VALUES(0)");
  st.host.apply(chain.flatMap(d => d.statements));
  st.port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('backup_last_file','old',1,1,'t')");
  expect(st.host.appliedCount()).toBe(88);
  return st;
}

function rejected(st: ReturnType<typeof fixture>, holdBreaking: boolean, copy: boolean, migrations = chain) {
  const { port, host } = st;
  const now = vi.fn(() => 0);
  const apply = vi.spyOn(host, "apply");
  const writes = vi.spyOn(port, "run");
  const changes = () => port.get("SELECT total_changes() AS n");
  const before = changes();
  const deps = { port, reader: port, host, defs: migrations, holdBreaking, now };
  if (copy) expect(blockedBreakingGroup(migrations, host, deps)).toBe(gap);
  else expect(runMigrations(deps)).toMatchObject(failure);
  const register = vi.fn();
  const backup = { path: makeTempDir(), files: createTestBackupFiles(), pluginDirs: ["/nonexistent-plugin"] };
  expect(startStorage({ quarantine: null, ...deps, backup, register })).toMatchObject(failure);
  expect(register).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
  expect(now).not.toHaveBeenCalled();
  expect(changes()).toEqual(before);
  expect(port.get("SELECT n FROM marker")).toEqual({ n: 1 });
  expect(port.all("SELECT key,value FROM meta WHERE key LIKE 'backup_%'")).toEqual([{ key: "backup_last_file", value: "old" }]);
}

function checkForm(sdk: boolean, statements: string[], hole: boolean, source: string) {
  for (const hold of [false, true]) for (const copy of [true, false]) {
    const st = seeded(sdk);
    try {
      for (const sql of statements) st.port.run(sql);
      rejected(st, hold, copy);
      if (hole) expect(st.port.all("SELECT id FROM " + source + " WHERE id>=85 ORDER BY id")).toEqual([{ id: 86 }, { id: 87 }]);
    } finally { st.close(); }
  }
}

for (const sdk of [true, false]) {
  const engine = sdk ? "SDK" : "двойник";
  for (const [label, identifier, reference] of journalNames) {
    it(label + " · " + engine, () => {
      checkForm(sdk, ["ALTER TABLE _bb_migrations RENAME TO tmp_j", "ALTER TABLE main.tmp_j RENAME TO " + identifier,
        "DELETE FROM " + (reference ?? identifier) + " WHERE id=85"], true, "main._bb_migrations");
    });
  }
  for (const [label, sql] of substitutions(sdk)) {
    it(label + " · " + engine + " без разрыва", () => checkForm(sdk, sql, false, ""));
    it(label + " · " + engine + " с разрывом", () => {
      if (sql[0] === temporary) checkForm(sdk, [...sql, "DELETE FROM temp._bb_migrations WHERE id=85"], true, "temp._bb_migrations");
      else checkForm(sdk, ["DELETE FROM _bb_migrations WHERE id=85", ...sql], true, sql.includes(original) ? "original" : "main._bb_migrations");
    });
  }
  it.each(invalidColumns(sdk))("%s · " + engine, (_, sql) => checkForm(sdk, sql, false, ""));
  it("J25 только id 0..5 · " + engine, () => checkForm(sdk, [original, "CREATE TABLE _bb_migrations(id)",
    "INSERT INTO _bb_migrations VALUES(0),(1),(2),(3),(4),(5)"], false, ""));
  it("J25 до любого additive · " + engine, () => {
    const st = seeded(sdk);
    try {
      st.port.run(original);
      st.port.run("CREATE TABLE _bb_migrations(id)");
      for (const hold of [true, false]) rejected(st, hold, false, chain.map(d => ({ ...d, group: "additive" })));
    } finally { st.close(); }
  });
}

it.each([[-1], [1], [0.5], ["0"], [null], [9007199254740992], [0, 0]].map(ids => ({ ids })))("J26 $ids", ({ ids }) => {
  expect(() => migrationPrefixLength(ids.map(id => ({ id })))).toThrow(MigrationJournalGap);
});

for (const holdBreaking of [false, true]) {
  const title = " hold=" + holdBreaking;
  it.each([["G01", ""], ["G02", "_bb_migrations"], ["G03", "_BB_MIGRATIONS"]])("%s пустой журнал" + title, (_, name) => {
    const st = open();
    try {
      if (name) st.port.run("CREATE TABLE " + name + " (" + sdkColumns + ")");
      expect(st.host.appliedCount()).toBe(0);
      expect(runMigrations({ ...st, defs, holdBreaking, now: () => 0 })).toEqual({ ok: true, value: holdBreaking
        ? { status: "safe_mode", schemaVersion: 1, reason: "breaking_held" }
        : { status: "ready", schemaVersion: 3 } });
    } finally { st.release(); }
  });

  it.each(["G04", "G05"])("%s усыновление 0001" + title, code => {
    const st = open();
    try {
      st.host.apply(INITIAL_MIGRATION.statements);
      if (code === "G04") st.port.run("ALTER TABLE _bb_migrations DROP COLUMN statement_hash");
      else st.port.run("UPDATE _bb_migrations SET statement_hash=NULL WHERE id=0");
      expect(st.host.appliedCount()).toBe(85);
      expect(runMigrations({ ...st, defs: [INITIAL_MIGRATION], holdBreaking, now: () => 0 }))
        .toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
      expect(st.port.get("SELECT count(statement_hash) AS n FROM _bb_migrations")).toEqual({ n: 85 });
    } finally { st.release(); }
  });

  it("G06 префикс 01 без разрешения" + title, () => {
    const st = open();
    try {
      st.host.apply(defs[0].statements);
      expect(runMigrations({ ...st, defs, holdBreaking, now: () => 0 })).toEqual({
        ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: holdBreaking ? "breaking_held" : "backup_required" },
      });
    } finally { st.release(); }
  });

  it("G07 префикс 0123" + title, () => {
    const st = open();
    try {
      st.host.apply(defs.flatMap(d => d.statements).slice(0, 4));
      expect(runMigrations({ ...st, defs, holdBreaking, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
      expect(st.host.appliedCount()).toBe(5);
    } finally { st.release(); }
  });

  it("G08 повтор 0001 и инкремента" + title, () => {
    const st = seeded(true);
    try {
      expect(runMigrations({ ...st, defs: chain, holdBreaking, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
      expect(st.port.get("SELECT n FROM marker")).toEqual({ n: 1 });
    } finally { st.close(); }
  });

  it.each(["other", "_bb_migrations_v2", "_bb_mİgrations"])("G09 чужая таблица %s" + title, name => {
    const st = open();
    try {
      if (name === "other") st.port.run("CREATE TABLE _BB_MIGRATIONS (" + sdkColumns + ")");
      st.port.run("CREATE TABLE " + name + "(x)");
      const apply = vi.spyOn(st.host, "apply");
      expect(runMigrations({ ...st, defs, holdBreaking, now: () => 0 }))
        .toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } });
      expect(apply).not.toHaveBeenCalled();
    } finally { st.release(); }
  });

  it("G10 непрерывный лишний id" + title, () => {
    const st = open();
    try {
      st.host.apply([...defs.flatMap(d => d.statements), "CREATE TABLE later(x)"]);
      const apply = vi.spyOn(st.host, "apply");
      expect(runMigrations({ ...st, defs, holdBreaking, now: () => 0 }))
        .toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 3, reason: "schema_too_new" } });
      expect(apply).not.toHaveBeenCalled();
    } finally { st.release(); }
  });
}

it("T213 ошибка драйвера при проверке журнала остаётся runner_exception", () => {
  const { storage } = createStorageHost();
  const db = new Proxy(storage.database(), {
    get(target, key) {
      if (key !== "prepare") return Reflect.get(target, key);
      return (sql: string) => {
        if (sql.includes("pragma_table_list")) throw Object.assign(new Error(), { code: "SQLITE_IOERR" });
        return target.prepare(sql);
      };
    },
  });
  const st = createHostSql({ ...storage, database: () => db });
  try {
    const register = vi.fn();
    const apply = vi.spyOn(st.host, "apply");
    expect(startStorage({ quarantine: null, ...st, defs, now: () => 0, backup: null, register })).toMatchObject({
      ok: false, error: { code: "migration_failed", reason: "runner_exception", cause: { code: "SQLITE_IOERR" } },
    });
    expect(apply).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  } finally { st.release(); }
});

it("T768-03 версия SDK и lock", () => {
  const read = (file: string) => JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  expect(read("node_modules/@get-bb/plugin-sdk/package.json")).toMatchObject({ name: "@get-bb/plugin-sdk", version: "0.6.255" });
  expect(read("package-lock.json").packages["node_modules/@get-bb/plugin-sdk"]).toMatchObject({
    version: "0.6.255", resolved: "https://registry.npmjs.org/@get-bb/plugin-sdk/-/plugin-sdk-0.6.255.tgz",
    integrity: "sha512-qG88fvDnlk6S2j82q/zRnQLtObCgEq0A3uBglY2GQDBQxC5QLnSKsKpR/xe7gfzd9LW6o2gfSTe/hJZJNXmuOw==",
  });
});

const createJournal = "CREATE TABLE IF NOT EXISTS _bb_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, statement_hash TEXT)";
const alterJournal = "ALTER TABLE _bb_migrations ADD COLUMN statement_hash TEXT";
const readColumns = "PRAGMA table_info(_bb_migrations)";
const readIds = "SELECT id, statement_hash FROM _bb_migrations ORDER BY id";
const adopt = "UPDATE _bb_migrations SET statement_hash = ? WHERE id = ? AND statement_hash IS NULL";
const record = "INSERT INTO _bb_migrations (id, applied_at, statement_hash) VALUES (?, ?, ?)";
const oldColumns = [
  { cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
  { cid: 1, name: "applied_at", type: "INTEGER", notnull: 1, dflt_value: null, pk: 0, hidden: 0 },
];

function sdkTrace(legacy: boolean) {
  const { storage } = createStorageHost();
  const sql = createHostSql(storage);
  const trace: string[] = [];
  const db = new Proxy(storage.database(), {
    get(target, key) {
      if (key === "exec") return (query: string) => { trace.push(query); return target.exec(query); };
      if (key !== "prepare") return Reflect.get(target, key);
      return (query: string) => {
        const statement = target.prepare(query);
        return new Proxy(statement, {
          get(s, method) {
            return (...args: unknown[]) => {
              trace.push(String(method) + " " + query);
              return Reflect.apply(Reflect.get(s, method), s, args);
            };
          },
        });
      };
    },
  });
  const columns = () => sql.port.all("PRAGMA main.table_xinfo('_bb_migrations')");
  const update = "UPDATE marker SET n=n+1";
  try {
    sql.port.run("CREATE TABLE marker(n INTEGER)");
    sql.port.run("INSERT INTO marker VALUES(0)");
    if (legacy) {
      sql.port.run("CREATE TABLE _bb_migrations(id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
      sql.port.run("INSERT INTO _bb_migrations VALUES(0,0)");
      expect(columns()).toEqual(oldColumns);
    }
    runPluginStorageMigrations(db, [update]);
    expect(sql.port.all("SELECT name FROM main.sqlite_master WHERE name LIKE '%migrations%'")).toEqual([{ name: "_bb_migrations" }]);
    expect(columns()).toEqual([...oldColumns, { cid: 2, name: "statement_hash", type: "TEXT", notnull: 0, dflt_value: null, pk: 0, hidden: 0 }]);
    expect(sql.port.get("SELECT count(statement_hash) AS n FROM main._bb_migrations")).toEqual({ n: 1 });
    runPluginStorageMigrations(db, [update]);
    expect(sql.port.get("SELECT n FROM marker")).toEqual({ n: legacy ? 0 : 1 });
    return trace;
  } finally { sql.release(); }
}

it("T768-03 трасса SDK создания и пропуска id", () => {
  expect(sdkTrace(false)).toEqual([createJournal, "all " + readColumns, "all " + readIds, "UPDATE marker SET n=n+1", "run " + record,
    createJournal, "all " + readColumns, "all " + readIds]);
});

it("T768-03 трасса SDK усыновления старой таблицы и пропуска id", () => {
  expect(sdkTrace(true)).toEqual([createJournal, "all " + readColumns, alterJournal, "all " + readIds, "run " + adopt,
    createJournal, "all " + readColumns, "all " + readIds]);
});

it("J24 shadow и J25 неполная форма отвергаются до чтения id", () => {
  for (const kind of ["shadow", "table"]) {
    const row = { catalog: "main", object: "table", kind, wr: 0, strict: 0, fk: 0 };
    const columns = kind === "shadow" ? oldColumns : [oldColumns[0]];
    const read = vi.fn(() => columns.map(c => ({ ...row, ...c })));
    expect(() => verifiedMigrationCount(read, "applied_at")).toThrow(MigrationJournalGap);
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it.each(["-1", "1", "0.5", "'0'", "NULL", "9007199254740992", "0),(0"])("J25 одно поле, неверный id %s в тестовом порте", id => {
  const st = createTestStorage();
  try {
    st.port.run(meta);
    st.port.run("CREATE TABLE _bb_migrations(id)");
    st.port.run("INSERT INTO _bb_migrations VALUES(" + id + ")");
    expect(blockedBreakingGroup(defs, st.host, { reader: st.port, now: () => 0, holdBreaking: false })).toBe(gap);
  } finally { st.close(); }
});

it("J25 переименование id после проверки копии обнаруживается до чтения строк", () => {
  const { storage } = createStorageHost();
  const prepared: string[] = [];
  const db = new Proxy(storage.database(), {
    get(target, key) {
      if (key !== "prepare") return Reflect.get(target, key);
      return (sql: string) => {
        prepared.push(sql);
        return target.prepare(sql);
      };
    },
  });
  const st = createHostSql({ ...storage, database: () => db });
  try {
    const deps = { ...st, defs, reader: st.port, holdBreaking: false, now: () => 0 };
    expect(blockedBreakingGroup(defs, st.host, deps)).toBeNull();
    st.port.run("CREATE TABLE _bb_migrations (" + sdkColumns + ")");
    st.port.run("ALTER TABLE _bb_migrations RENAME COLUMN id TO missing");
    expect(runMigrations(deps)).toMatchObject(failure);
    expect(prepared.filter(sql => /^SELECT id FROM/i.test(sql))).toEqual([]);
  } finally { st.release(); }
});
