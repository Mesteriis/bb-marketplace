import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openZenmoneyStore } from "../../src/adapters/bb/zenmoney/store.ts";

test("миграция: таблица решений без вида problem из 1ea2f603 принимает его, прежние строки целы", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`CREATE TABLE ledger_zenmoney_decisions (
    key TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('duplicate', 'changed', 'deleted')),
    body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  INSERT INTO ledger_zenmoney_decisions VALUES ('k1', 'deleted', '{"kind":"deleted","account":"a","id":"x"}', '2026-12-03T00:00:00.000Z');`);
  const db = { exec: (sql: string) => raw.exec(sql), prepare: (sql: string) => raw.prepare(sql) as never };
  openZenmoneyStore(db);
  openZenmoneyStore(db);
  raw.prepare("INSERT INTO ledger_zenmoney_decisions VALUES ('k2', 'problem', '{}', 'x')").run();
  assert.deepEqual(raw.prepare("SELECT key, kind FROM ledger_zenmoney_decisions ORDER BY key").all().map(row => [row.key, row.kind]),
    [["k1", "deleted"], ["k2", "problem"]]);
});
