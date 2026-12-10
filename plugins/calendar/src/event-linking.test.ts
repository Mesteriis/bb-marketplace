import { describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileMeeting } from "./event-linking.js";
import { attachMeetingLinks } from "./meeting-event-links.js";
import { createMemoryMeetingsStore } from "./meetings-store.js";
import type { MeetingDetail } from "./meetings-client.js";
import type { MeetingCalendarEvent } from "./event-linking.js";
import { createSqliteMeetingsStore } from "./meetings-store.js";
import { createMeetingsIntegration } from "./meetings-integration.js";
import { createEventKitCalendarProvider } from "./adapters/bb/eventkit-calendar.js";
import { createGoogleCalendarProvider } from "./adapters/bb/google-calendar.js";
import { createMeetingEventWriter, meetingCalendarId } from "./meetings-calendar-adapter.js";

const meeting = (patch: Partial<MeetingDetail> = {}): MeetingDetail => ({ id: "mtg_synthetic", title: "Синтетический звонок", source: "agent", platform: "zoom", status: "done", calendarEventKey: null, createdAt: 1, startedAt: 1000, recordingStartedAt: 2000, endedAt: 8000, durationSec: 6, participants: [], summaryMd: null, speakerNames: {}, maxDurationMinutes: 60, ...patch });

