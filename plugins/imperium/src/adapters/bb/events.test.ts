// P3C-03: адаптер событий BB (ADR-0004 B5, ADR-0003 §3 п.3). Ожидания — литералы из документов.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeHostEvents } from "../../../tests/support/fake-events.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { HOST_EVENT_NAMES, type HostEvent } from "../../core/ports/index.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createEventsPort, startEventIntake, type CapabilityRecord } from "./events.ts";

/** ADR-0004 B5, перенесено вручную (порядок — как в таблице B5; `settled` — в конце). */
const B5_NAMES = [
  "thread.created", "thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived", "thread.deleted",
  "interaction.pending", "message.queued", "message.dispatched", "message.cancelled", "turn.failed",
  "experimental_thread.events", "experimental_thread.parentChanged", "experimental_thread.read", "experimental_thread.settled",
];

const thread = (id: string, updatedAt: number) => ({ thread: { id, updatedAt } });

describe("список имён EventsPort (C-PORTS-1 1.1)", () => {
  it("совпадает с ADR-0004 B5 литерально, порядок тоже", () => {
    expect([...HOST_EVENT_NAMES]).toEqual(B5_NAMES);
  });
});

describe("createEventsPort", () => {
  it("thread.created: обработчик получает имя, threadId, время из часов адаптера и observedRev = updatedAt треда", async () => {
    const host = createFakeHostEvents();
    const port = createEventsPort({ events: host.events, now: () => 1000, log: () => undefined });
    const seen: HostEvent[] = [];
    expect(port.on("thread.created", (e) => seen.push(e)).ok).toBe(true);
    await host.emit("thread.created", thread("thr_1", 3));
    expect(seen).toEqual([{ name: "thread.created", threadId: "thr_1", at: 1000, observedRev: "3" }]);
  });

  it("таблица выбора threadId и observedRev по виду события", async () => {
    const host = createFakeHostEvents();
    const port = createEventsPort({ events: host.events, now: () => 5, log: () => undefined });
    const seen: HostEvent[] = [];
    for (const n of HOST_EVENT_NAMES) port.on(n, (e) => seen.push(e));
    const entry = { id: "q7", threadId: "thr_2", updatedAt: 40 };
    await host.emit("thread.idle", { ...thread("thr_1", 11), lastAssistantText: null });
    await host.emit("interaction.pending", { ...thread("thr_1", 12), interaction: { id: "int_5" } });
    await host.emit("message.queued", { entry });
    await host.emit("message.dispatched", { entry });
    await host.emit("message.cancelled", { entry });
    await host.emit("turn.failed", { threadId: "thr_3", requestId: "req_9", turnId: null, attemptNumber: 2 });
    await host.emit("experimental_thread.events", { ...thread("thr_1", 13), sequence: 77 });
    await host.emit("experimental_thread.parentChanged", { ...thread("thr_1", 14), previousParentThreadId: null });
    await host.emit("experimental_thread.read", thread("thr_1", 15));
    await host.emit("experimental_thread.settled", { outcome: "completed", ...thread("thr_1", 16), lastAssistantText: null });
    await host.emit("experimental_thread.settled", { outcome: "cancelled", ...thread("thr_1", 17), entry });
    await host.emit("experimental_thread.settled", { outcome: "archived", ...thread("thr_1", 18) });
    expect(seen.map((e) => [e.name, e.threadId, e.observedRev])).toEqual([
      ["thread.idle", "thr_1", "11"],
      ["interaction.pending", "thr_1", "int_5"],
      ["message.queued", "thr_2", "q7:40"],
      ["message.dispatched", "thr_2", "q7:40"],
      ["message.cancelled", "thr_2", "q7:40"],
      ["turn.failed", "thr_3", "req_9:2"],
      ["experimental_thread.events", "thr_1", "77"],
      ["experimental_thread.parentChanged", "thr_1", "14"],
      ["experimental_thread.read", "thr_1", "15"],
      ["experimental_thread.settled", "thr_1", "completed:16"],
      ["experimental_thread.settled", "thr_1", "cancelled:q7:40"],
      ["experimental_thread.settled", "thr_1", "archived:18"],
    ]);
  });

  it("R-03: два ожидания ввода в одном треде с равным updatedAt различаются по interaction.id; две отмены — по entry.id", async () => {
    const host = createFakeHostEvents();
    const port = createEventsPort({ events: host.events, now: () => 0, log: () => undefined });
    const seen: string[] = [];
    port.on("interaction.pending", (e) => seen.push(e.observedRev));
    port.on("experimental_thread.settled", (e) => seen.push(e.observedRev));
    await host.emit("interaction.pending", { ...thread("thr_1", 9), interaction: { id: "int_1" } });
    await host.emit("interaction.pending", { ...thread("thr_1", 9), interaction: { id: "int_2" } });
    await host.emit("experimental_thread.settled", { outcome: "cancelled", ...thread("thr_1", 9), entry: { id: "q1", updatedAt: 5, threadId: "thr_1" } });
    await host.emit("experimental_thread.settled", { outcome: "cancelled", ...thread("thr_1", 9), entry: { id: "q2", updatedAt: 5, threadId: "thr_1" } });
    expect(seen).toEqual(["int_1", "int_2", "cancelled:q1:5", "cancelled:q2:5"]);
  });

  it("R-03 негатив: interaction.pending без interaction.id и settled/cancelled без entry пропускаются", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    const port = createEventsPort({ events: host.events, now: () => 0, log: (l) => logged.push(l) });
    let calls = 0;
    port.on("interaction.pending", () => void calls++);
    port.on("experimental_thread.settled", () => void calls++);
    host.emitSync("interaction.pending", { ...thread("thr_1", 1), interaction: {} });
    host.emitSync("interaction.pending", thread("thr_1", 1));
    host.emitSync("experimental_thread.settled", { outcome: "cancelled", ...thread("thr_1", 1) });
    expect(calls).toBe(0);
    expect(logged.length).toBe(3);
  });

  it("D-1: два разных сбоя хода одного треда — разные observedRev; повтор того же — тот же; без attemptNumber пропуск", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    const port = createEventsPort({ events: host.events, now: () => 0, log: (l) => logged.push(l) });
    const seen: string[] = [];
    port.on("turn.failed", (e) => seen.push(e.observedRev));
    const f = (requestId: string, attemptNumber: unknown) => ({ threadId: "thr_1", requestId, turnId: null, attemptNumber });
    host.emitSync("turn.failed", f("r1", 1));
    host.emitSync("turn.failed", f("r1", 2));
    host.emitSync("turn.failed", f("r2", 2));
    host.emitSync("turn.failed", f("r1", 1));
    host.emitSync("turn.failed", f("r1", undefined));
    host.emitSync("turn.failed", f("r1", 1.5));
    host.emitSync("turn.failed", f("r1", 0));
    host.emitSync("turn.failed", f("r1", "1"));
    expect(seen).toEqual(["r1:1", "r1:2", "r2:2", "r1:1"]);
    expect(logged).toEqual(Array(4).fill("event turn.failed skipped: unreadable payload"));
  });

  it("F-3: outcome вне перечня SDK пропускается; ключ настоящей отмены не подделать", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    const port = createEventsPort({ events: host.events, now: () => 0, log: (l) => logged.push(l) });
    const seen: string[] = [];
    port.on("experimental_thread.settled", (e) => seen.push(e.observedRev));
    const entry = { id: "q1", updatedAt: 5, threadId: "thr_1" };
    host.emitSync("experimental_thread.settled", { outcome: "cancelled:q1", ...thread("thr_1", 5) });
    host.emitSync("experimental_thread.settled", { outcome: "bogus", ...thread("thr_1", 5), entry });
    host.emitSync("experimental_thread.settled", { outcome: "cancelled", ...thread("thr_1", 5), entry });
    for (const outcome of ["completed", "failed", "archived", "deleted"]) host.emitSync("experimental_thread.settled", { outcome, ...thread("thr_1", 5) });
    expect(seen).toEqual(["cancelled:q1:5", "completed:5", "failed:5", "archived:5", "deleted:5"]);
    expect(logged).toEqual(Array(2).fill("event experimental_thread.settled skipped: unreadable payload"));
  });

  it("F-1: асинхронный журнал, отклоняющий обещание, не даёт unhandledRejection (порт и intake)", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const host = createFakeHostEvents();
      const port = createEventsPort({ events: host.events, now: () => 0, log: async () => { throw new Error("async log down"); } });
      port.on("thread.created", () => { throw new Error("h"); });
      host.emitSync("thread.created", thread("thr_1", 1));
      host.emitSync("thread.created", null);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("R-02: бросающий журнал в порту не выпускает исключение к хосту", () => {
    const host = createFakeHostEvents();
    const port = createEventsPort({ events: host.events, now: () => 0, log: () => { throw new Error("log down"); } });
    port.on("thread.created", () => { throw Object.create(null); });
    expect(() => host.emitSync("thread.created", thread("thr_1", 1))).not.toThrow();
    expect(() => host.emitSync("thread.created", null)).not.toThrow();
  });

  it("хост не принял имя → AdapterUnsupported, остальные имена принимаются", () => {
    const host = createFakeHostEvents({ refuseEvents: ["experimental_thread.settled"] });
    const port = createEventsPort({ events: host.events, now: () => 0, log: () => undefined });
    const refused = port.on("experimental_thread.settled", () => undefined);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("AdapterUnsupported");
      expect(refused.error.originalDetail).toBe("unknown event name: experimental_thread.settled");
    }
    expect(port.on("thread.idle", () => undefined).ok).toBe(true);
  });

  it("отписка прекращает доставку; на хосте подписка одна на имя (хост её отменить не умеет)", async () => {
    const host = createFakeHostEvents();
    const port = createEventsPort({ events: host.events, now: () => 0, log: () => undefined });
    const a: string[] = [];
    const b: string[] = [];
    const first = port.on("thread.idle", (e) => a.push(e.threadId));
    port.on("thread.idle", (e) => b.push(e.threadId));
    expect(host.registrations.events()).toEqual(["thread.idle"]);
    await host.emit("thread.idle", thread("thr_1", 1));
    if (first.ok) first.value();
    await host.emit("thread.idle", thread("thr_2", 2));
    expect(a).toEqual(["thr_1"]);
    expect(b).toEqual(["thr_1", "thr_2"]);
  });

  it("негатив: неразборчивые данные события молча пропускаются, обработчик не вызывается, хост не получает исключения", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    const port = createEventsPort({ events: host.events, now: () => 0, log: (l) => logged.push(l) });
    let calls = 0;
    port.on("thread.created", () => void calls++);
    for (const bad of [null, undefined, 5, {}, { thread: null }, { thread: { id: "", updatedAt: 1 } }, { thread: { id: "t", updatedAt: "1" } }]) {
      expect(() => host.emitSync("thread.created", bad)).not.toThrow();
    }
    expect(calls).toBe(0);
    expect(logged).toEqual(Array(7).fill("event thread.created skipped: unreadable payload"));
  });

  it("негатив: исключение обработчика не уходит хосту и пишется в журнал", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    const port = createEventsPort({ events: host.events, now: () => 0, log: (l) => logged.push(l) });
    port.on("thread.created", () => {
      throw new Error("boom");
    });
    expect(() => host.emitSync("thread.created", thread("thr_1", 1))).not.toThrow();
    expect(logged).toEqual(["event thread.created handler failed: boom"]);
  });
});

