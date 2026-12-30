// P3A-05c, проверка (7): миграция 0012 — колонка event.hash_format на наполненной базе.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyChain } from "../hash-chain.ts";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { EVENT_HASH_FORMAT_MIGRATION } from "./0012-event-hash-format.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

// Всё выпущенное до 0012: набор не зависит от того, добавил ли интегратор строку регистрации.
const BEFORE = MIGRATION_DEFS.filter((d) => d.version < EVENT_HASH_FORMAT_MIGRATION.version);
const WITH = [...BEFORE, EVENT_HASH_FORMAT_MIGRATION];
const GENESIS = "0".repeat(64);
// Первая запись источника n1 прежнего формата — литерал карточки (shasum от канонической строки).
const LEGACY_HASH = "4dbc533535f5db7cd42a7a23f62607ae6bf8a2c5591bacbae4c578238669f139";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs: typeof BEFORE) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
const insertLegacy = (): void => {
  st.port.run(
    "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, prev_hash, hash, actor_json, action, correlation_id, command_id, entity_refs_json, result, payload_json, created_at, updated_at, created_by) " +
      "VALUES ('e1', 'n1', 1, 1000, 1000, 'observed', ?, ?, '{\"id\":\"owner\",\"kind\":\"user\"}', 'task.create', 'k1', 'c1', '[{\"id\":\"t1\",\"rev\":1,\"type\":\"task\"}]', 'ok', '{\"title\":\"A\"}', 1000, 1000, 'owner')",
    [GENESIS, LEGACY_HASH],
  );
};
const eventRows = () => st.port.all<Record<string, unknown>>("SELECT * FROM event ORDER BY seq");

describe("0012: формат хэша события", () => {
  it("логический номер 0012, версия 9, группа additive", () => {
    expect([EVENT_HASH_FORMAT_MIGRATION.logical, EVENT_HASH_FORMAT_MIGRATION.version, EVENT_HASH_FORMAT_MIGRATION.group]).toEqual(["0012", 9, "additive"]);
  });

  it("на наполненной базе: прежние строки получают формат 1, содержимое и хэши дословно прежние", () => {
    expect(migrate(BEFORE).ok).toBe(true);
    insertLegacy();
    const before = eventRows();
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 9 } });
    expect(eventRows()).toStrictEqual([{ ...before[0], hash_format: 1 }]);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
  });

  it("база открывается повторно, запреты правки и удаления на месте", () => {
    expect(migrate(WITH).ok).toBe(true);
    insertLegacy();
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 9 } });
    expect(() => st.port.run("UPDATE event SET reason = 'x'")).toThrow("event is append-only");
    expect(() => st.port.run("DELETE FROM event")).toThrow("event is append-only");
  });

  it("колонка обязательная, по умолчанию 1, перечня значений в схеме нет", () => {
    expect(migrate(WITH).ok).toBe(true);
    const column = st.port.all<{ name: string; type: string; notnull: number; dflt_value: string | null }>("PRAGMA table_info(event)").find((c) => c.name === "hash_format");
    expect(column).toMatchObject({ type: "INTEGER", notnull: 1, dflt_value: "1" });
    insertLegacy();
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET hash_format = 7");
    expect(st.port.get("SELECT hash_format FROM event")).toEqual({ hash_format: 7 });
    expect(() => st.port.run("UPDATE event SET hash_format = NULL")).toThrow("NOT NULL constraint failed: event.hash_format");
  });
});
