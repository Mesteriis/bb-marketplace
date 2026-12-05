import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { createCommentDraftStore } from "./comment-draft-store.ts";
import { MIGRATIONS } from "./sqlite-store.ts";

function makeStore() {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  return createCommentDraftStore(db);
}

const draft = { id: "d1", taskId: "t1", body: "hello", state: "pending" as const, remoteId: null, createdAtIso: "2026-12-01T09:00:00.000Z", submittedAtIso: null, hash: "a".repeat(64), threadId: "th1" };

it("round-trips a draft and lists by task in creation order", () => {
  const store = makeStore();
  store.saveDraft(draft);
  store.saveDraft({ ...draft, id: "d2", body: "second" });
  store.saveDraft({ ...draft, id: "other", taskId: "t2" });
  expect(store.getDraft("d1")).toEqual(draft);
  expect(store.listDraftsByTask("t1").map((entry) => entry.id)).toEqual(["d1", "d2"]);
  expect(store.getDraft("nope")).toBeNull();
});

it("claims once, finishes as submitted with the remote id, and refuses a second claim", () => {
  const store = makeStore();
  store.saveDraft(draft);
  expect(store.claimDraft("d1")).toBe(true);
  expect(store.claimDraft("d1")).toBe(false);
  store.finishDraft("d1", "submitted", "900", "2026-12-01T09:05:00.000Z");
  expect(store.getDraft("d1")).toMatchObject({ state: "submitted", remoteId: "900", submittedAtIso: "2026-12-01T09:05:00.000Z" });
  expect(store.claimDraft("d1")).toBe(false);
});

it("a failed draft can be claimed again, an unknown one cannot", () => {
  const store = makeStore();
  store.saveDraft(draft);
  store.claimDraft("d1");
  store.finishDraft("d1", "failed", null, "x");
  expect(store.claimDraft("d1")).toBe(true);
  store.finishDraft("d1", "unknown", null, "x");
  expect(store.claimDraft("d1")).toBe(false);
});

it("a restart turns an in-flight claim into unknown", () => {
  const store = makeStore();
  store.saveDraft(draft);
  store.claimDraft("d1");
  expect(store.recoverSubmittingDrafts()).toBe(1);
  expect(store.getDraft("d1")!.state).toBe("unknown");
  expect(store.recoverSubmittingDrafts()).toBe(0);
});

it("deletes a draft", () => {
  const store = makeStore();
  store.saveDraft(draft);
  store.deleteDraft("d1");
  expect(store.getDraft("d1")).toBeNull();
});

it("derives the content hash for a draft saved before hashes existed", () => {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  db.prepare("INSERT INTO comment_drafts (id, task_id, body, state, remote_id, created_at, submitted_at) VALUES ('old', 't1', 'hello', 'pending', NULL, 'x', NULL)").run();
  const old = createCommentDraftStore(db).getDraft("old")!;
  expect(old.hash).toBe(createHash("sha256").update(JSON.stringify({ taskId: "t1", body: "hello" })).digest("hex"));
  expect(old.threadId).toBeNull();
});

