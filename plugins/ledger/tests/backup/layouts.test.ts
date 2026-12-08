// A guard against a table added without its earlier layout: the snapshot's tables are groups in the order they shipped,
// and a copy made by any earlier release — every prefix of the groups, in particular all tables but the last group — must
// be a layout the code accepts. Structural: no group is named here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotAcceptedLayouts, snapshotGroups, snapshotTables } from "../../src/adapters/bb/backup/snapshot.ts";

test("Группы таблиц снимка дают ровно его таблицы, по порядку", () => {
  assert.deepEqual(snapshotGroups.flat(), [...snapshotTables]);
  assert.ok(snapshotGroups.every(group => group.length > 0));
});

test("Каждая прежняя раскладка (префикс групп) входит в допустимые — и «все таблицы, кроме последней группы»", () => {
  const accepted = new Set(snapshotAcceptedLayouts.map(layout => JSON.stringify(layout)));
  const missing = snapshotGroups.map((_, index) => snapshotGroups.slice(0, index + 1).flat())
    .filter(prefix => !accepted.has(JSON.stringify(prefix))).map(prefix => `${prefix.length}: …${prefix.at(-1)}`);
  assert.deepEqual(missing, []);
  assert.ok(accepted.has(JSON.stringify(snapshotGroups.slice(0, -1).flat())));
});
