import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";
import { blockedBreakingGroup, runMigrations, schemaVersionStatement, type MigrationDef, type MigrationDeps } from "./migrate.ts";

const defs: MigrationDef[] = [INITIAL_MIGRATION, {
  version: 2, logical: "0010", group: "breaking",
  statements: ["CREATE TABLE held_table(x INTEGER)", schemaVersionStatement(2)],
}];
let st: TestStorage;
beforeEach(() => { st = createTestStorage(); });
afterEach(() => st.close());

it.each([0, NaN])("карантин сохраняет префикс при любом времени (%s), включая повтор", (time) => {
  const now = vi.fn(() => time);
  const deps = { port: st.port, host: st.host, defs, now, holdBreaking: true };
  expect(blockedBreakingGroup(defs, st.host, { reader: st.port, now, holdBreaking: true })).toEqual({ version: 2 });
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(runMigrations(deps)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "breaking_held" } });
    expect(st.port.get("SELECT name FROM sqlite_master WHERE name='held_table'")).toBeUndefined();
    expect(st.port.all("SELECT key FROM meta WHERE key GLOB 'backup_*'")).toEqual([]);
  }
  expect(now).not.toHaveBeenCalled();
});

it("карантин сохраняет действующее разрешение и пропускает проверку часов", () => {
  const deps = { port: st.port, host: st.host, defs, now: vi.fn(() => 0), holdBreaking: true };
  runMigrations({ ...deps, defs: [INITIAL_MIGRATION] });
  const keys = [["backup_last_file","file"],["backup_last_sha256","abc"],["backup_last_verified_at","0"],["backup_verified_for_version","2"]];
  for (const [key,value] of keys) st.port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES(?,?,1,1,'test')", [key!,value!]);
  expect(runMigrations(deps)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "breaking_held" } });
  expect(st.port.all("SELECT key,value FROM meta WHERE key GLOB 'backup_*' ORDER BY key")).toEqual(keys.map(([key,value]) => ({key,value})));
  expect(deps.now).not.toHaveBeenCalled();
  st.port.run("UPDATE meta SET value='7' WHERE key='schema_version'");
  expect(runMigrations(deps)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 7, reason: "schema_too_new" } });
});

it.each([true,false])("повтор номера отвергается до чтения схемы при holdBreaking=%s", (holdBreaking) => {
  const appliedCount = vi.spyOn(st.host, "appliedCount");
  const read = vi.spyOn(st.port, "get");
  expect(runMigrations({ ...st, defs: [...defs, {...defs[1]!, version: 4}], now: () => 0, holdBreaking })).toMatchObject({
    ok: false, error: { code: "migration_lock_violation", reason: "duplicate_logical" },
  });
  expect(appliedCount).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

type RequireDeps<T extends MigrationDeps> = T;
// @ts-expect-error Решение о карантине обязательно для каждого вызова.
type MissingHold = RequireDeps<Omit<MigrationDeps, "holdBreaking">>;

const matrixDefs: MigrationDef[] = [
  { logical: "0001", version: 1, group: "additive", statements: ["step1"] },
  { logical: "0010", version: 2, group: "breaking", statements: ["step2a", "step2b"] },
];
const heldCases = [
  { schema: 0, states: ["held","unreadable","unreadable","unreadable"] },
  { schema: 1, states: ["held","held","held","held"] },
  { schema: 2, states: ["held","held","held","ready"] },
];
for (const { schema, states } of heldCases) {
  it.each([0,1,2,3])("схема " + schema + ", операторов хоста %i: обе точки согласованы", (count) => {
    if (schema) {
      runMigrations({ ...st, defs: [INITIAL_MIGRATION], holdBreaking: false, now: () => 0 });
      st.port.run("UPDATE meta SET value=? WHERE key='schema_version'", [String(schema)]);
    }
    for (const breaking of [true,false]) {
      const defs = breaking ? matrixDefs : matrixDefs.map(d => ({ ...d, group: "additive" as const }));
      const host = { appliedCount: () => count, apply: vi.fn() };
      const meta = { reader: st.port, holdBreaking: true, get now(): () => number { throw Error("чтение часов"); } };
      const state = states[count];
      const held = breaking && state === "held";
      expect(blockedBreakingGroup(defs, host, meta)).toEqual(held ? {version:2} : null);
      const result = runMigrations({ port: st.port, host, defs, holdBreaking: true, get now() { return meta.now; } });
      if (state === "unreadable") {
        expect(result).toMatchObject({value:{reason:"schema_unreadable"}});
        expect(host.apply).not.toHaveBeenCalled();
      } else {
        expect(result).toMatchObject({value:held ? {reason:"breaking_held"} : {status:"ready"}});
        expect(host.apply).toHaveBeenCalledWith(held ? ["step1"] : ["step1","step2a","step2b"]);
      }
    }
  });
}

it("сохраняет старое разрешение и блокирует группу версии 3", () => {
  runMigrations({ ...st, defs: [INITIAL_MIGRATION], now: () => 0, holdBreaking: false });
  st.port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES('backup_verified_for_version','1',1,1,'test')");
  const third = { ...defs[1]!, version: 3 };
  expect(runMigrations({ ...st, defs: [INITIAL_MIGRATION, third], now: () => 0, holdBreaking: true })).toMatchObject({value:{reason:"breaking_held"}});
  expect(st.port.get("SELECT value FROM meta WHERE key='backup_verified_for_version'")).toEqual({value:"1"});
});