describe("meeting event reconciliation", () => {
  it("links a scheduled event without a default calendar", async () => {
    const store = createMemoryMeetingsStore();
    const found = { id: "event", calendarId: "actual", calendarEventKey: "scheduled", start: 2000, end: 8000, title: "test", guests: [], notify: false as const };
    const deps = { store, chooseCalendar: async () => null, calendar: { findByCalendarEventKey: async () => found, create: vi.fn(), update: vi.fn() } };
    expect(await reconcileMeeting(meeting({calendarEventKey: "scheduled"}), deps)).toBe("linked");
    expect(await store.get("mtg_synthetic")).toMatchObject({calendarId: "actual", eventId: "event"});
  });

  it("preserves a manual resolution while a create is in flight", async () => {
    const db = new DatabaseSync(":memory:");
    const store = createSqliteMeetingsStore(db as never);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.fn(async (event: MeetingCalendarEvent) => { await gate; return {...event, id: "created"}; });
    const deps = {store, chooseCalendar: async () => "cal", calendar: {findByCalendarEventKey: async () => null, create, update: vi.fn()}};
    const pending = reconcileMeeting(meeting(), deps);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await store.resolve("mtg_synthetic", {calendarEventKey: "manual", calendarId: "chosen", eventId: "chosen-event"});
    release();
    await pending;
    expect(await store.get("mtg_synthetic")).toMatchObject({calendarId: "chosen", eventId: "chosen-event"});
    db.close();
  });

  it("recovers a pending reservation with an idempotent writer", async () => {
    const db = new DatabaseSync(":memory:");
    const store = createSqliteMeetingsStore(db as never);
    await store.claimIfAbsent({meetingId: "mtg_synthetic", calendarEventKey: "meeting:mtg_synthetic", calendarId: "cal", eventId: null, state: "pending", updatedAt: 1});
    const deps = {store, chooseCalendar: async () => null, calendar: {findByCalendarEventKey: async () => null, canRetryCreate: async () => true, create: async (event: MeetingCalendarEvent) => ({...event, id: "recovered"}), update: vi.fn()}};
    expect(await reconcileMeeting(meeting(), deps)).toBe("linked");
    expect(await store.get("mtg_synthetic")).toMatchObject({state: "linked", eventId: "recovered"});
    db.close();
  });

  it("continues after one meeting fails", async () => {
    const db = new DatabaseSync(":memory:");
    const onError = vi.fn();
    const rpc = async ({method, input}: {method: string; input: {id?: string}}) => method === "meetings.list" ? {meetings: [meeting({id:"bad"}), meeting({id:"good", calendarEventKey:"scheduled"})], nextBefore:null} : input.id === "bad" ? Promise.reject(new Error("removed")) : {meeting: meeting({id:"good",calendarEventKey:"scheduled"})};
    const integration = createMeetingsIntegration({bb: {storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never, everyMs: 1, schedule:()=>()=>{}, onError, chooseCalendar:async()=>null, calendar:{findByCalendarEventKey:async()=>({id:"event",calendarId:"cal",calendarEventKey:"scheduled",start:1,end:2,title:"",guests:[],notify:false}),create:vi.fn(),update:vi.fn()}});
    await integration.sync();
    expect(await integration.getLink("good")).toMatchObject({eventId:"event"});
    expect(onError).toHaveBeenCalledTimes(1);
    db.close();
  });

  it("does not start a create after stop during lookup", async () => {
    const db = new DatabaseSync(":memory:");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.fn();
    const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
    const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>{await gate; return null;},create,update:vi.fn()}});
    const running = integration.sync();
    await new Promise(resolve => setTimeout(resolve, 10));
    integration.stop(); release(); await running;
    expect(create).not.toHaveBeenCalled();
    db.close();
  });

  it("uses the found calendar identity when recovering an uncertain link", async () => {
    const store = createMemoryMeetingsStore();
    await store.claimIfAbsent({meetingId:"mtg_synthetic",calendarEventKey:"meeting:mtg_synthetic",calendarId:"old",eventId:null,state:"uncertain",updatedAt:1});
    const deps = {store,chooseCalendar:async()=>null,calendar:{findByCalendarEventKey:async()=>({id:"found",calendarId:"actual",calendarEventKey:"meeting:mtg_synthetic",start:1,end:2,title:"",guests:[],notify:false as const}),create:vi.fn(),update:vi.fn()}};
    expect(await reconcileMeeting(meeting(),deps)).toBe("linked");
    expect(await store.get("mtg_synthetic")).toMatchObject({calendarId:"actual",eventId:"found"});
  });

  it("preserves manual resolution after a failed create", async () => {
    const db = new DatabaseSync(":memory:");
    const store = createSqliteMeetingsStore(db as never);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.fn(async () => { await gate; throw new Error("failed"); });
    const pending = reconcileMeeting(meeting(),{store,chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>null,create,update:vi.fn()}});
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await store.resolve("mtg_synthetic",{calendarEventKey:"manual",calendarId:"chosen",eventId:"event"});
    release(); await pending;
    expect(await store.get("mtg_synthetic")).toMatchObject({calendarId:"chosen",eventId:"event",state:"linked"});
    db.close();
  });

  it("creates once with observed times, no guests or notifications", async () => {
    const store = createMemoryMeetingsStore();
    const create = vi.fn(async (event: MeetingCalendarEvent, _options: {idempotencyKey: string; notify: false}) => ({ ...event, id: "event-1" }));
    const deps = { store, chooseCalendar: async () => "cal-1", calendar: { findByCalendarEventKey: async () => null, create, update: vi.fn() } };
    expect(await reconcileMeeting(meeting(), deps)).toBe("linked");
    expect(await reconcileMeeting(meeting(), deps)).toBe("linked");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toMatchObject({ start: 2000, end: 8000, guests: [], notify: false, calendarEventKey: "meeting:mtg_synthetic" });
    expect(create.mock.calls[0]?.[1]).toMatchObject({ idempotencyKey: "meeting:mtg_synthetic", notify: false });
  });

  it("does not blindly retry after a write may have succeeded", async () => {
    const store = createMemoryMeetingsStore();
    let found: MeetingCalendarEvent | null = null;
    const create = vi.fn(async (event: MeetingCalendarEvent) => { found = { ...event, id: "written" }; throw new Error("response lost"); });
    const deps = { store, chooseCalendar: async () => "cal-1", calendar: { findByCalendarEventKey: async () => found, create, update: vi.fn() } };
    expect(await reconcileMeeting(meeting(), deps)).toBe("uncertain");
    expect(await reconcileMeeting(meeting(), deps)).toBe("linked");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("reserves once while two workers race", async () => {
    const db = new DatabaseSync(":memory:");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.fn(async (event: MeetingCalendarEvent) => { await gate; return { ...event, id: "created" }; });
    const deps = { store: createSqliteMeetingsStore(db as never), chooseCalendar: async () => "cal", calendar: {findByCalendarEventKey: async () => null, create, update: vi.fn()} };
    const first = reconcileMeeting(meeting(), deps);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(await reconcileMeeting(meeting(), deps)).toBe("uncertain");
    release();
    expect(await first).toBe("linked");
    expect(create).toHaveBeenCalledTimes(1);
    db.close();
  });

  it("restores an atomic reservation after reopening the BB database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "calendar-meetings-"));
    const path = join(dir, "meetings.sqlite");
    try {
      let db = new DatabaseSync(path);
      const first = createSqliteMeetingsStore(db as never);
      expect(await first.claimIfAbsent({ meetingId: "mtg_restart", calendarEventKey: "meeting:mtg_restart", calendarId: "cal", eventId: null, state: "pending", updatedAt: 10 })).toBe(true);
      expect(await first.claimIfAbsent({ meetingId: "mtg_restart", calendarEventKey: "meeting:mtg_restart", calendarId: "cal", eventId: null, state: "pending", updatedAt: 11 })).toBe(false);
      db.close();
      db = new DatabaseSync(path);
      const reopened = createSqliteMeetingsStore(db as never);
      expect(await reopened.get("mtg_restart")).toMatchObject({ state: "pending", calendarEventKey: "meeting:mtg_restart" });
      db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("composes RPC reads and background sync in the public factory", async () => {
    const db = new DatabaseSync(":memory:");
    const rpc = vi.fn(async ({ method }: {method: string}) => method === "meetings.list" ? { meetings: [], nextBefore: null } : { meeting: meeting({participants:[],summaryMd:null,speakerNames:{},maxDurationMinutes:60}) });
    const bb = { storage: { database: () => db }, sdk: { plugins: { callRpc: rpc } } } as never;
    let tick: (() => void) | null = null;
    const integration = createMeetingsIntegration({ bb, everyMs: 10000, onError: vi.fn(), schedule(fn) { tick = fn; return () => { tick = null; }; }, chooseCalendar: async () => "cal", calendar: { findByCalendarEventKey: async () => null, create: vi.fn(), update: vi.fn() } });
    integration.start();
    await integration.sync();
    expect(tick).not.toBeNull();
    await integration.getCard("mtg_ui");
    expect(rpc.mock.calls.map(([arg]) => arg.method)).toContain("meetings.get");
    integration.stop();
    expect(tick).toBeNull();
    db.close();
  });

  it("recovers a lost Google create response through the actual provider and SQLite", async () => {
    const db = new DatabaseSync(":memory:");
    let saved: Record<string, unknown> | null = null;
    let posts = 0;
    const transport: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") { posts++; saved = JSON.parse(String(init.body)); throw new Error("lost response"); }
      if (url.includes("privateExtendedProperty")) return Response.json({ items: saved ? [saved] : [] });
      return new Response("missing", { status: 404 });
    };
    const provider = createGoogleCalendarProvider({ accountId: "synthetic", fetch: transport, vaultToken: async () => ({accessToken: "synthetic", expiresAt: Date.now() + 100000}) });
    const calendar = { source: "google" as const, accountId: "synthetic", calendarId: "cal", canRead: true, canWrite: true, name: "test" };
    const deps = { store: createSqliteMeetingsStore(db as never), calendar: createMeetingEventWriter(async () => [{provider, calendar}]), chooseCalendar: async () => meetingCalendarId(calendar) };
    expect(await reconcileMeeting(meeting(), deps)).toBe("uncertain");
    expect(await reconcileMeeting(meeting(), deps)).toBe("linked");
    expect(posts).toBe(1);
    expect(saved).toMatchObject({ extendedProperties: {private: {meetingId: "mtg_synthetic"}}, attendees: [] });
    db.close();
  });
});
it('сохраняет несколько встреч одного события после миграции', async () => {
 const db = new DatabaseSync(':memory:');
 db.exec("CREATE TABLE calendar_meeting_links (meeting_id TEXT PRIMARY KEY, calendar_event_key TEXT NOT NULL UNIQUE, calendar_id TEXT NOT NULL, event_id TEXT, state TEXT NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO calendar_meeting_links VALUES ('m1','event-key','cal','event','linked',1)");
 const store = createSqliteMeetingsStore(db as never);
 await store.resolve('m2',{calendarEventKey:'event-key',calendarId:'cal',eventId:'event'});
 expect((await store.listLinksForEvent('cal','event')).map(x=>x.meetingId)).toEqual(['m1','m2']);
 db.close();
});

it("служба не создаёт событие после ручного разрешения во время поиска резерва", async () => {
  const db = new DatabaseSync(":memory:");
  const store = createSqliteMeetingsStore(db as never);
  await store.claimIfAbsent({meetingId:"mtg_synthetic",calendarEventKey:"meeting:mtg_synthetic",calendarId:"cal",eventId:null,state:"pending",updatedAt:1});
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const waiting = new Promise<void>(r => { entered = r; });
  const create = vi.fn();
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>{entered(); await gate; return null;},canRetryCreate:async()=>true,create,update:vi.fn()}});
  const running = integration.sync(); await waiting;
  await integration.resolve("mtg_synthetic",{calendarEventKey:"manual",calendarId:"other",eventId:null});
  release(); await running;
  expect(create).not.toHaveBeenCalled();
  expect(await integration.getLink("mtg_synthetic")).toMatchObject({calendarEventKey:"manual",state:"uncertain"});
  db.close();
});

