import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { createLocalStore, localMigrations } from "../src/adapters/bb/local-store.ts";
import type { Chat, Message } from "../src/core/demo.ts";

const key = Buffer.alloc(32, 7).toString("base64");
function setup() {
  const db = new Database(":memory:");
  for (const migration of localMigrations) db.exec(migration);
  const store = createLocalStore(db, key);
  return { db, store, local: store.account("17") };
}
const row = (id: string, text = "Local fixture", forumTopicId?: number): Message =>
  ({ id, text, author: "Fixture", time: "09:00", forumTopicId });
const chat: Chat = { id: "-7", name: "Local title", initials: "L", color: "#123456", subtitle: "Group", messages: [row("93")] };

test("reopens a sealed list and page for the right account without restoring a draft or leaking topics", () => {
  const { db, local, store } = setup();
  try {
    local.saveList("main", [chat]);
    local.savePage("-7", undefined, undefined, { messages: [row("92"), row("93")], before: "92", readInbox: 92, unreadCount: 1, openAt: "93" });
    local.savePage("-7", 8, undefined, { messages: [row("97", "Topic fixture", 8)], before: "97" });
    const reopened = createLocalStore(db, key).account("17");
    expect(reopened.list("main")?.chats).toEqual([chat]);
    expect(reopened.list("archive")).toBeNull();
    expect(reopened.page("-7")).toMatchObject({ messages: [{ id: "92" }, { id: "93" }], before: "92", openAt: "93" });
    expect(reopened.page("-7", undefined, 8)?.messages).toEqual([row("97", "Topic fixture", 8)]);
    expect(reopened.page("-7", undefined, 9)).toBeNull();
    expect(reopened.page("7")).toBeNull();
    expect(store.account("18").page("-7")).toBeNull();
    expect(store.account("18").list("main")).toBeNull();
    expect(db.serialize().toString("utf8")).not.toMatch(/Local title|Local fixture|Topic fixture/);
    const wrongKey = createLocalStore(db, Buffer.alloc(32, 4).toString("base64")).account("17");
    expect(wrongKey.list("main")).toBeNull();
    expect(wrongKey.page("-7")).toBeNull();
  } finally { db.close(); }
});

test("keeps a bounded tail, never serves a stale list preview after removal, edits in place", () => {
  const { db, local } = setup();
  try {
    local.saveList("main", [chat]);
    local.savePage("-7", undefined, undefined, { messages: [row("92"), row("93")], before: "92" });
    local.replace("-7", [row("92", "Changed")]);
    const old = db.prepare("SELECT snapshot FROM telegram_local_lists").pluck().get();
    local.remove("-7", [93]);
    expect(db.prepare("SELECT snapshot FROM telegram_local_lists").pluck().get()).not.toEqual(old);
    expect(local.page("-7")?.messages).toEqual([row("92", "Changed")]);
    expect(local.list("main")?.chats[0]?.messages).toEqual([]);
    local.savePage("-8", undefined, undefined, { messages: Array.from({ length: 205 }, (_, i) => row(String(i + 1))), before: "1" });
    expect(local.summary().cacheMessages).toBe(201);
    local.limits({ cacheMb: 1 });
    local.savePage("-9", undefined, undefined, { messages: Array.from({ length: 48 }, (_, i) => row(String(i + 1), "x".repeat(28000))), before: "1" });
    expect(local.summary().cacheBytes).toBeLessThanOrEqual(1048576);
  } finally { db.close(); }
});

