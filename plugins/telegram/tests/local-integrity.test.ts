import { afterEach, expect, test, vi } from "vitest";
import type { TdObject } from "../src/adapters/bb/tdjson.ts";
import { fixtureMessage, harness } from "./local-history-fixture.ts";

afterEach(() => vi.useRealTimers());
const enable = { action: "configure", id: "42", enabled: true, media: false } as const;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test("resuming a large partial archive makes backfill progress while also verifying earlier pages", async () => {
  vi.useFakeTimers();
  const { db, session, data, connect, local, calls } = await harness();
  try {
    data.messages = Array.from({ length: 720 }, (_, i) => fixtureMessage(720 - i));
    await session.configureStorage(enable);
    await tick(3300);
    expect(local.archive("42")?.cursor).toBe(328);
    await session.close();
    data.messages[4] = fixtureMessage(716, { content: { "@type":"messageText",
      text:{ "@type":"formattedText", text:"Updated 716", entities:[] } } });
    data.messages.splice(20,1);
    data.messages.unshift(fixtureMessage(735));
    calls.length = 0;
    const next = await connect();
    try {
      await tick(1300);
      expect(calls).toContain("getMessages");
      expect(local.archive("42")?.cursor).toBe(279);
      await tick(16000);
      expect((await next.storageStatus()).archives[0]).toMatchObject({ state:"complete", messages:720 });
      const ids: string[] = [];
      let page = await next.localHistory("42");
      expect(page?.messages.at(-1)?.id).toBe("735");
      expect(page?.messages.find(m=>m.id==="716")?.text).toBe("Updated 716");
      for (let count = 0; count < 17 && page; count++) {
        ids.unshift(...page.messages.map(m => m.id));
        if (!page.before) break;
        page = await next.localHistory("42",page.before);
      }
      expect(page?.before).toBeNull();
      expect(ids).toHaveLength(720);
      expect(new Set(ids).size).toBe(720);
      expect(ids.slice(0,4)).toEqual(["1","2","3","4"]);
      expect(ids.slice(-4)).toEqual(["718","719","720","735"]);
      expect(ids).not.toContain("700");
      expect(ids).toEqual(data.messages.map(row=>String(row.id)).reverse());
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("reconciliation never leaves an edited snippet in the saved list", async () => {
  vi.useFakeTimers();
  const { db, session, data, connect, local } = await harness();
  try {
    await session.chatPage("main",0);
    await session.configureStorage(enable);
    await tick(5000);
    expect(local.list("main")?.chats[0]?.messages[0]?.text).toBe("Fixture 8");
    await session.close();
    data.messages[0] = fixtureMessage(8,{content:{ "@type":"messageText",
      text:{ "@type":"formattedText", text:"Replacement", entities:[] } } });
    const next = await connect();
    try {
      await tick(5000);
      expect(local.page("42")?.messages.at(-1)?.text).toBe("Replacement");
      expect(local.list("main")?.chats[0]?.messages[0]?.text).not.toBe("Fixture 8");
    } finally { await next.close(); }
  } finally { await session.close(); db.close(); }
});

test("deletion wins over an edit queued while the archive is paused", async () => {
  vi.useFakeTimers();
  const { db, session, local, update } = await harness();
  try {
    const limits = { action:"limits", paused:true, cacheMb:64, mediaMb:512 } as const;
    await session.configureStorage(enable);
    await tick(5000);
    await session.configureStorage(limits);
    update({ "@type": "updateMessageEdited", chat_id: 42, message_id: 8 });
    await tick(1);
    update({ "@type": "updateDeleteMessages", chat_id: 42, message_ids: [8], is_permanent:true, from_cache:false });
    await tick(1);
    await session.configureStorage({ ...limits, paused:false });
    await tick(5000);
    expect(local.page("42")?.messages.map(m=>m.id)).toEqual(["7"]);
  } finally { await session.close(); db.close(); }
});

test("a late opt-in response cannot resurrect a removed archive", async () => {
  vi.useFakeTimers();
  const { db, session, data, local } = await harness();
  try {
    await session.configureStorage(enable);
    await tick(3000);
    let resolve!: (row: TdObject) => void;
    const pending = new Promise<TdObject>(r=>{ resolve=r; });
    data.respond = q => q["@type"] === "getChat" ? pending : undefined;
    const change = session.configureStorage({ ...enable, media:true });
    await tick(1);
    await session.configureStorage({ action:"remove", id:"42", confirmed:true });
    resolve({ "@type":"chat", id:42, title:"Fixture", type:{ "@type":"chatTypePrivate", user_id:42 } });
    await expect(change).rejects.toThrow();
    expect(local.archive("42")).toBeUndefined();
  } finally { await session.close(); db.close(); }
});

test("edits delivered back-to-back are both reconciled without a restart", async () => {
  vi.useFakeTimers();
  const { db, session, data, local, update } = await harness();
  try {
    await session.configureStorage(enable);
    await tick(5000);
    data.messages = [fixtureMessage(8,{content:{ "@type":"messageText", text:{ "@type":"formattedText", text:"Updated A", entities:[] } }}),
      fixtureMessage(7,{content:{ "@type":"messageText", text:{ "@type":"formattedText", text:"Updated B", entities:[] } }})];
    update({ "@type": "updateMessageEdited", chat_id: 42, message_id: 8 });
    update({ "@type": "updateMessageEdited", chat_id: 42, message_id: 7 });
    await tick(5000);
    expect(local.page("42")?.messages.map(m=>m.text)).toEqual(["Updated B","Updated A"]);
  } finally { await session.close(); db.close(); }
});

test("a failed limits write leaves scheduled backfill running", async () => {
  vi.useFakeTimers();
  const { db, session } = await harness();
  try {
    await session.configureStorage(enable);
    db.exec("CREATE TRIGGER broken_settings BEFORE INSERT ON telegram_local_settings BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(session.configureStorage({ action:"limits", paused:true, cacheMb:16, mediaMb:32 })).rejects.toThrow("disk full");
    await tick(6500);
    expect((await session.storageStatus()).archives[0]).toMatchObject({ state:"complete", messages:2 });
  } finally { await session.close(); db.close(); }
});