it("служба восстанавливает резерв EventKit до попытки", async () => {
  const db = new DatabaseSync(":memory:");
  const store = createSqliteMeetingsStore(db as never);
  await store.claimIfAbsent({meetingId:"mtg_synthetic",calendarEventKey:"meeting:mtg_synthetic",calendarId:"eventkit",eventId:null,state:"pending",updatedAt:1});
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:{findByCalendarEventKey:async()=>null,create:async event=>({...event,id:"created"}),update:vi.fn()}});
  await integration.sync();
  expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"linked",eventId:"created"});
  db.close();
});

it("служба передаёт отмену провайдеру и не повторяет неопределённую запись EventKit", async () => {
  const db = new DatabaseSync(":memory:");
  let entered!: () => void;
  const waiting = new Promise<void>(r => { entered = r; });
  let creates = 0;
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const provider = {kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:async (_calendar: unknown,_draft: unknown,signal?:AbortSignal)=>{ creates++; entered(); await new Promise<void>(r=>signal?.addEventListener("abort",()=>r(),{once:true})); throw new Error("aborted"); }} as never;
  const calendar = {source:"eventkit" as const,accountId:"mac",calendarId:"cal",canRead:true,canWrite:true,name:"test"};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:createMeetingEventWriter(async()=>[{provider,calendar}])});
  const run = integration.sync(); await waiting; integration.stop(); await run;
  expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"uncertain",eventId:null});
  expect(await integration.listUncertainLinks()).toHaveLength(1);
  await integration.sync();
  expect(creates).toBe(1);
  db.close();
});

