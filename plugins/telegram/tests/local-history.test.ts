import { expect, test, vi } from "vitest";
import type { TdObject } from "../src/adapters/bb/tdjson.ts";
import { fixtureMessage, harness } from "./local-history-fixture.ts";

test("reopening the panel reads stored pages without fetching the chat list or history and separates accounts", async () => {
  const { db, session, connect, calls, data } = await harness();
  try {
    await session.chatPage("main", 0);
    await session.unreadHistory("42", undefined, undefined, true);
    await session.close();
    const next = await connect();
    try {
      calls.length = 0;
      expect((await next.localChatPage("main"))?.chats[0]?.name).toBe("Test");
      expect((await next.localHistory("42"))?.messages.map(m => m.text)).toEqual(["Fixture 7","Fixture 8"]);
      expect(calls).not.toContain("getChatHistory");
      expect(calls).not.toContain("getChats");
      expect(calls).not.toContain("viewMessages");
    } finally { await next.close(); }
    data.account = 19;
    const other = await connect();
    try {
      expect(await other.localHistory("42")).toBeNull();
      expect(await other.localChatPage("main")).toBeNull();
    } finally { await other.close(); }
  } finally { db.close(); }
});

test("persistent storage excludes protected, disappearing, pending and foreign rows, including list previews", async () => {
  const { db, session, data, update } = await harness();
  try {
    data.messages = [fixtureMessage(19, { can_be_saved: false }), fixtureMessage(18, { ttl: 30 }),
      fixtureMessage(17, { self_destruct_type: { "@type": "messageSelfDestructTypeImmediately" } }),
      fixtureMessage(16, { auto_delete_in: 30 }), fixtureMessage(15, { chat_id: 43 }),
      fixtureMessage(14, { has_protected_content: true }), fixtureMessage(13, { sending_state: { "@type": "messageSendingStatePending" } }),
      fixtureMessage(12)];
    await session.chatPage("main", 0);
    await session.history("42");
    expect((await session.localChatPage("main"))?.chats[0]?.messages).toEqual([]);
    expect((await session.localHistory("42"))?.messages.map(m => m.id)).toEqual(["12"]);
    update({ "@type": "updateChatHasProtectedContent", chat_id: 42, has_protected_content: true });
    expect(await session.localHistory("42")).toBeNull();
    data.protected = true;
    expect((await session.chatPage("main", 0)).chats[0]).toMatchObject({ historyRestricted: true });
    await session.history("42");
    expect(await session.localHistory("42")).toBeNull();
  } finally { await session.close(); db.close(); }
});

test("a late history response cannot resurrect a deletion, cache-only evictions are ignored", async () => {
  const { db, session, data, update } = await harness();
  try {
    await session.history("42");
    update({ "@type": "updateDeleteMessages", chat_id: 42, from_cache: true, message_ids: [7] });
    expect((await session.localHistory("42"))?.messages).toHaveLength(2);
    let start!: () => void;
    const started = new Promise<void>(r => { start = r; });
    let release!: (v: TdObject) => void;
    const gate = new Promise<TdObject>(r => { release = r; });
    data.respond = q => {
      if (q["@type"] === "getChatHistory" && !q.from_message_id) { start(); return gate; }
    };
    const pending = session.history("42");
    await started;
    update({ "@type": "updateDeleteMessages", chat_id: 42, from_cache: false, is_permanent: true, message_ids: [8] });
    release({ "@type": "messages", messages: data.messages });
    await pending;
    expect((await session.localHistory("42"))?.messages.map(m => m.id)).toEqual(["7"]);
  } finally { await session.close(); db.close(); }
});

test("a cache write failure leaves the live response usable", async () => {
  const { db, session } = await harness();
  try {
    db.exec("CREATE TRIGGER full_disk BEFORE INSERT ON telegram_local_messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await session.history("42")).messages.map(m => m.id)).toEqual(["7","8"]);
    expect(await session.localHistory("42")).toBeNull();
  } finally { await session.close(); db.close(); }
});

test("a different confirmed identity in the same transport invalidates all prior storage access", async () => {
  const { db, session, data, local } = await harness();
  try {
    await session.chatPage("main", 0);
    await session.history("42");
    expect(local.page("42")?.messages).toHaveLength(2);
    data.account = 19;
    expect(await session.accountId()).toBe("19");
    await expect(session.localHistory("42")).rejects.toThrow();
    await expect(session.localChatPage("main")).rejects.toThrow();
    await expect(session.configureStorage({ action: "clearCache" })).rejects.toThrow();
    expect(local.page("42")?.messages).toHaveLength(2);
  } finally { await session.close(); db.close(); }
});

test("when a TDLib message omits save rights, the live view does not wait and the disk copy requires explicit permission", async () => {
  const { db, session, data, local } = await harness();
  try {
    let release!: (v: TdObject) => void;
    const permission = new Promise<TdObject>(r => { release = r; });
    data.messages = [fixtureMessage(8,{can_be_saved:undefined}), fixtureMessage(7,{can_be_saved:undefined}),
      fixtureMessage(6,{has_protected_content_by_other_user:true}), fixtureMessage(5,{has_protected_content_by_current_user:true})];
    data.respond = q => q["@type"] === "getMessageProperties" ? q.message_id === 8 ? permission
      : { "@type":"messageProperties", can_be_saved:true } : undefined;
    await session.chatPage("main",0);
    expect((await session.history("42")).messages).toHaveLength(4);
    expect(local.list("main")?.chats[0]?.messages).toEqual([]);
    expect(local.page("42")).toBeNull();
    release({ "@type": "messageProperties", can_be_saved:true, has_protected_content_by_other_user:true });
    await vi.waitFor(() => expect(local.page("42")?.messages.map(m=>m.id)).toEqual(["7"]));
    expect(local.summary().cacheMessages).toBe(1);
  } finally { await session.close(); db.close(); }
});

test("clearing while save permissions are pending never writes the old response back", async () => {
  const { db, session, data, local, calls } = await harness();
  try {
    let release!: (v: TdObject) => void;
    const permission = new Promise<TdObject>(r => { release = r; });
    data.messages = [fixtureMessage(8,{can_be_saved:undefined})];
    data.respond = q => q["@type"] === "getMessageProperties" ? permission : undefined;
    await session.history("42");
    await vi.waitFor(() => expect(calls).toContain("getMessageProperties"));
    await session.configureStorage({ action: "clearCache" });
    release({ "@type": "messageProperties", can_be_saved:true });
    await new Promise(resolve => setTimeout(resolve,20));
    expect(local.page("42")).toBeNull();
  } finally { await session.close(); db.close(); }
});

test("clearing the cache invalidates a delayed chat list response", async () => {
  const { db, session, data, local } = await harness();
  try {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const requested = new Promise<void>(resolve => { started = resolve; });
    data.respond = q => {
      if (q["@type"] !== "getChats") return;
      started();
      return pending.then(() => ({ "@type":"chats", chat_ids: [42] }));
    };
    const list = session.chatPage("main", 0);
    await requested;
    await session.configureStorage({ action: "clearCache" });
    release();
    expect((await list).chats[0]?.name).toBe("Test");
    expect(local.list("main")).toBeNull();
    expect(local.summary().cacheBytes).toBe(0);
  } finally { await session.close(); db.close(); }
});