test("archive cursor and rows commit atomically, frozen history survives eviction, deletion is scoped", () => {
  const { db, local, store } = setup();
  try {
    local.configure("-7", "Local title", true, false);
    local.commit("-7", 0, 91, [row("91"), row("92"), row("93")]);
    local.commit("-7", 91, 90, [row("90"), row("91")]);
    expect(local.archive("-7")).toMatchObject({ cursor: 90, newest: 93, enabled: true });
    expect(local.summary().archives[0]).toMatchObject({ name: "Local title", messages: 4 });
    expect(() => local.commit("-7", 91, 89, [row("89")])).toThrow();
    db.exec("CREATE TRIGGER full_disk BEFORE INSERT ON telegram_local_messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => local.commit("-7", 90, 88, [row("88")])).toThrow("disk full");
    db.exec("DROP TRIGGER full_disk");
    expect(local.archive("-7")?.cursor).toBe(90);
    local.commit("-7", 90, null, []);
    local.configure("-7", "Local title", false, false);
    local.savePage("-7", undefined, undefined, { messages: [row("93", "Updated"), row("94")], before: "93" });
    local.clearCache();
    expect(local.page("-7")?.messages.map(m => m.id)).toEqual(["90","91","92","93"]);
    expect(local.page("-7", "92")?.messages.map(m => m.id)).toEqual(["90","91"]);
    expect(local.page("-7")?.messages.at(-1)?.text).toBe("Updated");
    expect(local.summary().cacheMessages).toBe(0);
    store.account("18").saveList("main", [chat]);
    local.drop("-7");
    expect(local.page("-7")).toBeNull();
    expect(local.summary().archives).toEqual([]);
    expect(store.account("18").list("main")?.chats).toEqual([chat]);
  } finally { db.close(); }
});

test("rejects cross-topic and ephemeral views and never returns corrupt data", () => {
  const { db, local } = setup();
  try {
    local.savePage("-7", 3, undefined, { messages: [row("1","Wrong topic",4), { ...row("2","A",3), retained: "deleted" },
      { ...row("3","B",3), oneView: "photo" }, { ...row("4","C",3), pendingDelivery: true }, row("5","D",3)], before: "1" });
    expect(local.page("-7", undefined, 3)?.messages.map(m => m.text)).toEqual(["D"]);
    db.exec("UPDATE telegram_local_messages SET snapshot = zeroblob(55)");
    expect(local.page("-7", undefined, 3)).toBeNull();
    local.purge();
    expect(local.summary().cacheMessages).toBe(0);
  } finally { db.close(); }
});

test("eviction removes old chat buckets first and never archives a not-yet-verified message", () => {
  const { db, local } = setup();
  try {
    local.configure("-7", "Group", true, false);
    local.commit("-7", 0, 3, [row("3")]);
    local.savePage("-7", undefined, undefined, { messages: [row("4", "a".repeat(610000))], before: "4" });
    local.savePage("-8", undefined, undefined, { messages: [row("9", "b".repeat(610000))], before: "9" });
    local.limits({ cacheMb: 1 });
    expect(local.summary().cacheMessages).toBe(1);
    expect(local.page("-7")?.messages.map(m => m.id)).toEqual(["3"]);
    expect(local.page("-8")?.messages.map(m => m.id)).toEqual(["9"]);
    expect(local.summary().archives[0]?.messages).toBe(1);
    local.savePage("-7", undefined, "3", { messages: [row("2")], before: "2" });
    local.savePage("-7", undefined, undefined, { messages: [row("7")], before: "7" });
    expect(local.page("-7", "7")).toBeNull();
  } finally { db.close(); }
});

test("usage tracks promotion, partially applied edits, removals and rollback in the same transaction", () => {
  const { db, local } = setup();
  try {
    local.configure("-7","Group",true,true);
    const photo = { ...row("1"), hasPhoto: true };
    local.savePage("-7",undefined,undefined,{ messages:[photo,row("2")], before:"1" });
    local.commit("-7",0,1,[photo]);
    expect(local.summary().cacheMessages).toBe(1);
    expect(local.summary().archives[0]).toMatchObject({ messages:1, mediaPending:1, mediaBytes:0, mediaBlocked:0 });
    local.mediaResult("-7",1,1000);
    expect(local.mediaLeft()).toBe(536869912);
    const previous = local.summary();
    expect(() => db.transaction(() => {
      local.edited("-7",1);
      local.remove("-7",[2]);
      throw new Error("rollback");
    })()).toThrow("rollback");
    expect(local.summary()).toEqual(previous);
    local.edited("-7",1);
    expect(local.summary().archives[0]).toMatchObject({ messages:0, bytes:0, mediaBytes:0, mediaPending:0 });
    local.reconcile("-7",[photo],[]);
    local.mediaResult("-7",1,-2);
    expect(local.summary().archives[0]).toMatchObject({ messages:1, mediaPending:0, mediaBlocked:1 });
    local.remove("-7",[1,2]);
    local.clearCache();
    expect(local.summary()).toMatchObject({ cacheBytes:0, cacheMessages:0, archives:[{ messages:0, bytes:0, mediaBlocked:0 }] });
  } finally { db.close(); }
});

test("archived ranges expose a confirmed end, stop at gaps and never bridge to a disjoint newest page", () => {
  const { db, local } = setup();
  try {
    local.configure("-7","Group",true,false);
    local.commit("-7",0,6,[row("8"),row("6")]);
    expect(local.page("-7")?.before).toBe("6");
    expect(local.page("-7","6")).toBeNull();
    local.commit("-7",6,1,[row("4"),row("1")]);
    local.commit("-7",1,null,[]);
    expect(local.page("-7","6")).toMatchObject({before:null,messages:[{id:"1"},{id:"4"}]});
    local.savePage("-7",undefined,undefined,{ messages: [row("45"),row("50")],before:"45" });
    expect(local.page("-7","45")).toBeNull();
    expect(local.page("-7")?.messages.map(m=>m.id)).toEqual(["45","50"]);
  } finally { db.close(); }
});

test("removing the final row of a cached page falls back to the remaining archive without crossing gaps", () => {
  const { db, local } = setup();
  try {
    local.configure("-7", "Group", true, false);
    local.commit("-7", 0, 6, [row("8"), row("7"), row("6")]);
    local.savePage("-7", undefined, undefined, { messages: [row("8")], before: "8" });
    local.remove("-7", [8]);
    expect(local.page("-7")).toMatchObject({ messages: [{ id: "6" }, { id: "7" }], before: "6" });
    expect(local.page("-7", "6")).toBeNull();
    expect(local.page("-7", undefined, 12)).toBeNull();
  } finally { db.close(); }
});

test("rechecking a list preview keeps a verified message and applies edits to every list", () => {
  const { db, local } = setup();
  try {
    local.configure("-7", "Group", true, false);
    local.commit("-7", 0, null, [row("93")]);
    local.saveList("main", [chat]);
    local.saveList(12, [chat]);
    local.reconcile("-7", [row("93")], []);
    expect(local.list("main")?.chats[0]?.messages).toEqual([row("93")]);
    local.reconcile("-7", [row("93", "Updated preview")], []);
    expect(local.list("main")?.chats[0]?.messages[0]?.text).toBe("Updated preview");
    expect(local.list(12)?.chats[0]?.messages[0]?.text).toBe("Updated preview");
    local.reconcile("-7", [], [93]);
    expect(local.list(12)?.chats[0]?.messages).toEqual([]);
  } finally { db.close(); }
});