describe("startEventIntake", () => {
  let st: TestStorage;
  let uow: UnitOfWork;
  beforeEach(() => {
    st = createTestStorage();
    expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    uow = createUnitOfWork(st.port, () => null);
  });
  afterEach(() => st.close());

  const rows = () => st.port.all("SELECT source, source_key, payload_json, received_ts FROM inbox ORDER BY source_key");
  function start(host: ReturnType<typeof createFakeHostEvents>, over: { uow?: UnitOfWork; startReconciliation?: () => void } = {}) {
    const logged: string[] = [];
    const capabilities: CapabilityRecord[] = [];
    let n = 0;
    const port = createEventsPort({ events: host.events, now: () => 2000, log: (l) => logged.push(l) });
    const result = startEventIntake({
      events: port,
      uow: over.uow ?? uow,
      now: () => 2000,
      newId: () => `in_${++n}`,
      recordCapability: (c) => capabilities.push(c),
      log: (l) => logged.push(l),
      startReconciliation: over.startReconciliation ?? (() => host.mark("reconciliation")),
    });
    return { result, logged, capabilities };
  }

  it("(1) два одинаковых thread.created для thr_1 с observedRev=3 → одна строка inbox с ключом bb:thread.created:thr_1:3", async () => {
    const host = createFakeHostEvents();
    start(host);
    await host.emit("thread.created", thread("thr_1", 3));
    await host.emit("thread.created", thread("thr_1", 3));
    expect(rows()).toEqual([
      {
        source: "bb",
        source_key: "bb:thread.created:thr_1:3",
        payload_json: '{"kind":"thread.created","observedRev":"3","threadId":"thr_1"}',
        received_ts: 2000,
      },
    ]);
  });

  it("другая ревизия или другой вид события — другая строка", async () => {
    const host = createFakeHostEvents();
    start(host);
    await host.emit("thread.created", thread("thr_1", 3));
    await host.emit("thread.created", thread("thr_1", 4));
    await host.emit("thread.active", thread("thr_1", 3));
    expect(rows().map((r) => r.source_key)).toEqual([
      "bb:thread.active:thr_1:3", "bb:thread.created:thr_1:3", "bb:thread.created:thr_1:4",
    ]);
  });

  it("(2) все имена B5 регистрируются на хосте ДО запуска сверки (порядок записан двойником)", () => {
    const host = createFakeHostEvents();
    start(host);
    expect(host.log).toEqual([...B5_NAMES.map((name) => ({ kind: "event", name })), { kind: "mark", name: "reconciliation" }]);
  });

  it("имя, которое хост не принял, пропускается с записью в adapter_capability; остальные работают, сверка стартует", async () => {
    const host = createFakeHostEvents({ refuseEvents: ["experimental_thread.settled", "message.cancelled"] });
    const { result, capabilities, logged } = start(host);
    expect(result.skipped).toEqual(["message.cancelled", "experimental_thread.settled"]);
    expect(result.registered.length).toBe(14);
    expect(capabilities.filter((c) => !c.available)).toEqual([
      { surface: "events.message.cancelled", available: false, detail: "unknown event name: message.cancelled" },
      { surface: "events.experimental_thread.settled", available: false, detail: "unknown event name: experimental_thread.settled" },
    ]);
    expect(capabilities.filter((c) => c.available).length).toBe(14);
    expect(capabilities[0]).toEqual({ surface: "events.thread.created", available: true, detail: "registered" });
    expect(logged).toEqual([]);
    expect(host.log.at(-1)).toEqual({ kind: "mark", name: "reconciliation" });
    await host.emit("thread.idle", thread("thr_1", 1));
    expect(rows().length).toBe(1);
  });

  it("(3, адаптер) intake не регистрирует хук: у двойника ноль регистраций хуков", () => {
    const host = createFakeHostEvents();
    start(host);
    expect(host.registrations.hooks()).toEqual([]);
  });

  it("(5) событие после перезагрузки плагина не воспроизводится: inbox не пополнился; пропуск закрывает сверка (P3D-01)", async () => {
    const host = createFakeHostEvents();
    start(host);
    await host.emit("thread.created", thread("thr_1", 3));
    host.unloadPlugin();
    expect(await host.emit("thread.archived", thread("thr_1", 4))).toBe(0);
    expect(rows().map((r) => r.source_key)).toEqual(["bb:thread.created:thr_1:3"]);
  });

  it("негатив: запись отказала (безопасный режим) — обработчик не бросает, отказ пишется в журнал", async () => {
    const host = createFakeHostEvents();
    const locked = createUnitOfWork(st.port, () => "schema_too_new");
    const { logged } = start(host, { uow: locked });
    await expect(host.emit("thread.created", thread("thr_1", 3))).resolves.toBe(1);
    expect(rows()).toEqual([]);
    expect(logged.length).toBe(1);
    expect(logged[0]).toMatch(/^event thread\.created not stored: /);
  });

  it("негатив: сверка, которая бросает, не отменяет уже сделанные регистрации и не бросает из start", () => {
    const host = createFakeHostEvents();
    const { logged } = start(host, {
      startReconciliation: () => {
        throw new Error("no reconcile");
      },
    });
    expect(host.registrations.events().length).toBe(16);
    expect(logged).toEqual(["reconciliation start failed: no reconcile"]);
  });
});