it("возвращает актуальное состояние если ручное решение опередило найденное событие", async () => {
  const store = createMemoryMeetingsStore();
  await store.claimIfAbsent({meetingId:"mtg_synthetic",calendarEventKey:"meeting:mtg_synthetic",calendarId:"cal",eventId:null,state:"pending",updatedAt:1});
  let release!: () => void; let entered!: () => void;
  const gate = new Promise<void>(r=>{release=r}); const waiting = new Promise<void>(r=>{entered=r});
  const run = reconcileMeeting(meeting(),{store,chooseCalendar:async()=>null,calendar:{findByCalendarEventKey:async()=>{entered(); await gate; return {id:"found",calendarId:"cal",calendarEventKey:"meeting:mtg_synthetic",start:1,end:2,title:"",guests:[],notify:false}},create:vi.fn(),update:vi.fn()}});
  await waiting; await store.resolve("mtg_synthetic",{calendarEventKey:"manual",calendarId:"other",eventId:null}); release();
  expect(await run).toBe("uncertain");
});

it("миграция старого pending не повторяет потенциально выполненную запись", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE calendar_meeting_links (meeting_id TEXT PRIMARY KEY, calendar_event_key TEXT NOT NULL, calendar_id TEXT NOT NULL, event_id TEXT, state TEXT NOT NULL CHECK(state IN ('pending','linked','uncertain')), updated_at INTEGER NOT NULL); INSERT INTO calendar_meeting_links VALUES ('mtg_synthetic','meeting:mtg_synthetic','cal',NULL,'pending',1)");
  const store = createSqliteMeetingsStore(db as never);
  expect(await store.get("mtg_synthetic")).toMatchObject({state:"uncertain"});
  const create = vi.fn();
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>null,create,update:vi.fn()}});
  await integration.sync(); expect(create).not.toHaveBeenCalled();
  expect(await integration.listUncertainLinks()).toHaveLength(1);
  db.close();
});

