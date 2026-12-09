import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { createMeetingStore } from "../../src/adapters/bb/meetings/store.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";

const at = (value: string) => Date.parse(value);
const upcoming = (key: string, startsAt: string, endsAt: string | null, meetingId: string | null = null) =>
  ({ key, title: `Синк ${key.slice(0, 5)}`, startsAt: at(startsAt), endsAt: endsAt === null ? null : at(endsAt), meetingId });

const healthy = { truncated: false, healthy: true, feeds: 2 };

function memory(): ImportDatabase & { close(): void } {
  const db = new DatabaseSync(":memory:");
  return {
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql) as unknown as ReturnType<ImportDatabase["prepare"]>,
    close: () => db.close(),
  };
}

test("событие, пропавшее из окна до начала, снято с календаря; закончившееся остаётся", t => {
  const db = memory();
  t.after(() => db.close());
  const store = createMeetingStore(db);
  const first = at("2026-11-05T09:00:00Z");
  store.snapshot([
    upcoming("uid-a#2026-11-05T09:30:00.000Z", "2026-11-05T09:30:00Z", "2026-11-05T10:00:00Z"),
    upcoming("uid-b#2026-11-05T15:00:00.000Z", "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z"),
    upcoming("gcal:c:ev_20261105T160000Z", "2026-11-05T16:00:00Z", null, "mtg-1"),
  ], first, healthy);
  store.snapshot([], at("2026-11-05T11:00:00Z"), healthy);
  assert.equal(store.event("uid-b#2026-11-05T15:00:00.000Z")?.removed, false);
  store.snapshot([], at("2026-11-05T12:00:00Z"), healthy);
  assert.deepEqual(store.events(at("2026-11-01T00:00:00Z"), at("2026-12-01T00:00:00Z")).map(row => [row.key, row.series, row.removed, row.meetingId]), [
    ["uid-a#2026-11-05T09:30:00.000Z", "uid-a", false, null],
    ["uid-b#2026-11-05T15:00:00.000Z", "uid-b", true, null],
    ["gcal:c:ev_20261105T160000Z", "gcal:c:ev", true, "mtg-1"],
  ]);
  store.snapshot([upcoming("uid-b#2026-11-05T15:00:00.000Z", "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")],
    at("2026-11-05T13:00:00Z"), healthy);
  assert.equal(store.event("uid-b#2026-11-05T15:00:00.000Z")?.removed, false);
});