describe("R-02: startEventIntake тотален", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  });
  afterEach(() => st.close());

  function run(host: ReturnType<typeof createFakeHostEvents>, recordCapability: (c: CapabilityRecord) => void, log: (l: string) => void = () => undefined) {
    const port = createEventsPort({ events: host.events, now: () => 1, log: () => undefined });
    return startEventIntake({
      events: port, uow: createUnitOfWork(st.port, () => null), now: () => 1, newId: () => "id", recordCapability, log,
      startReconciliation: () => host.mark("reconciliation"),
    });
  }

  it("бросающий recordCapability: все 16 имён зарегистрированы, сверка запущена, сбои возвращены в результате", () => {
    const host = createFakeHostEvents({ refuseEvents: ["message.cancelled"] });
    const result = run(host, () => { throw new Error("no table"); });
    expect(host.registrations.events().length).toBe(15);
    expect(host.log.at(-1)).toEqual({ kind: "mark", name: "reconciliation" });
    expect(result.registered.length).toBe(15);
    expect(result.skipped).toEqual(["message.cancelled"]);
    expect(result.capabilityFailures.length).toBe(16);
    expect(result.capabilityFailures[0]).toEqual({ surface: "events.thread.created", error: "no table" });
    expect(result.capabilityFailures[10]).toEqual({ surface: "events.message.cancelled", error: "no table" });
  });

  it("сбой только на непринятом имени: остальные записи сделаны, сбой виден одной строкой", () => {
    const host = createFakeHostEvents({ refuseEvents: ["thread.created"] });
    const seen: string[] = [];
    const result = run(host, (c) => {
      if (!c.available) throw new Error("db locked");
      seen.push(c.surface);
    });
    expect(seen.length).toBe(15);
    expect(result.capabilityFailures).toEqual([{ surface: "events.thread.created", error: "db locked" }]);
    expect(host.log.at(-1)).toEqual({ kind: "mark", name: "reconciliation" });
  });

  it("сбой записи — и в журнал; бросающий журнал и значение без прототипа тоже не прерывают старт", () => {
    const host = createFakeHostEvents();
    const logged: string[] = [];
    run(host, () => { throw new Error("x"); }, (l) => logged.push(l));
    expect(logged.length).toBe(16);
    expect(logged[0]).toBe("adapter_capability not recorded for events.thread.created: x");
    const host2 = createFakeHostEvents();
    const result = run(host2, () => { throw Object.create(null); }, () => { throw new Error("log down"); });
    expect(host2.registrations.events().length).toBe(16);
    expect(result.capabilityFailures[0]).toEqual({ surface: "events.thread.created", error: "unprintable error" });
    expect(host2.log.at(-1)).toEqual({ kind: "mark", name: "reconciliation" });
  });

  it("без сбоев capabilityFailures пуст", () => {
    expect(run(createFakeHostEvents(), () => undefined).capabilityFailures).toEqual([]);
  });
});

describe("обработчики событий без доменной логики и без хостовых запусков", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  it("негатив: в events.ts и dispatch-hook.ts нет вызовов threads.* и импорта адаптера потоков", () => {
    for (const file of ["events.ts", "dispatch-hook.ts"]) {
      const text = readFileSync(resolve(dir, file), "utf8");
      expect(text, file).not.toMatch(/\.threads\b|\bspawn\w*\(|\bsendToThread\(|\.\/threads\.ts/);
    }
  });
});