it("служба прекращает отправку при ручном выборе во время получения календаря", async () => {
  const db = new DatabaseSync(":memory:");
  let release!: () => void; let entered!: () => void; let lookups = 0;
  const gate = new Promise<void>(r=>{release=r}); const waiting = new Promise<void>(r=>{entered=r});
  const create = vi.fn();
  const provider = {kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:create} as never;
  const calendar = {source:"eventkit" as const,accountId:"mac",calendarId:"cal",canRead:true,canWrite:true,name:"test"};
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const writer = createMeetingEventWriter(async()=>{if (++lookups === 2) { entered(); await gate; } return [{provider,calendar}];});
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:writer});
  const run = integration.sync(); await waiting;
  await integration.resolve("mtg_synthetic",{calendarEventKey:"manual",calendarId:"chosen",eventId:"event"});
  release(); await run;
  expect(create).not.toHaveBeenCalled();
  expect(await integration.getLink("mtg_synthetic")).toMatchObject({calendarId:"chosen",eventId:"event",state:"linked"});
  db.close();
});


it("остановка службы отменяет EventKit перед native create", async () => {
  const db = new DatabaseSync(":memory:");
  let release!: () => void; let entered!: () => void; let finds = 0;
  const gate = new Promise<void>(r=>{release=r}); const waiting = new Promise<void>(r=>{entered=r});
  const create = vi.fn();
  const provider = createEventKitCalendarProvider({findMeetingEvent:async()=>{if (++finds === 2) {entered(); await gate;} return null;},createEvent:create} as never);
  const calendar = {source:"eventkit" as const,accountId:"mac",calendarId:"cal",canRead:true,canWrite:true,name:"test"};
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:createMeetingEventWriter(async()=>[{provider,calendar}])});
  const run = integration.sync(); await waiting; integration.stop(); release(); await run;
  expect(create).not.toHaveBeenCalled();
  expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"uncertain"});
  db.close();
});

it("после перезапуска не повторяет незавершённую попытку EventKit", async () => {
  const db = new DatabaseSync(":memory:");
  const store = createSqliteMeetingsStore(db as never);
  await store.claimIfAbsent({meetingId:"mtg_synthetic",calendarEventKey:"meeting:mtg_synthetic",calendarId:"eventkit",eventId:null,state:"attempting",updatedAt:2});
  const create = vi.fn();
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:{findByCalendarEventKey:async()=>null,create,update:vi.fn()}});
  await integration.sync(); await integration.sync();
  expect(create).not.toHaveBeenCalled();
  expect(await integration.listUncertainLinks()).toMatchObject([{meetingId:"mtg_synthetic",state:"attempting"}]);
  db.close();
});

