// P6A-01: миграция 0301 — триггеры на `agent_profile_revision` (решение T1135). Колонки и строки не меняются.
// Каждое правило: случай с отказом и случай без него.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations, type MigrationDef } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { AGENT_PROFILE_REVISION_MIGRATION, AGENT_PROFILE_REVISION_TRIGGERS } from "../src/core/storage/migrations/0301-agent-profile-revision.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { unsealProfileRevision } from "./support/unseal-profile-revision.ts";

// База до 0301 — три выпущенные миграции. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0301.
const BEFORE = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010"].includes(d.logical));
const WITH_0301 = [...BEFORE, AGENT_PROFILE_REVISION_MIGRATION];

const HASH_A = "a".repeat(64);
const HASH_B = "0123456789abcdef".repeat(4);
type Value = string | number | null;

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs: readonly MigrationDef[]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
const attempt = (sql: string, params: Value[] = []): boolean => {
  try {
    st.port.run(sql, params);
    return true;
  } catch {
    return false;
  }
};

const insert = (over: Record<string, Value> = {}, verb = "INSERT"): boolean => {
  const row = { id: "rev-01", profile_id: "prof-01", rev_no: 1, state: "draft", content_hash: HASH_A, supersedes_rev: null, body_json: "{}", created_at: 1, updated_at: 1, created_by: "owner", ...over };
  const columns = Object.keys(row);
  return attempt(`${verb} INTO agent_profile_revision (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
};
const rows = () =>
  st.port
    .all<{ id: string; rev_no: number; state: string; content_hash: string; body_json: string }>(
      "SELECT id, rev_no, state, content_hash, body_json FROM agent_profile_revision ORDER BY rev_no, id",
    )
    .map((r) => [r.id, r.rev_no, r.state, r.content_hash, r.body_json]);
const update = (set: string, id = "rev-01", verb = "UPDATE") => attempt(`${verb} agent_profile_revision SET ${set} WHERE id = ?`, [id]);
const remove = (id: string) => attempt("DELETE FROM agent_profile_revision WHERE id = ?", [id]);

describe("0301: определение миграции", () => {
  it("логический номер 0301, версия 4 (следует за 0001, 0101, 0010), группа additive", () => {
    expect([AGENT_PROFILE_REVISION_MIGRATION.logical, AGENT_PROFILE_REVISION_MIGRATION.version, AGENT_PROFILE_REVISION_MIGRATION.group]).toEqual(["0301", 4, "additive"]);
  });

  it("на пустой базе открывается версией 4, повторный запуск ничего не меняет", () => {
    expect(migrate(WITH_0301)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
    expect(migrate(WITH_0301)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
  });
});

describe("0301: база версии 3 с данными", () => {
  // Выпущенная схема допускает любой хеш и состояние: такие строки обязаны пережить 0301 без изменений.
  const EXISTING = [
    ["rev-a", 1, "archived", HASH_A, "{\"n\":1}"],
    ["rev-b", 2, "published", "h", "{\"n\":2}"],
    ["rev-c", 3, "draft", "h3", "{\"n\":3}"],
  ] as const;
  const tablesAndIndexes = () =>
    st.port.all<{ name: string; sql: string | null }>("SELECT name, sql FROM sqlite_master WHERE type IN ('table','index') ORDER BY name");

  beforeEach(() => {
    expect(migrate(BEFORE)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
    for (const [id, rev_no, state, content_hash, body_json] of EXISTING) expect(insert({ id, rev_no, state, content_hash, body_json })).toBe(true);
  });

  it("применяется без резервной копии, строки до и после — те же", () => {
    expect(rows()).toEqual(EXISTING.map((r) => [...r]));
    expect(migrate(WITH_0301)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
    expect(rows()).toEqual(EXISTING.map((r) => [...r]));
  });

  it("определения таблиц и индексов не меняются", () => {
    const before = tablesAndIndexes();
    expect(migrate(WITH_0301).ok).toBe(true);
    expect(tablesAndIndexes()).toEqual(before);
  });
});

describe("0301: правила таблицы ревизий", () => {
  beforeEach(() => {
    expect(migrate(WITH_0301).ok).toBe(true);
  });

  const seed = (state: string, over: Record<string, Value> = {}) => expect(insert({ state, ...over })).toBe(true);
  const ORIGINAL = (state: string) => [["rev-01", 1, state, HASH_A, "{}"]];

  for (const state of ["published", "archived"]) {
    it(`${state}: тело, хеш, номер, профиль и id не меняются`, () => {
      seed(state);
      for (const set of ["body_json = '{\"x\":1}'", `content_hash = '${HASH_B}'`, "rev_no = 7", "profile_id = 'prof-02'", "id = 'rev-99'", "supersedes_rev = 'rev-00'", "created_at = 2", "created_by = 'x'"]) {
        expect([set, update(set)]).toEqual([set, false]);
      }
      expect(rows()).toEqual(ORIGINAL(state));
    });

    it(`${state}: строка не удаляется`, () => {
      seed(state);
      expect(remove("rev-01")).toBe(false);
      expect(rows()).toEqual(ORIGINAL(state));
    });
  }

  it("published → archived разрешён и меняет только состояние и updated_at", () => {
    seed("published");
    expect(update("state = 'archived', updated_at = 2")).toBe(true);
    expect(rows()).toEqual(ORIGINAL("archived"));
  });

  it("published → archived вместе с правкой тела отклоняется", () => {
    seed("published");
    expect(update("state = 'archived', body_json = '{\"x\":1}'")).toBe(false);
    expect(rows()).toEqual(ORIGINAL("published"));
  });

  // Переход в архив меняет только state (и updated_at): каждая прочая колонка вместе с ним — отказ.
  const ARCHIVE_WITH = [
    "rowid = 999", "id = 'rev-99'", "profile_id = 'prof-02'", "rev_no = 7", `content_hash = '${HASH_B}'`,
    "supersedes_rev = 'rev-00'", "created_at = 2", "created_by = 'x'",
  ];
  for (const set of ARCHIVE_WITH) {
    it(`published → archived вместе с ${set.split(" ")[0]} отклоняется`, () => {
      seed("published");
      expect(update(`state = 'archived', ${set}`)).toBe(false);
      expect(rows()).toEqual(ORIGINAL("published"));
    });
  }

  it("content_hash из 64 hex, NUL и хвоста отклоняется при вставке и изменении", () => {
    const padded = `${HASH_A}\u0000хвост`;
    expect(insert({ content_hash: padded })).toBe(false);
    seed("draft");
    expect(attempt("UPDATE agent_profile_revision SET content_hash = ? WHERE id = 'rev-01'", [padded])).toBe(false);
    expect(rows()).toEqual(ORIGINAL("draft"));
  });

  it("published и archived не возвращаются в draft и validated, archived не публикуется снова", () => {
    seed("published");
    expect(update("state = 'draft'")).toBe(false);
    expect(update("state = 'validated'")).toBe(false);
    expect(update("state = 'archived'")).toBe(true);
    expect(update("state = 'published'")).toBe(false);
    expect(rows()).toEqual(ORIGINAL("archived"));
  });

  for (const state of ["draft", "validated"]) {
    it(`${state}: строка правится и удаляется`, () => {
      seed(state);
      expect(update(`body_json = '{"x":1}', content_hash = '${HASH_B}'`)).toBe(true);
      expect(rows()).toEqual([["rev-01", 1, state, HASH_B, "{\"x\":1}"]]);
      expect(remove("rev-01")).toBe(true);
      expect(rows()).toEqual([]);
    });
  }

  it("черновик публикуется переходом draft → published", () => {
    seed("draft");
    expect(update("state = 'published'")).toBe(true);
    expect(rows()).toEqual(ORIGINAL("published"));
  });

  it("INSERT OR REPLACE не замещает опубликованную строку: по id, по (profile_id, rev_no), по rowid", () => {
    seed("published");
    expect(insert({ rev_no: 2 }, "INSERT OR REPLACE")).toBe(false);
    expect(insert({ id: "rev-02" }, "INSERT OR REPLACE")).toBe(false);
    const rowid = st.port.get<{ n: number }>("SELECT rowid AS n FROM agent_profile_revision WHERE id = 'rev-01'")?.n as number;
    expect(insert({ rowid, id: "rev-03", rev_no: 3 }, "INSERT OR REPLACE")).toBe(false);
    expect(rows()).toEqual(ORIGINAL("published"));
  });

  it("INSERT OR REPLACE не замещает архивную строку, черновик замещает", () => {
    seed("archived");
    expect(insert({}, "INSERT OR REPLACE")).toBe(false);
    seed("draft", { id: "rev-02", rev_no: 2 });
    expect(insert({ id: "rev-02", rev_no: 2, content_hash: HASH_B }, "INSERT OR REPLACE")).toBe(true);
    expect(rows()).toEqual([...ORIGINAL("archived"), ["rev-02", 2, "draft", HASH_B, "{}"]]);
  });

  it("UPDATE OR REPLACE черновика не занимает id и номер опубликованной строки", () => {
    seed("published");
    seed("draft", { id: "rev-02", rev_no: 2 });
    expect(update("id = 'rev-01'", "rev-02", "UPDATE OR REPLACE")).toBe(false);
    expect(update("rev_no = 1", "rev-02", "UPDATE OR REPLACE")).toBe(false);
    expect(update("rowid = (SELECT rowid FROM agent_profile_revision WHERE id = 'rev-01')", "rev-02", "UPDATE OR REPLACE")).toBe(false);
    expect(rows()).toEqual([...ORIGINAL("published"), ["rev-02", 2, "draft", HASH_A, "{}"]]);
    expect(update("rev_no = 3", "rev-02", "UPDATE OR REPLACE")).toBe(true);
  });

  it("state вне четырёх значений отклоняется при вставке и изменении", () => {
    expect(insert({ state: "deleted" })).toBe(false);
    seed("draft");
    expect(update("state = 'deleted'")).toBe(false);
    expect(rows()).toEqual(ORIGINAL("draft"));
  });

  const BAD_HASHES: [string, string][] = [
    ["63 знака", "a".repeat(63)], ["65 знаков", "a".repeat(65)], ["заглавные", "A".repeat(64)], ["не hex", "g".repeat(64)], ["пустой", ""],
  ];
  for (const [name, hash] of BAD_HASHES) {
    it(`content_hash (${name}) отклоняется при вставке и изменении`, () => {
      expect(insert({ content_hash: hash })).toBe(false);
      seed("draft");
      expect(update(`content_hash = '${hash}'`)).toBe(false);
      expect(rows()).toEqual(ORIGINAL("draft"));
    });
  }

  it("все четыре состояния с хешем 64 hex принимаются", () => {
    ["draft", "validated", "published", "archived"].forEach((state, i) => seed(state, { id: `rev-${i}`, rev_no: i + 1, content_hash: HASH_B }));
    expect(rows()).toHaveLength(4);
  });
});

describe("0301: имена триггеров и помощник тестов порчи", () => {
  const NAMES = [
    "agent_profile_revision_sealed_delete",
    "agent_profile_revision_sealed_replace",
    "agent_profile_revision_sealed_takeover",
    "agent_profile_revision_sealed_update",
    "agent_profile_revision_valid_insert",
    "agent_profile_revision_valid_update",
  ];
  const installed = () =>
    st.port
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'agent_profile_revision' ORDER BY name")
      .map((r) => r.name);

  it("экспортированный список — ровно триггеры, которые ставит миграция", () => {
    expect(migrate(WITH_0301).ok).toBe(true);
    expect(installed()).toEqual(NAMES);
    expect([...AGENT_PROFILE_REVISION_TRIGGERS].sort()).toEqual(NAMES);
  });

  it("помощник снимает их все, после этого опубликованную строку можно испортить", () => {
    expect(migrate(WITH_0301).ok).toBe(true);
    expect(insert({ state: "published" })).toBe(true);
    unsealProfileRevision(st.port);
    expect(installed()).toEqual([]);
    expect(update("body_json = '{\"x\":1}'")).toBe(true);
    expect(remove("rev-01")).toBe(true);
  });

  it("на базе без 0301 помощник ничего не ломает", () => {
    expect(migrate(BEFORE).ok).toBe(true);
    unsealProfileRevision(st.port);
    expect(installed()).toEqual([]);
  });
});
