import { afterEach, expect, test, vi } from "vitest";
import { storageCommand } from "../src/core/local-storage.ts";
import { TdError, type TdObject } from "../src/adapters/bb/tdjson.ts";
import { fixtureMessage, harness } from "./local-history-fixture.ts";

afterEach(() => vi.useRealTimers());
const enable = { action: "configure", id: "42", enabled: true, media: false } as const;
const resume = { action: "limits", paused: false, cacheMb: 16, mediaMb: 8 } as const;
const tick = (ms = 12000) => vi.advanceTimersByTimeAsync(ms);
const start = async () => {
  vi.useFakeTimers();
  return harness();
};

test("an archive follows short pages and an inclusive anchor, is readable after restart, then checks missed edits and deletions", async () => {
  const { db, session, data, connect, calls, local } = await start();
  try {
    data.messages = [fixtureMessage(8), fixtureMessage(6), fixtureMessage(2), fixtureMessage(1)];
    const anchors: number[] = [];
    data.respond = q => {
      if (q["@type"] !== "getChatHistory") return;
      const before = Number(q.from_message_id);
      anchors.push(before);
      const messages = data.messages.filter(m => !before || m.id <= before).slice(0,2);
      return { "@type": "messages", messages };
    };
    expect((await session.configureStorage(enable)).archives[0]?.state).toBe("partial");
    await tick();
    expect(anchors.slice(0,3)).toEqual([0,6,2]);
    expect((await session.storageStatus()).archives[0]).toMatchObject({ messages: 4, state: "complete", enabled: true });
    expect(local.page("42")?.messages.map(m => m.id)).toEqual(["1","2","6","8"]);
    expect(calls).not.toContain("viewMessages");
    expect(calls).not.toContain("openMessageContent");
    await session.close();
    data.messages = [fixtureMessage(12), fixtureMessage(11), fixtureMessage(10), fixtureMessage(8),
      fixtureMessage(6, { content: { "@type": "messageText", text: { "@type": "formattedText", text: "Edited", entities: [] } } }), fixtureMessage(1)];
    const next = await connect();
    try {
      expect((await next.localHistory("42"))?.messages).toHaveLength(4);
      await tick();
      expect((await next.localHistory("42"))?.messages.map(m => m.text))
        .toEqual(["Fixture 1","Edited","Fixture 8","Fixture 10","Fixture 11","Fixture 12"]);
      expect((await next.storageStatus()).archives[0]?.state).toBe("complete");
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("pause, retry-after and a restart preserve committed progress and never accept a repeating page as the end", async () => {
  const { db, session, data, connect, local } = await start();
  try {
    let calls = 0;
    data.respond = q => {
      if (q["@type"] !== "getChatHistory") return;
      calls++;
      if (q.from_message_id) throw new TdError(429, "Too Many Requests: retry after 50");
      return { "@type": "messages", messages: data.messages };
    };
    await session.configureStorage(enable);
    await tick(5000);
    expect(calls).toBe(2);
    expect(local.archive("42")?.cursor).toBe(7);
    expect((await session.storageStatus()).archives[0]?.state).toBe("waiting");
    await session.configureStorage({ ...resume, paused: true });
    await tick(65000);
    expect(calls).toBe(2);
    await session.close();
    const next = await connect();
    try {
      await tick();
      expect(calls).toBe(2);
      data.respond = q => q["@type"] === "getChatHistory" ? { "@type": "messages", messages: data.messages } : undefined;
      await next.configureStorage(resume);
      await tick(5000);
      expect(local.archive("42")?.cursor).toBe(7);
      expect((await next.storageStatus()).archives[0]?.state).not.toBe("complete");
      data.messages = [fixtureMessage(8),fixtureMessage(7),fixtureMessage(3)];
      data.respond = undefined;
      await tick(120000);
      expect(local.page("42")?.messages.map(m => m.id)).toEqual(["3","7","8"]);
      expect((await next.storageStatus()).archives[0]?.state).toBe("complete");
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("disable during a pending page discards late writes and leaves the archive intact until confirmed removal", async () => {
  const { db, session, data, local } = await start();
  try {
    let release!: (v: TdObject) => void;
    const pending = new Promise<TdObject>(r => { release = r; });
    data.respond = q => q["@type"] === "getChatHistory" && q.from_message_id ? pending : undefined;
    await session.configureStorage(enable);
    await tick(5000);
    expect(local.archive("42")?.cursor).toBe(7);
    await session.configureStorage({ ...enable, enabled: false });
    release({ "@type": "messages", messages: [fixtureMessage(5)] });
    await tick();
    await session.configureStorage({ action: "clearCache" });
    expect(local.page("42")?.messages.map(m => m.id)).toEqual(["7","8"]);
    expect(storageCommand.safeParse({ action: "remove", id: "42" }).success).toBe(false);
    await session.configureStorage({ action: "remove", id: "42", confirmed: true });
    expect(local.page("42")).toBeNull();
    expect((await session.storageStatus()).archives).toEqual([]);
  } finally { await session.close(); db.close(); }
});

test("live arrivals, edits, deletes and revocation also update a closed dialog without leaking excluded messages", async () => {
  const { db, session, data, update, local } = await start();
  try {
    data.messages.push(fixtureMessage(6, { ttl: 30 }), fixtureMessage(5, { can_be_saved: false }));
    await session.configureStorage(enable);
    await tick();
    expect(local.summary().archives[0]?.messages).toBe(2);
    data.messages.unshift(fixtureMessage(12));
    update({ "@type": "updateNewMessage", message: data.messages[0] });
    await tick();
    expect(local.page("42")?.messages.at(-1)?.id).toBe("12");
    data.messages[1] = fixtureMessage(8, { content: { "@type": "messageText", text: { "@type": "formattedText", text: "Updated", entities: [] } } });
    update({ "@type": "updateMessageContent", chat_id: 42, message_id: 8 });
    await tick();
    expect(local.page("42")?.messages.map(m => m.text)).toEqual(["Fixture 7","Updated","Fixture 12"]);
    update({ "@type": "updateDeleteMessages", chat_id: 42, message_ids: [8], is_permanent: true, from_cache: false });
    await tick();
    expect(local.page("42")?.messages.map(m => m.id)).toEqual(["7","12"]);
    data.protected = true;
    update({ "@type": "updateChatHasProtectedContent", chat_id: 42, has_protected_content: true });
    await tick();
    expect(local.archive("42")).toBeUndefined();
    await expect(session.configureStorage(enable)).rejects.toThrow();
  } finally { await session.close(); db.close(); }
});

test("the optional media queue checks saving rights and available budget, then downloads eligible files at minimum priority", async () => {
  const { db, session, data } = await start();
  try {
    data.messages = [8,7,6].map(id => fixtureMessage(id, { content: { "@type": "messageDocument", document: {
      "@type": "document", file_name: "sample.pdf", mime_type: "application/pdf", document: { "@type": "file", id, size: 400 } } } }));
    const downloads: number[] = [];
    data.respond = q => {
      if (q["@type"] === "getMessageProperties") return { "@type": "messageProperties", can_be_saved: q.message_id !== 7 };
      if (q["@type"] === "getFile") return { "@type": "file", id: q.file_id, size: q.file_id === 6 ? 15000000 : 400,
        local: { "@type": "localFile", can_be_downloaded: true, is_downloading_completed: false } };
      if (q["@type"] === "downloadFile") {
        downloads.push(Number(q.file_id), Number(q.priority));
        return { "@type": "file", id: q.file_id, size: 400, local: { "@type": "localFile", is_downloading_completed: true } };
      }
    };
    await session.configureStorage(resume);
    await session.configureStorage(enable);
    await tick();
    expect(downloads).toEqual([]);
    await session.configureStorage({ ...enable, media: true });
    await tick();
    expect(downloads).toEqual([8,1]);
    expect((await session.storageStatus()).archives[0]).toMatchObject({ mediaBytes: 400, mediaBlocked: 2, mediaPending: 0 });
  } finally { await session.close(); db.close(); }
});

test("foreground work keeps archive requests off the critical path even when a history response is slow", async () => {
  const { db, session, data, calls } = await start();
  try {
    await session.configureStorage(enable);
    let resolve!: (value: TdObject) => void;
    const pending = new Promise<TdObject>(r => { resolve = r; });
    data.respond = q => q["@type"] === "getChatHistory" ? pending : undefined;
    const visible = session.history("42");
    await tick(3500);
    expect(calls.filter(type => type === "getChatHistory")).toHaveLength(1);
    data.respond = undefined;
    resolve({ "@type": "messages", messages: data.messages });
    await visible;
    await tick();
    expect((await session.storageStatus()).archives[0]?.state).toBe("complete");
  } finally { await session.close(); db.close(); }
});

test("a stopped archive tracks edits but never adds new messages or downloads more files", async () => {
  const { db, session, data, update, local } = await start();
  try {
    await session.configureStorage(enable);
    await tick();
    await session.configureStorage({ ...enable, enabled: false });
    await tick();
    data.messages[0] = fixtureMessage(8, { content: { "@type": "messageText", text: { "@type": "formattedText", text: "Modified", entities: [] } } });
    update({ "@type": "updateMessageEdited", chat_id: 42, message_id: 8 });
    data.messages.unshift(fixtureMessage(13));
    update({ "@type": "updateNewMessage", message: data.messages[0] });
    await tick();
    expect(local.page("42")?.messages.map(m => m.text)).toEqual(["Fixture 7","Modified"]);
    expect(local.archive("42")?.enabled).toBe(false);
  } finally { await session.close(); db.close(); }
});

test("a denied retry and a malformed foreign page cannot move the cursor or mark the archive complete", async () => {
  const { db, session, data, local } = await start();
  try {
    data.respond = q => q["@type"] === "getChatHistory"
      ? { "@type": "messages", messages: [fixtureMessage(8), fixtureMessage(7, { chat_id: 44 })] } : undefined;
    await session.configureStorage(enable);
    await tick();
    expect(local.archive("42")?.cursor).toBe(0);
    expect((await session.storageStatus()).archives[0]).toMatchObject({ state: "waiting", messages: 0 });
    expect(local.page("42")).toBeNull();
    expect(local.page("44")).toBeNull();
  } finally { await session.close(); db.close(); }
});

test("a hard limit from Telegram is respected for the entire account and no repeated scan happens while paused", async () => {
  const { db, session, data, calls } = await start();
  try {
    data.respond = q => {
      if (q["@type"] === "getChatHistory") throw new TdError(429, "Too Many Requests: retry after 75");
      return undefined;
    };
    await session.configureStorage(enable);
    await tick(1000);
    await session.configureStorage({ ...enable, id: "43" });
    await tick(68000);
    expect(calls.filter(q => q === "getChatHistory")).toHaveLength(1);
    await tick(12000);
    expect(calls.filter(q => q === "getChatHistory")).toHaveLength(2);
  } finally { await session.close(); db.close(); }
});

test("an interrupted edit of a frozen archive hides the old text and survives a restart", async () => {
  const { db, session, data, update, connect, local } = await start();
  try {
    await session.configureStorage(enable);
    await tick();
    await session.configureStorage({ ...enable, enabled: false });
    await tick();
    data.messages[0] = fixtureMessage(8, { content: { "@type": "messageText", text: { "@type": "formattedText", text: "Repaired", entities: [] } } });
    update({ "@type": "updateMessageContent", chat_id: 42, message_id: 8 });
    await tick(1);
    expect(local.page("42")?.messages.map(m => m.id)).toEqual(["7"]);
    await session.close();
    const next = await connect();
    try {
      await tick();
      expect(local.page("42")?.messages.map(m => m.text)).toEqual(["Fixture 7","Repaired"]);
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("an arrival during catch-up triggers a second pass instead of losing the newer head", async () => {
  const { db, session, data, update, local } = await start();
  try {
    await session.configureStorage(enable);
    await tick();
    let release!: (v: TdObject) => void;
    const pending = new Promise<TdObject>(r => { release = r; });
    data.respond = q => q["@type"] === "getChatHistory" ? pending : undefined;
    data.messages.unshift(fixtureMessage(10));
    update({ "@type": "updateNewMessage", message: data.messages[0] });
    await tick(1000);
    const stale = [...data.messages];
    data.messages.unshift(fixtureMessage(11));
    update({ "@type": "updateNewMessage", message: data.messages[0] });
    data.respond = undefined;
    release({ "@type": "messages", messages: stale });
    await tick();
    expect(local.page("42")?.messages.map(m => m.id)).toEqual(["7","8","10","11"]);
  } finally { await session.close(); db.close(); }
});

test("a reconnect refreshes the head before scanning a large archive", async () => {
  const { db, session, data, update, calls } = await start();
  try {
    data.messages = Array.from({ length: 240 }, (_, i) => fixtureMessage(240 - i));
    await session.configureStorage(enable);
    await tick();
    calls.length = 0;
    update({ "@type": "updateConnectionState", state: { "@type": "connectionStateReady" } });
    await tick(600);
    expect(calls).toContain("getChatHistory");
    expect(calls).not.toContain("getMessages");
  } finally { await session.close(); db.close(); }
});

test("enabling media before the first page makes a single pass and advances the backfill cursor", async () => {
  const { db, session, data, local } = await start();
  try {
    data.messages = Array.from({ length: 170 }, (_, i) => fixtureMessage(170-i));
    await session.configureStorage(enable);
    await session.configureStorage({ ...enable, media: true });
    await tick(550);
    expect(local.archive("42")).toMatchObject({ newest:170, cursor:121 });
    await tick();
    expect((await session.storageStatus()).archives[0]).toMatchObject({ state:"complete", messages:170 });
  } finally { await session.close(); db.close(); }
});

test("modern messages require save permission, temporary failures keep the cursor unchanged", async () => {
  const { db, session, data, local } = await start();
  try {
    data.messages = [fixtureMessage(8,{can_be_saved:undefined}),fixtureMessage(7,{can_be_saved:undefined}),fixtureMessage(1)];
    let offline = true;
    data.respond = q => {
      if (q["@type"] !== "getMessageProperties") return;
      if (offline) throw new Error("offline");
      return { "@type":"messageProperties", can_be_saved:q.message_id === 7 };
    };
    await session.configureStorage(enable);
    await tick(2000);
    expect(local.archive("42")?.cursor).toBe(0);
    expect(local.page("42")).toBeNull();
    offline = false;
    await tick();
    expect(local.page("42")?.messages.map(m=>m.id)).toEqual(["1","7"]);
    expect((await session.storageStatus()).archives[0]?.state).toBe("complete");
  } finally { await session.close(); db.close(); }
});

test("an empty archive picks up the first message after reconnect", async () => {
  const { db, session, connect, data, local } = await start();
  try {
    data.messages = [];
    await session.configureStorage(enable);
    await tick();
    await session.close();
    data.messages = [fixtureMessage(10)];
    const next = await connect();
    try {
      await tick();
      expect(local.page("42")?.messages.map(m=>m.id)).toEqual(["10"]);
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("media cleanup checks which files remain without silently refilling the cleared cache", async () => {
  const { db, session, data, calls } = await start();
  try {
    data.messages = [fixtureMessage(8,{ content: { "@type":"messageDocument", document: { "@type":"document",
      file_name:"fixture.pdf", mime_type:"application/pdf", document: { "@type":"file", id:8, size:400 } } } })];
    data.respond = q => {
      if (q["@type"] === "getMessageProperties") return { "@type":"messageProperties", can_be_saved:true };
      if (q["@type"] === "getFile" || q["@type"] === "downloadFile") return { "@type":"file", id:8, size:400,
        local:{ "@type":"localFile", can_be_downloaded:true, is_downloading_completed:q["@type"] === "downloadFile" } };
      if (q["@type"] === "getStorageStatistics" || q["@type"] === "optimizeStorage") return { "@type":"storageStatistics", size:0 };
      if (q["@type"] === "searchFileDownloads") return { "@type":"foundFileDownloads",
        total_counts:{ "@type":"downloadedFileCounts", active_count:0, paused_count:0, completed_count:0 } };
    };
    await session.configureStorage({ ...enable, media:true });
    await tick();
    expect((await session.storageStatus()).archives[0]?.mediaBytes).toBe(400);
    await session.optimizeCache(0);
    await tick();
    expect(calls.filter(type => type === "downloadFile")).toHaveLength(1);
    expect((await session.storageStatus()).archives[0]).toMatchObject({mediaBytes:0,mediaPending:0,mediaBlocked:1});
  } finally { await session.close(); db.close(); }
});

test("cancelled background media download stops the TDLib transfer as well as the request", async () => {
  const { db, session, data, calls } = await start();
  try {
    data.messages = [fixtureMessage(1,{ content: { "@type":"messageDocument", document: { "@type":"document",
      file_name:"fixture.pdf", mime_type:"application/pdf", document: { "@type":"file", id:8, size:400 } } } })];
    data.respond = (q,signal) => {
      if (q["@type"] === "getMessageProperties") return { "@type":"messageProperties", can_be_saved:true };
      if (q["@type"] === "getFile") return { "@type":"file", id:8, size:400,
        local:{ "@type":"localFile", can_be_downloaded:true, is_downloading_completed:false } };
      if (q["@type"] === "downloadFile") return new Promise((_,reject) =>
        signal?.addEventListener("abort",()=>reject(new Error("aborted")),{ once:true }));
      if (q["@type"] === "cancelDownloadFile") return { "@type":"ok" };
    };
    await session.configureStorage({ ...enable, media:true });
    await tick(3000);
    expect(calls).toContain("downloadFile");
    await session.configureStorage({ ...resume, paused:true });
    await tick();
    expect(calls).toContain("cancelDownloadFile");
    expect((await session.storageStatus()).archives[0]?.mediaBytes).toBe(0);
  } finally { await session.close(); db.close(); }
});

test("a missing attachment does not starve the rest of the archive queue", async () => {
  const { db, session, data } = await start();
  try {
    data.messages = [8, 7].map(id => fixtureMessage(id, { content: { "@type": "messageDocument", document: {
      "@type": "document", file_name: "sample.pdf", mime_type: "application/pdf", document: { "@type": "file", id, size: 400 } } } }));
    const inspected: number[] = [];
    data.respond = q => {
      if (q["@type"] === "getMessageProperties") return { "@type": "messageProperties", can_be_saved: true };
      if (q["@type"] === "getFile") {
        inspected.push(Number(q.file_id));
        if (q.file_id === 8) throw new TdError(404);
        return { "@type": "file", id: 7, size: 400, local: { "@type": "localFile", is_downloading_completed: true } };
      }
    };
    await session.configureStorage({ ...enable, media: true });
    await tick();
    expect(inspected).toEqual([8, 7]);
    expect((await session.storageStatus()).archives[0]).toMatchObject({
      state: "complete", mediaPending: 0, mediaBytes: 400, mediaBlocked: 1,
    });
  } finally { await session.close(); db.close(); }
});

test("confirmed sign-out clears this account's archived and recent history and cancels outstanding work", async () => {
  const { db, session, data, update, local, calls } = await start();
  try {
    await session.chatPage("main", 0);
    await session.history("42");
    await session.configureStorage(enable);
    await tick(850);
    expect(local.summary().archives[0]?.messages).toBe(2);
    expect(local.list("main")?.chats[0]?.name).toBe("Test");
    data.respond = q => {
      if (q["@type"] !== "logOut") return;
      update({ "@type": "updateAuthorizationState", authorization_state: { "@type": "authorizationStateClosed" } });
      return { "@type": "ok" };
    };
    await session.signOut();
    calls.length = 0;
    await tick();
    expect(calls).toEqual([]);
    expect(local.summary()).toMatchObject({ archives: [], cacheMessages: 0, cacheBytes: 0 });
    expect(local.list("main")).toBeNull();
    expect(local.page("42")).toBeNull();
  } finally { await session.close(); db.close(); }
});