it("служба привязывает подтверждённые зеркала к каноническому Google событию", async () => {
  const db = new DatabaseSync(":memory:");
  const google = {source:"google" as const,accountId:"g",calendarId:"gc",canRead:true,canWrite:true,name:"G"};
  const mac = {source:"eventkit" as const,accountId:"m",calendarId:"mc",canRead:true,canWrite:true,name:"M"};
  const event = (c: typeof google | typeof mac, id: string) => ({provider:c.source,accountId:c.accountId,calendarId:c.calendarId,id,iCalUID:"uid",originalStart:c.source === "eventkit" ? "2026-01-01T11:00:00+01:00" : "2026-01-01T10:00:00.000Z",start:"2026-01-01T10:00:00.000Z",end:"2026-01-01T11:00:00.000Z",allDay:false,title:"test"});
  const targets = [{provider:{kind:"eventkit",listEvents:async()=>[event(mac,"mac-event")]} as never,calendar:mac},{provider:{kind:"google",listEvents:async()=>[event(google,"google-event")]} as never,calendar:google}];
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({calendarEventKey:"uid#2026-01-01T10:00:00.000Z"})};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>({targets,complete:true}),async()=>[{left:google,right:mac}])});
  await integration.sync(); expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"linked",calendarId:'["google","g","gc"]',eventId:"google-event"}); db.close();
});

it("неполный поиск сохраняет неопределённую встречу и не создаёт событие", async () => {
  const db = new DatabaseSync(":memory:"); const create=vi.fn();
  const calendar = {source:"eventkit" as const,accountId:"m",calendarId:"mc",canRead:true,canWrite:true,name:"M"};
  const provider = {kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:create} as never;
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:createMeetingEventWriter(async()=>({targets:[{provider,calendar}],complete:false}))});
  await integration.sync(); expect(create).not.toHaveBeenCalled(); expect(await integration.listUncertainLinks()).toMatchObject([{meetingId:"mtg_synthetic",state:"uncertain"}]); db.close();
});

it("ошибка одного календаря не скрывает неполный поиск и не создаёт дубликат", async () => {
  const db=new DatabaseSync(":memory:"); const create=vi.fn();
  const a={source:"google" as const,accountId:"g",calendarId:"gc",canRead:true,canWrite:true,name:"G"};
  const b={source:"eventkit" as const,accountId:"m",calendarId:"mc",canRead:true,canWrite:true,name:"M"};
  const targets=[{calendar:a,provider:{kind:"google",findMeetingEvent:async()=>{throw new Error("offline")}} as never},{calendar:b,provider:{kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:create} as never}];
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(b),calendar:createMeetingEventWriter(async()=>({targets,complete:true}))});
  await integration.sync(); expect(create).not.toHaveBeenCalled(); expect(await integration.listUncertainLinks()).toMatchObject([{meetingId:"mtg_synthetic",state:"uncertain"}]); db.close();
});

it("неподтверждённые совпадения сохраняются для ручного выбора", async () => {
  const db=new DatabaseSync(":memory:");
  const a={source:"google" as const,accountId:"g",calendarId:"gc",canRead:true,canWrite:true,name:"G"};
  const b={source:"eventkit" as const,accountId:"m",calendarId:"mc",canRead:true,canWrite:true,name:"M"};
  const event=(c:typeof a|typeof b,id:string)=>({provider:c.source,accountId:c.accountId,calendarId:c.calendarId,id,iCalUID:"uid",originalStart:"2026-01-01T10:00:00.000Z",start:"2026-01-01T10:00:00.000Z",end:"2026-01-01T11:00:00.000Z",allDay:false,title:"test"});
  const targets=[{calendar:a,provider:{kind:"google",listEvents:async()=>[event(a,"one")]} as never},{calendar:b,provider:{kind:"eventkit",listEvents:async()=>[event(b,"two")]} as never}];
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({calendarEventKey:"uid#2026-01-01T10:00:00.000Z"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>({targets,complete:true}))});
  await integration.sync(); expect(await integration.listUncertainLinks()).toMatchObject([{meetingId:"mtg_synthetic",state:"uncertain"}]); db.close();
});