test("усечённый ответ Meetings не снимает события за пределами последнего показанного", t => {
  const db = memory();
  t.after(() => db.close());
  const store = createMeetingStore(db);
  store.snapshot([
    upcoming("uid-a#1", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z"),
    upcoming("uid-b#1", "2026-11-05T14:00:00Z", "2026-11-05T14:30:00Z"),
  ], at("2026-11-05T09:00:00Z"), healthy);
  for (const minute of ["30", "40"]) {
    store.snapshot([upcoming("uid-x#1", "2026-11-05T11:00:00Z", "2026-11-05T11:30:00Z")], at(`2026-11-05T09:${minute}:00Z`), { ...healthy, truncated: true });
  }
  assert.deepEqual([store.event("uid-a#1")?.removed, store.event("uid-b#1")?.removed], [true, false]);
});

test("таблицы встреч переживают резервную копию и восстановление", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const source: ImportDatabase = { exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const store = createMeetingStore(source);
  store.snapshot([upcoming("uid-a#2026-11-05T09:30:00.000Z", "2026-11-05T09:30:00Z", "2026-11-05T10:00:00Z", "mtg-1")],
    at("2026-11-05T09:00:00Z"), healthy);
  store.rememberRecording({ id: "mtg-2", eventKey: null, recordingStartedAt: at("2026-11-05T12:00:00Z"),
    endedAt: at("2026-11-05T12:10:00Z"), durationSec: 600 });
  store.bind({ scope: "series", subject: "uid-a", taskId: "ABC-1", projectId: "proj-abc", contractId: null });
  store.bind({ scope: "meeting", subject: "mtg-2", taskId: "ABC-2", projectId: "proj-abc", contractId: "contract-1" });
  store.skip("uid-a#2026-11-05T09:30:00.000Z", at("2026-11-06T09:00:00Z"));
  store.addTask("proj-abc", "ABC-7", "Созвоны команды");

  const snapshot = decode(capture(source, "2026-11-06T10:00:00Z", 5_000_000));
  const counts = preview(source, snapshot);
  assert.deepEqual([counts.ledger_meeting_events, counts.ledger_meeting_bindings, counts.ledger_meeting_skips,
    counts.ledger_meeting_tasks, counts.ledger_meeting_recordings, counts.ledger_meeting_claims], [1, 2, 1, 1, 1, 0]);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  assert.equal(initializeBackupProfile(source, fresh), false);
  await restore(fresh, snapshot);
  const restored = createMeetingStore(fresh as unknown as ImportDatabase);
  assert.deepEqual(restored.bindings(), [
    { scope: "meeting", subject: "mtg-2", taskId: "ABC-2", projectId: "proj-abc", contractId: "contract-1" },
    { scope: "series", subject: "uid-a", taskId: "ABC-1", projectId: "proj-abc", contractId: null },
  ]);
  assert.deepEqual(restored.skips(), ["uid-a#2026-11-05T09:30:00.000Z"]);
  assert.deepEqual(restored.tasks("proj-abc"), [{ key: "ABC-7", title: "Созвоны команды" }]);
  assert.deepEqual(restored.event("uid-a#2026-11-05T09:30:00.000Z"), {
    key: "uid-a#2026-11-05T09:30:00.000Z", series: "uid-a", title: "Синк uid-a", startsAt: at("2026-11-05T09:30:00Z"),
    endsAt: at("2026-11-05T10:00:00Z"), meetingId: "mtg-1", removed: false,
  });
  assert.equal(restored.recordingEvent("mtg-2"), null);
});

test("отметка о списании без записи времени встречи нарушает целостность снимка", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const source: ImportDatabase = { exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  createMeetingStore(source).claim(["mtg-9"], "missing-entry");
  assert.throws(() => capture(source, "2026-11-06T10:00:00Z", 5_000_000), /целостност/u);
});

test("сбой и ненастроенный календарь не снимают события; событие снимается после двух исправных снимков без него", t => {
  const db = memory();
  t.after(() => db.close());
  const store = createMeetingStore(db);
  const key = "uid-a#2026-11-05T15:00:00.000Z";
  store.snapshot([upcoming(key, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")], at("2026-11-05T09:00:00Z"), healthy);
  store.snapshot([], at("2026-11-05T10:00:00Z"), { ...healthy, healthy: false });
  store.snapshot([], at("2026-11-05T11:00:00Z"), healthy);
  store.snapshot([], at("2026-11-05T11:30:00Z"), { ...healthy, healthy: false });
  assert.equal(store.event(key)?.removed, false);
  store.snapshot([], at("2026-11-05T12:00:00Z"), healthy);
  assert.equal(store.event(key)?.removed, true);
  store.reinstate([key, "mtg-unknown"]);
  assert.equal(store.event(key)?.removed, false);
});

test("события пропавшей ленты не снимаются ни через один, ни через несколько снимков", t => {
  const db = memory();
  t.after(() => db.close());
  const store = createMeetingStore(db);
  const key = "uid-a#2026-11-05T15:00:00.000Z";
  store.snapshot([upcoming(key, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")], at("2026-11-05T09:00:00Z"), healthy);
  for (const hour of ["10", "11", "12", "13"]) store.snapshot([], at(`2026-11-05T${hour}:00:00Z`), { ...healthy, feeds: 1 });
  assert.equal(store.event(key)?.removed, false);
});

test("возврат владельцем действует только на снятые события; неснятый близнец снимается как обычно", t => {
  const db = memory();
  t.after(() => db.close());
  const store = createMeetingStore(db);
  const gone = "uid-a#2026-11-05T15:00:00.000Z";
  const twin = "gcal:c:tw_20261105T150000Z";
  store.snapshot([upcoming(gone, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z"), upcoming(twin, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")],
    at("2026-11-05T09:00:00Z"), healthy);
  store.snapshot([upcoming(twin, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")], at("2026-11-05T10:00:00Z"), healthy);
  store.snapshot([upcoming(twin, "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z")], at("2026-11-05T11:00:00Z"), healthy);
  assert.deepEqual([store.event(gone)?.removed, store.event(twin)?.removed], [true, false]);
  store.reinstate([gone, twin]);
  store.snapshot([], at("2026-11-05T12:00:00Z"), healthy);
  store.snapshot([], at("2026-11-05T13:00:00Z"), healthy);
  assert.deepEqual([store.event(gone)?.removed, store.event(twin)?.removed], [false, true]);
});
