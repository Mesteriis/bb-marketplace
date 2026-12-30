// P6A-10b (1), (15) и README §2.4а: миграция 0325 — только новые таблицы; прежние профили и ревизии не меняются.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { AGENT_ROLE_MIGRATION } from "./0325-agent-role.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0325: по номеру выпуска — позже неё идут свои (0407, версия 13).
const BEFORE = MIGRATION_DEFS.filter((d) => d.version < 12);

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs = [...BEFORE, AGENT_ROLE_MIGRATION]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
const columnsOf = (table: string) => st.port.all<{ name: string; notnull: number; pk: number }>(`PRAGMA table_info(${table})`).map((c) => [c.name, c.notnull, c.pk]);

const ROLE = { id: "r1", name: "Исполнитель", name_key: "исполнитель", department: "mechanicus", permissions_json: "[\"task.view\"]", rev: 1, created_at: 1, updated_at: 1, created_by: "owner" };
const SOURCE = { revision_id: "rv1", role_id: "r1", tools_json: "[]", host_id: "h1", provider_id: "p1", model_id: "m1", created_at: 1, updated_at: 1, created_by: "owner" };

const insert = (table: string, row: Record<string, unknown>): boolean => {
  const columns = Object.keys(row);
  try {
    st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns.map((c) => row[c] as string | number | null));
    return true;
  } catch {
    return false;
  }
};
const count = (table: string): number => st.port.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

describe("0325: определение миграции", () => {
  it("логический номер 0325, версия 12 (после одиннадцати выпущенных), группа additive", () => {
    expect([AGENT_ROLE_MIGRATION.logical, AGENT_ROLE_MIGRATION.version, AGENT_ROLE_MIGRATION.group]).toEqual(["0325", 12, "additive"]);
  });

  it("колонки новых таблиц", () => {
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 12 } });
    expect(columnsOf("agent_role").map(([name]) => name)).toEqual(["id", "name", "name_key", "department", "permissions_json", "rev", "created_at", "updated_at", "created_by"]);
    expect(columnsOf("agent_profile_revision_source").map(([name]) => name)).toEqual(["revision_id", "role_id", "tools_json", "host_id", "provider_id", "model_id", "created_at", "updated_at", "created_by"]);
  });

  it.each(Object.keys(ROLE))("agent_role: NULL в %s — отказ, строк 0", (column) => {
    migrate();
    expect(insert("agent_role", { ...ROLE, [column]: null })).toBe(false);
    expect(count("agent_role")).toBe(0);
  });

  it.each(Object.keys(SOURCE))("agent_profile_revision_source: NULL в %s — отказ, строк 0", (column) => {
    migrate();
    expect(insert("agent_profile_revision_source", { ...SOURCE, [column]: null })).toBe(false);
    expect(count("agent_profile_revision_source")).toBe(0);
  });

  it("имя роли уникально по name_key; источник — один на ревизию", () => {
    migrate();
    expect(insert("agent_role", ROLE)).toBe(true);
    expect(insert("agent_role", { ...ROLE, id: "r2", name: "исполнитель " })).toBe(false);
    expect(insert("agent_role", { ...ROLE, id: "r2", name_key: "другой" })).toBe(true);
    expect(insert("agent_profile_revision_source", SOURCE)).toBe(true);
    expect(insert("agent_profile_revision_source", { ...SOURCE, role_id: "r2" })).toBe(false);
  });

  it("(15) профили и ревизии, записанные до миграции, и их триггеры не меняются", () => {
    migrate(BEFORE);
    st.port.run("INSERT INTO agent_profile (id, name, slug, department, description, kind, archived, current_published_rev, rev, created_at, updated_at, created_by) VALUES ('pf0', 'Старый', 'old', 'hq', 'было', 'specialist', 0, 'rv0', 3, 1, 1, 'seed')");
    st.port.run("INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, supersedes_rev, body_json, created_at, updated_at, created_by) VALUES ('rv0', 'pf0', 1, 'published', ?, NULL, '{\"a\":1}', 1, 1, 'seed')", ["a".repeat(64)]);
    const before = () => ({
      profiles: st.port.all("SELECT * FROM agent_profile"),
      revisions: st.port.all("SELECT * FROM agent_profile_revision"),
      triggers: st.port.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name"),
    });
    const was = before();
    expect(migrate().ok).toBe(true);
    expect(before()).toEqual(was);
  });
});