it("служба создаёт событие один раз после восстановления неполного поиска", async () => {
  const db = new DatabaseSync(":memory:");
  const calendar = {source:"eventkit" as const,accountId:"mac",calendarId:"cal",canRead:true,canWrite:true,name:"test"};
  let available = false; let creates = 0;
  const provider = {kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:async()=>{creates++; return {status:"created",event:{provider:"eventkit",accountId:"mac",calendarId:"cal",id:"created",title:"test",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false}}}} as never;
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const makeIntegration = () => createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:createMeetingEventWriter(async()=>({targets:[{provider,calendar}],complete:available}))});
  await makeIntegration().sync(); expect(creates).toBe(0);
  available = true; const restarted = makeIntegration(); await restarted.sync(); await restarted.sync();
  expect(creates).toBe(1); expect(await restarted.getLink("mtg_synthetic")).toMatchObject({state:"linked",eventId:"created"});
  db.close();
});

it("неполный поиск после неопределённой отправки не разрешает повтор EventKit", async () => {
  const db = new DatabaseSync(":memory:");
  const calendar = {source:"eventkit" as const,accountId:"mac",calendarId:"cal",canRead:true,canWrite:true,name:"test"};
  let complete = true; let creates = 0;
  const provider = {kind:"eventkit",findMeetingEvent:async()=>null,createMeetingEvent:async()=>{creates++; throw new Error("ответ потерян");}} as never;
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting()};
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>meetingCalendarId(calendar),calendar:createMeetingEventWriter(async()=>({targets:[{provider,calendar}],complete}))});
  await integration.sync(); expect(creates).toBe(1);
  complete = false; await integration.sync();
  complete = true; await integration.sync();
  expect(creates).toBe(1); expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"uncertain",searchIncomplete:false});
  db.close();
});

it("ключ gcal с двоеточиями связывает результат Meetings с карточкой конкретного повтора", async () => {
  const db = new DatabaseSync(":memory:");
  const calendar={source:"google" as const,accountId:"account",calendarId:"cal:one",canRead:true,canWrite:true,name:"test"};
  const event={provider:"google" as const,accountId:"account",calendarId:"cal:one",id:"event:one",originalStart:"2026-01-01T10:00:00Z",recurringEventId:"series",title:"Звонок",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false};
  const provider={kind:"google",getEvent:async()=>event} as never;
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source:"calendar",platform:"meet",calendarEventKey:"gcal:cal:one:event:one"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>[{provider,calendar}])});
  await integration.sync();
  const cards=await attachMeetingLinks([event,{...event,originalStart:"2026-01-08T10:00:00Z"}],integration.listLinksForEvent);
  expect(cards.map(card=>card.meetingIds)).toEqual([["mtg_synthetic"],[]]); db.close();
});

it.each([{source:"import",platform:"local"},{source:"local",platform:"local"},{source:"agent",platform:"mock"}])("не создаёт событие для источника $source и платформы $platform", async ({source,platform}) => {
  const db=new DatabaseSync(":memory:"); const create=vi.fn();
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source,platform})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>null,create,update:vi.fn()}});
  await integration.sync(); expect(create).not.toHaveBeenCalled(); expect(await integration.getLink("mtg_synthetic")).toBeNull(); db.close();
});

it("создаёт событие для локальной записи, запущенной детектором звонков Meetings", async () => {
  const db=new DatabaseSync(":memory:"); let creates=0;
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source:"local",platform:"local",url:"local://zoom"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>"cal",calendar:{findByCalendarEventKey:async()=>null,create:async e=>{creates++;return {...e,id:"local-event"}},update:vi.fn()}});
  await integration.sync(); expect(creates).toBe(1); expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"linked",eventId:"local-event"}); db.close();
});

