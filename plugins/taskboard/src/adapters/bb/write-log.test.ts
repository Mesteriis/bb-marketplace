import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATIONS } from "./sqlite-store.ts";
import { createWriteLog } from "./write-log.ts";

const entry = { id: "e1", atIso: "2026-12-01T09:00:00.000Z", taskId: "t1", kind: "jira_comment" as const, draftId: "d1", contentHash: "b".repeat(64), length: 12, outcome: "submitted" as const, path: "form" as const, remoteId: "900" };

it("appends entries and lists them per task in order", () => {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  const log = createWriteLog(db);
  log.add(entry);
  log.add({ ...entry, id: "e2", atIso: "2026-12-01T10:00:00.000Z", outcome: "unknown", remoteId: null });
  log.add({ ...entry, id: "e3", taskId: "t2" });
  expect(log.listByTask("t1")).toEqual([entry, { ...entry, id: "e2", atIso: "2026-12-01T10:00:00.000Z", outcome: "unknown", remoteId: null }]);
  expect(log.listByTask("none")).toEqual([]);
});

it("has no column that could hold the text of a write", () => {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  const columns = (db.prepare("PRAGMA table_info(write_log)").all() as Array<{ name: string }>).map((column) => column.name);
  expect(columns).toEqual(["id", "at", "task_id", "kind", "draft_id", "content_hash", "length", "outcome", "path", "remote_id"]);
});