it("не выбирает произвольно при неоднозначном gcal ключе с двоеточиями", async () => {
  const db=new DatabaseSync(":memory:");
  const a={source:"google" as const,accountId:"g",calendarId:"cal:x",canRead:true,canWrite:true,name:"A"};
  const b={...a,calendarId:"cal",name:"B"};
  const event=(c:typeof a,id:string)=>({provider:"google" as const,accountId:"g",calendarId:c.calendarId,id,iCalUID:"same",title:"call",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false});
  const targets=[{calendar:a,provider:{getEvent:async()=>event(a,"y")} as never},{calendar:b,provider:{getEvent:async()=>event(b,"x:y")} as never}];
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source:"calendar",platform:"meet",calendarEventKey:"gcal:cal:x:y"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>targets,async()=>[{left:a,right:b}])});
  await integration.sync(); expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"uncertain",eventId:null}); db.close();
});

it("несопоставленный gcal ключ сохраняется для ручного выбора", async () => {
  const db=new DatabaseSync(":memory:");
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source:"calendar",platform:"meet",calendarEventKey:"gcal:c:missing"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>[])});
  await integration.sync(); expect(await integration.listUncertainLinks()).toMatchObject([{meetingId:"mtg_synthetic",state:"uncertain",eventId:null}]); db.close();
});

it("ручная связь сохраняет конкретное вхождение Mac и не прикрепляется к соседнему", async () => {
  const db=new DatabaseSync(":memory:");
  const rpc=async ()=>({meetings:[],nextBefore:null});
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:{findByCalendarEventKey:async()=>null,create:vi.fn(),update:vi.fn()}});
  const event={provider:"eventkit" as const,accountId:"mac",calendarId:"work",id:"shared",originalStart:"2026-01-01T10:00:00Z",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false,title:"call"};
  await integration.resolve("meeting",{calendarEventKey:"key",calendarId:'["eventkit","mac","work"]',eventId:"shared",originalStart:"2026-01-01T11:00:00+01:00"});
  const cards=await attachMeetingLinks([event,{...event,originalStart:"2026-01-08T10:00:00Z"}],integration.listLinksForEvent);
  expect(cards.map(card=>card.meetingIds)).toEqual([["meeting"],[]]); db.close();
});

it("старая связь без даты не присваивается повторяющимся событиям", async () => {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE calendar_meeting_links (meeting_id TEXT PRIMARY KEY, calendar_event_key TEXT NOT NULL, calendar_id TEXT NOT NULL, event_id TEXT, state TEXT NOT NULL CHECK(state IN ('pending','attempting','linked','uncertain')), updated_at INTEGER NOT NULL); INSERT INTO calendar_meeting_links VALUES ('m','key','cal','event','linked',1)");
  const store=createSqliteMeetingsStore(db as never);
  expect(await store.listLinksForEvent("cal","event","2026-01-01T10:00:00Z")).toEqual([]);
  expect(await store.listLinksForEvent("cal","event",null)).toMatchObject([{meetingId:"m"}]); db.close();
});

it("gcal ключ ищет конкретный Google event без разворачивания серий", async () => {
  const db=new DatabaseSync(":memory:");
  const calendar={source:"google" as const,accountId:"account",calendarId:"c:with:colon",canRead:true,canWrite:true,name:"test"};
  const event={provider:"google" as const,accountId:"account",calendarId:calendar.calendarId,id:"event:with:colon",title:"call",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false};
  const listEvents=vi.fn(async()=>{throw new Error("must not list");});
  const getEvent=vi.fn(async (_calendar:unknown,id:string)=>id === "event:with:colon" ? event : null);
  const rpc=async ({method}:{method:string})=>method === "meetings.list" ? {meetings:[meeting()],nextBefore:null} : {meeting:meeting({source:"calendar",platform:"meet",calendarEventKey:"gcal:c:with:colon:event:with:colon"})};
  const integration=createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>[{provider:{kind:"google",getEvent,listEvents} as never,calendar}])});
  await integration.sync(); expect(await integration.getLink("mtg_synthetic")).toMatchObject({state:"linked",eventId:"event:with:colon"}); expect(listEvents).not.toHaveBeenCalled(); db.close();
});
