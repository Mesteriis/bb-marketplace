import { describe, expect, it, vi } from "vitest";
import type { PaneStatus } from "../ports.ts";
import { applySnapshot, beginEdit, createOptimistic, visibleOf } from "./optimistic.ts";
import { areaStatus, createDataSync, dataSyncOf } from "./use-data.ts";
import { createUiStore } from "./view-state.ts";

const T0 = Date.parse("2026-12-19T11:03:00Z");
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Snap { rev: number; cards: string[] }

/** Fake clock and timers: `advance` fires the interval once per period and lets promises settle. */
function fakeTime() {
  let now = T0;
  const timers = new Set<{ ms: number; next: number; fn: () => void }>();
  return {
    now: () => now,
    active: () => timers.size,
    /** The wall clock is set back or forward; intervals keep firing by elapsed time. */
    jump(ms: number) {
      now += ms;
      for (const timer of timers) timer.next += ms;
    },
    scheduler: {
      every(ms: number, fn: () => void) {
        const timer = { ms, next: now + ms, fn };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
    },
    /** Timers stood still (sleep, background tab): the clock jumps, then each interval fires once. */
    async wake(at: number) {
      now = at;
      for (const timer of timers) {
        timer.next = now + timer.ms;
        timer.fn();
      }
      await flush();
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].sort((a, b) => a.next - b.next)[0];
        if (due === undefined || due.next > end) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

function fakeSource(first: Snap = { rev: 1, cards: ["a"] }) {
  let server = first;
  let mode: "ok" | "fail" | "hang" = "ok";
  const held: Array<{ ok: () => void; fail: () => void }> = [];
  const source = {
    calls: 0,
    set: (next: Snap) => { server = next; },
    mode: (next: "ok" | "fail" | "hang") => { mode = next; },
    held,
    fetch(): Promise<Snap> {
      source.calls += 1;
      const answer = server;
      if (mode === "ok") return Promise.resolve(answer);
      if (mode === "fail") return Promise.reject(new Error("ECONNRESET"));
      return new Promise((resolve, reject) => { held.push({ ok: () => resolve(answer), fail: () => reject(new Error("late")) }); });
    },
  };
  return source;
}

async function rig(first?: Snap) {
  const time = fakeTime();
  const source = fakeSource(first);
  const store = createUiStore();
  const applied: Array<[number, boolean]> = [];
  const sync = createDataSync<Snap>({
    source, store, now: time.now, scheduler: time.scheduler,
    apply: (snap, info) => { applied.push([snap.rev, info.reconnected]); },
  });
  const stop = sync.connect();
  await flush();
  const state = () => store.get().connection?.state ?? "не подключено";
  return { time, source, store, sync, stop, applied, state };
}

describe("heartbeat и состояние связи", () => {
  it("до первого ответа — «не подключено», не live", async () => {
    const time = fakeTime();
    const source = fakeSource();
    source.mode("hang");
    const store = createUiStore();
    createDataSync({ source, store, now: time.now, scheduler: time.scheduler, apply: () => undefined }).connect();
    await time.advance(120_000);
    expect(store.get().connection).toBeNull();
  });
  it("успешный ответ — live, lastConfirmedAt = время ответа", async () => {
    const r = await rig();
    expect(r.store.get().connection).toEqual({ state: "live", lastConfirmedAt: new Date(T0) });
  });
  it("сверка каждые 15 с двигает lastConfirmedAt", async () => {
    const r = await rig();
    await r.time.advance(14_999);
    expect(r.source.calls).toBe(1);
    await r.time.advance(1);
    expect(r.source.calls).toBe(2);
    expect(r.store.get().connection).toEqual({ state: "live", lastConfirmedAt: new Date(T0 + 15_000) });
  });
  it("нет ответа 45 с → lost: на 44 000 мс ещё live, на 45 000 мс lost с прежним временем", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(44_999);
    expect(r.state()).toBe("live");
    await r.time.advance(1);
    expect(r.store.get().connection).toEqual({ state: "lost", lastConfirmedAt: new Date(T0) });
  });
  it("за 60 с после первого ответа — ещё 4 сверки", async () => {
    const r = await rig();
    await r.time.advance(60_000);
    expect(r.source.calls).toBe(5);
  });
  it("lastConfirmedAt — время ответа, а не отправки запроса", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(25_000);
    r.source.held[0]!.ok(); // отправлен на 15-й секунде
    await flush();
    expect(r.store.get().connection).toEqual({ state: "live", lastConfirmedAt: new Date(T0 + 25_000) });
  });
  it.each([
    [59_999, 2],
    [60_000, 1],
  ])("ответ возрастом до порога подтверждает, ровно порог — нет (получен на %i мс)", async (at, applied) => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(at);
    r.source.held[0]!.ok(); // отправлен на 15-й секунде
    await flush();
    expect(r.applied).toHaveLength(applied);
  });
  it("apply бросил — это неудачная сверка: не live, время прежнее, ошибка сообщена", async () => {
    const time = fakeTime();
    const source = fakeSource();
    const store = createUiStore();
    const report = vi.fn();
    const seen: boolean[] = [];
    let broken = false;
    const sync = createDataSync<Snap>({
      source, store, report, now: time.now, scheduler: time.scheduler,
      apply: (_snap, info) => { if (broken) throw new Error("форма ответа"); seen.push(info.reconnected); },
    });
    sync.connect();
    await flush();
    broken = true;
    sync.realtime("reconnecting");
    sync.realtime("connected");
    await flush();
    expect(store.get().connection).toEqual({ state: "stale", lastConfirmedAt: new Date(T0) });
    expect(report).toHaveBeenCalledWith(new Error("форма ответа"));
    await time.advance(45_000);
    expect(store.get().connection!.state).toBe("lost");
    broken = false;
    await time.advance(15_000);
    expect(store.get().connection!.state).toBe("live");
    expect(seen).toEqual([false, true]); // пометка переподключения не потеряна на неудачном apply
  });
  it("открытый вопрос ревью 12: обрыв realtime не закончен, а сверка успешна — снова live (подтверждает сверка, T1201)", async () => {
    const r = await rig();
    r.sync.realtime("reconnecting");
    expect(r.state()).toBe("stale");
    await r.time.advance(15_000);
    expect(r.state()).toBe("live");
  });
  it("часы переведены назад: сверка не замолкает до прежнего времени, а неудачная снимает live", async () => {
    const r = await rig();
    r.time.jump(-3_600_000);
    r.source.mode("fail");
    await r.time.advance(1_000);
    expect([r.source.calls, r.state()]).toEqual([2, "stale"]);
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("неудачная сверка → stale, затем по порогу lost; восстановление → live", async () => {
    const r = await rig();
    r.source.mode("fail");
    await r.time.advance(15_000);
    expect(r.state()).toBe("stale");
    await r.time.advance(31_000);
    expect(r.state()).toBe("lost");
    r.source.mode("ok");
    await r.time.advance(15_000);
    expect(r.state()).toBe("live");
  });
  it("обрыв realtime → stale; первое соединение (connecting → connected) не считается переподключением", async () => {
    const r = await rig();
    r.sync.realtime("connecting");
    r.sync.realtime("connected");
    await flush();
    expect([r.state(), r.source.calls]).toEqual(["live", 1]);
    r.sync.realtime("reconnecting");
    expect(r.state()).toBe("stale");
  });
  it("ответ на запрос старше порога не подтверждает связь и не заменяет данные; свежий — подтверждает", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(61_000);
    r.source.held[0]!.ok(); // отправлен на 15-й секунде, ему 46 с
    await flush();
    expect(r.state()).toBe("lost");
    expect(r.applied).toHaveLength(1);
    r.source.held.at(-1)!.ok();
    await flush();
    expect(r.state()).toBe("live");
  });
  it("опоздавший отказ старого запроса не гасит более новое подтверждение", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.source.mode("ok");
    await r.time.advance(15_000);
    r.source.held[0]!.fail();
    await flush();
    expect(r.state()).toBe("live");
  });
  it("опоздавший успех старого запроса не заменяет более новые данные", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.source.set({ rev: 2, cards: ["b"] });
    r.source.mode("ok");
    await r.time.advance(15_000);
    r.source.held[0]!.ok();
    await flush();
    expect(r.applied.map(([rev]) => rev)).toEqual([1, 2]);
  });
  it("источник, бросающий синхронно, — это неудачная сверка, а не падение", async () => {
    const r = await rig();
    r.source.fetch = () => { throw new Error("sync"); };
    await r.time.advance(15_000);
    expect(r.state()).toBe("stale");
  });
  it("отключение всех потребителей: запросов больше нет, поздний ответ ничего не меняет", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.stop();
    r.source.held[0]!.ok();
    await flush();
    await r.time.advance(3_600_000);
    expect([r.source.calls, r.applied.length, r.time.active()]).toEqual([2, 1, 0]);
  });
  it("без действующей сверки состояние stale и не стареет: lost без наблюдения не наступает", async () => {
    const r = await rig();
    r.stop();
    expect(r.state()).toBe("stale");
    await r.time.advance(3_600_000);
    expect(r.store.get().connection).toEqual({ state: "stale", lastConfirmedAt: new Date(T0) });
    expect([r.source.calls, r.time.active()]).toEqual([1, 0]);
  });
  it("уход до первого ответа не оставляет таймера", async () => {
    const time = fakeTime();
    const source = fakeSource();
    source.mode("hang");
    const sync = createDataSync({ source, store: createUiStore(), now: time.now, scheduler: time.scheduler, apply: () => undefined });
    sync.connect()();
    await time.advance(1_000);
    expect(time.active()).toBe(0);
  });
  it("два потребителя — один таймер и один запрос; таймер жив, пока есть хоть один", async () => {
    const r = await rig();
    const second = r.sync.connect();
    expect([r.time.active(), r.source.calls]).toEqual([1, 1]);
    r.stop();
    expect([r.time.active(), r.state()]).toEqual([1, "live"]);
    second();
    expect(r.state()).toBe("stale");
  });
  it("повторное подключение через час не объявляет старое ни live, ни lost и отсчитывает порог от себя", async () => {
    const r = await rig();
    r.stop();
    await r.time.advance(3_600_000);
    r.source.mode("hang");
    r.sync.connect();
    expect(r.state()).toBe("stale");
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
});

describe("восстановление по ревизии", () => {
  it("ответ прошлого наблюдения после переоткрытия не делает связь живой и не заменяет данные", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.stop();
    r.sync.connect();
    r.source.held[0]!.ok(); // запрос прежнего наблюдения
    await flush();
    expect([r.state(), r.applied.length]).toEqual(["stale", 1]);
    r.source.held[1]!.ok();
    await flush();
    expect([r.state(), r.applied.length]).toEqual(["live", 2]);
  });
  it("после одного обрыва следующий connected — уже не переподключение", async () => {
    const r = await rig();
    r.sync.realtime("reconnecting");
    r.sync.realtime("connected");
    await flush();
    r.sync.realtime("connected");
    await flush();
    expect(r.source.calls).toBe(2);
    await r.time.advance(15_000);
    expect(r.applied.at(-1)).toEqual([1, false]);
  });
  it("после переподключения сразу запрашивается ревизия, снимок помечен reconnected", async () => {
    const r = await rig();
    r.sync.realtime("reconnecting");
    r.source.set({ rev: 5, cards: ["z"] });
    r.sync.realtime("connected");
    await flush();
    expect(r.applied).toEqual([[1, false], [5, true]]);
    expect(r.state()).toBe("live");
  });
  it("запрос, отправленный до переподключения, после него не принимается", async () => {
    const r = await rig();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.sync.realtime("reconnecting");
    r.sync.realtime("connected");
    r.source.held[0]!.ok();
    await flush();
    expect(r.applied).toHaveLength(1);
    r.source.held[1]!.ok();
    await flush();
    expect(r.applied.at(-1)).toEqual([1, true]);
  });
  it("восстановление из lost без сигнала realtime тоже помечено reconnected; пометка не теряется при сбое", async () => {
    const r = await rig();
    r.source.mode("fail");
    await r.time.advance(46_000);
    expect(r.state()).toBe("lost");
    r.source.mode("ok");
    await r.time.advance(15_000);
    expect(r.applied.at(-1)).toEqual([1, true]);
    await r.time.advance(15_000);
    expect(r.applied.at(-1)).toEqual([1, false]);
  });
  it("потерянное уведомление: следующая сверка приносит новую ревизию", async () => {
    const r = await rig();
    r.source.set({ rev: 2, cards: ["a", "b"] });
    await r.time.advance(15_000);
    expect(r.applied.at(-1)).toEqual([2, false]);
  });
  it("сигнал realtime запрашивает сразу; сигнал во время запроса даёт ещё один запрос после него", async () => {
    const r = await rig();
    r.source.mode("hang");
    r.sync.signal();
    r.sync.signal();
    r.sync.signal();
    expect(r.source.calls).toBe(2);
    r.source.mode("ok");
    r.source.set({ rev: 2, cards: [] });
    r.source.held[0]!.ok();
    await flush();
    expect(r.source.calls).toBe(3);
    expect(r.applied.at(-1)).toEqual([2, false]);
  });
  it("зависший запрос перекрывается очередной сверкой, после неё сигналы снова немедленные", async () => {
    const r = await rig();
    r.source.mode("hang");
    r.sync.signal();
    r.sync.signal();
    expect(r.source.calls).toBe(2);
    r.source.mode("ok");
    await r.time.advance(15_000);
    expect(r.source.calls).toBe(3);
    r.sync.signal();
    expect(r.source.calls).toBe(4);
  });
  it("в lost неудачные сверки не перерисовывают данные", async () => {
    const r = await rig();
    r.source.mode("fail");
    await r.time.advance(120_000);
    expect(r.state()).toBe("lost");
    expect(r.applied).toEqual([[1, false]]);
  });
  it("без подключения сигнал и realtime ничего не запрашивают", () => {
    const fetch = vi.fn(async () => ({ rev: 1 }));
    const time = fakeTime();
    const sync = createDataSync({ source: { fetch }, store: createUiStore(), now: time.now, scheduler: time.scheduler, apply: () => undefined });
    sync.signal();
    sync.realtime("reconnecting");
    sync.realtime("connected");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("проверки (3) и (4): сверка вместе с оптимистичными изменениями", () => {
  async function screen() {
    const time = fakeTime();
    const source = fakeSource({ rev: 3, cards: ["a"] });
    const store = createUiStore();
    let data = createOptimistic<string[]>({ rev: 0, value: [] });
    const sync = createDataSync<Snap>({
      source, store, now: time.now, scheduler: time.scheduler,
      apply: (snap, info) => { data = applySnapshot(data, { rev: snap.rev, value: snap.cards }, info); },
    });
    sync.connect();
    await flush();
    const edit = () => { data = beginEdit(data, { id: "c1", apply: (cards) => [...cards, "моя"] }, store.get().connection)!; };
    return { time, source, store, sync, edit, data: () => data };
  }
  it("(3) переподключение запрашивает ревизию, заменяет данные и откатывает правку с устаревшей rev", async () => {
    const r = await screen();
    r.edit();
    r.sync.realtime("reconnecting");
    r.source.set({ rev: 4, cards: ["чужая"] });
    r.sync.realtime("connected");
    await flush();
    expect(visibleOf(r.data())).toEqual({ value: ["чужая"], pending: [] });
    expect(r.data().rollbacks).toEqual([{ id: "c1", reason: { key: "error.rev_conflict", params: { expected: 3, actual: 4 } } }]);
  });
  it("(4) уведомление потеряно: сохранённое на сервере восстанавливается по ревизии очередной сверкой", async () => {
    const r = await screen();
    r.source.set({ rev: 4, cards: ["a", "сохранено"] });
    await r.time.advance(15_000);
    expect(r.data().confirmed).toEqual({ rev: 4, value: ["a", "сохранено"] });
  });
  it("негативная: в lost данные остаются последними подтверждёнными и новая правка не начинается", async () => {
    const r = await screen();
    r.source.set({ rev: 9, cards: ["не подтверждено"] });
    r.source.mode("fail");
    await r.time.advance(60_000);
    expect(r.data().confirmed).toEqual({ rev: 3, value: ["a"] });
    expect(beginEdit(r.data(), { id: "c2", apply: (c) => c }, r.store.get().connection)).toBeNull();
  });
});

describe("одна сверка на хранилище (P4-02b)", () => {
  function shared() {
    const time = fakeTime();
    const source = fakeSource();
    const store = createUiStore();
    const options = { store, source, now: time.now, scheduler: time.scheduler };
    return { time, source, store, options };
  }
  it("два обращения к одному хранилищу — один объект, первый источник выигрывает; другое хранилище — своя сверка", async () => {
    const r = shared();
    const other = fakeSource({ rev: 9, cards: [] });
    const first = dataSyncOf(r.options);
    expect(dataSyncOf({ ...r.options, source: other })).toBe(first);
    expect(dataSyncOf({ ...r.options, store: createUiStore() })).not.toBe(first);
    first.connect();
    await flush();
    expect([r.source.calls, other.calls]).toEqual([1, 0]);
  });
  it("две смонтированные области: за 60 с — 4 запроса сверки", async () => {
    const r = shared();
    dataSyncOf(r.options).connect();
    dataSyncOf(r.options).connect();
    await flush();
    await r.time.advance(60_000);
    expect(r.source.calls - 1).toBe(4);
  });
  it("закрыта одна из двух областей: связь остаётся live, сверка идёт (проба Е ревью T1208)", async () => {
    const r = shared();
    const closeBoard = dataSyncOf(r.options).connect();
    dataSyncOf(r.options).connect();
    await flush();
    closeBoard();
    expect(r.store.get().connection!.state).toBe("live");
    await r.time.advance(15_000);
    expect([r.source.calls, r.store.get().connection!.state]).toEqual([2, "live"]);
  });
  it("сбой загрузки области при успешной сверке: связь live, у области staleError", async () => {
    const r = shared();
    dataSyncOf(r.options).connect();
    await flush();
    const board = areaStatus({ hasSource: true, data: ["a"], error: { details: "ECONNRESET" }, isEmpty: (d) => d.length === 0 });
    expect(board).toEqual({ kind: "ready", staleError: { details: "ECONNRESET" } });
    expect(r.store.get().connection!.state).toBe("live");
  });
  it("принятый ответ кладёт ревизию в хранилище; та же ревизия ничего не меняет", async () => {
    const r = shared();
    r.source.set({ rev: 3, cards: [] });
    dataSyncOf(r.options).connect();
    await flush();
    expect(r.store.get().revision).toBe(3);
    const seen: Array<number | null> = [];
    let previous = r.store.get().revision;
    r.store.subscribe(() => {
      if (r.store.get().revision !== previous) seen.push((previous = r.store.get().revision));
    });
    await r.time.advance(15_000);
    r.source.set({ rev: 4, cards: [] });
    await r.time.advance(15_000);
    expect(seen).toEqual([4]);
  });
  it("неудачная сверка ревизию не трогает", async () => {
    const r = shared();
    dataSyncOf(r.options).connect();
    await flush();
    r.source.set({ rev: 7, cards: [] });
    r.source.mode("fail");
    await r.time.advance(15_000);
    expect(r.store.get().revision).toBe(1);
  });
});

describe("возврат на вкладку и пробуждение (P4-02b)", () => {
  const watched = async () => {
    const r = await rig();
    const states: string[] = [];
    r.store.subscribe(() => states.push(r.state()));
    return { ...r, states };
  };
  it("возврат через час: stale, ещё 44 999 мс — stale, ещё 1 мс — lost; live без ответа не появляется", async () => {
    const r = await watched();
    r.stop();
    await r.time.advance(3_600_000);
    expect([r.state(), r.time.active(), r.source.calls]).toEqual(["stale", 0, 1]);
    r.source.mode("hang");
    r.sync.connect();
    expect(r.state()).toBe("stale");
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
    expect(r.states).not.toContain("live");
  });
  it("lost при наблюдении, ушли и вернулись: stale, lost не раньше 45 000 мс нового наблюдения", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(45_000);
    expect(r.state()).toBe("lost");
    r.stop();
    expect(r.state()).toBe("stale");
    r.sync.connect();
    expect(r.state()).toBe("stale");
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
    expect(r.states).not.toContain("live");
  });
  it("из lost без ухода наблюдение не начинается заново: realtime и сомнение состояние не меняют", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(45_000);
    r.sync.realtime("reconnecting");
    expect(r.state()).toBe("lost");
  });
  it("сон: один тик через час — stale и один запрос; ответа нет — lost ровно через 45 с после пробуждения", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.wake(T0 + 3_600_000);
    expect([r.state(), r.source.calls]).toEqual(["stale", 2]);
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
    expect(r.states).not.toContain("live");
  });
  it("сон и ответ пришёл: live, lost не появлялся", async () => {
    const r = await watched();
    await r.time.wake(T0 + 3_600_000);
    expect(r.state()).toBe("live");
    expect(r.states).toEqual(["stale", "live"]);
  });
  it.each([
    [14_999, ["live"], 1],
    [15_000, ["stale", "live"], 2],
  ])("разрыв тиков %i мс", async (gap, states, calls) => {
    const r = await watched();
    await r.time.wake(T0 + gap);
    expect([r.states.filter((s, i) => s !== r.states[i - 1]), r.source.calls]).toEqual([gap === 14_999 ? [] : states, calls]);
  });
  it("ответ запроса, отправленного до сна, после пробуждения не принимается", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(15_000);
    await r.time.wake(T0 + 35_000);
    r.source.held[0]!.ok();
    await flush();
    expect([r.state(), r.applied.length]).toEqual(["stale", 1]);
  });
});

describe("признак переподключения после возврата и сна (проверка (12))", () => {
  async function screen() {
    const time = fakeTime();
    const source = fakeSource({ rev: 3, cards: ["a"] });
    const store = createUiStore();
    let data = createOptimistic<string[]>({ rev: 0, value: [] });
    const seen: boolean[] = [];
    const sync = createDataSync<Snap>({
      source, store, now: time.now, scheduler: time.scheduler,
      apply: (snap, info) => { seen.push(info.reconnected); data = applySnapshot(data, { rev: snap.rev, value: snap.cards }, info); },
    });
    const stop = sync.connect();
    await flush();
    data = beginEdit(data, { id: "c1", apply: (cards) => [...cards, "моя"] }, store.get().connection)!;
    return { time, source, sync, stop, seen, data: () => data };
  }
  const CONFLICT = [{ id: "c1", reason: { key: "error.rev_conflict", params: { expected: 3, actual: 4 } } }];
  it("самое первое наблюдение — reconnected: false", async () => {
    expect((await screen()).seen).toEqual([false]);
  });
  it("после возврата первый снимок — reconnected: true, правка без ответа откатывается", async () => {
    const r = await screen();
    r.stop();
    r.source.set({ rev: 4, cards: ["чужая"] });
    r.sync.connect();
    await flush();
    expect(r.seen).toEqual([false, true]);
    expect(r.data().rollbacks).toEqual(CONFLICT);
  });
  it("после разрыва тиков — то же", async () => {
    const r = await screen();
    r.source.set({ rev: 4, cards: ["чужая"] });
    await r.time.wake(T0 + 3_600_000);
    expect(r.seen).toEqual([false, true]);
    expect(r.data().rollbacks).toEqual(CONFLICT);
  });
  it("возврат без прежнего подтверждения — reconnected: false", async () => {
    const time = fakeTime();
    const source = fakeSource();
    const seen: boolean[] = [];
    source.mode("hang");
    const sync = createDataSync<Snap>({ source, store: createUiStore(), now: time.now, scheduler: time.scheduler, apply: (_s, info) => seen.push(info.reconnected) });
    sync.connect()();
    source.mode("ok");
    sync.connect();
    await flush();
    expect(seen).toEqual([false]);
  });
});

describe("счётчик переподключений (T1229 А2)", () => {
  async function counted() {
    const time = fakeTime();
    const source = fakeSource({ rev: 3, cards: [] });
    const store = createUiStore();
    const sync = dataSyncOf({ store, source, now: time.now, scheduler: time.scheduler });
    const seen: Array<[number | null, number]> = [];
    let last = "null,0";
    store.subscribe(() => {
      const { revision, reconnects } = store.get();
      if (`${revision},${reconnects}` !== last) {
        last = `${revision},${reconnects}`;
        seen.push([revision, reconnects]);
      }
    });
    const stop = sync.connect();
    await flush();
    return { time, source, store, sync, stop, seen };
  }
  it("начально 0; первое наблюдение и повторные ответы его не меняют", async () => {
    expect(createUiStore().get().reconnects).toBe(0);
    const r = await counted();
    await r.time.advance(30_000);
    expect([r.source.calls, r.store.get().reconnects, r.seen]).toEqual([3, 0, [[3, 0]]]);
  });
  it("возврат после подтверждения — 1, ревизия и счётчик одним уведомлением", async () => {
    const r = await counted();
    r.stop();
    r.source.set({ rev: 4, cards: [] });
    r.sync.connect();
    await flush();
    expect(r.seen).toEqual([[3, 0], [4, 1]]);
    await r.time.advance(30_000);
    expect(r.store.get().reconnects).toBe(1);
  });
  it("разрыв тиков — ещё +1, и при той же ревизии", async () => {
    const r = await counted();
    r.stop();
    r.sync.connect();
    await flush();
    await r.time.wake(T0 + 3_600_000);
    expect(r.seen).toEqual([[3, 0], [3, 1], [3, 2]]);
  });
  it("возврат без прежнего подтверждения — 0", async () => {
    const time = fakeTime();
    const source = fakeSource();
    const store = createUiStore();
    source.mode("hang");
    const sync = dataSyncOf({ store, source, now: time.now, scheduler: time.scheduler });
    sync.connect()();
    source.mode("ok");
    sync.connect();
    await flush();
    expect([store.get().revision, store.get().reconnects]).toEqual([1, 0]);
  });
});

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set<() => void>();
  return {
    port: {
      isVisible: () => visible,
      onChange: (fn: () => void) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    },
    set(next: boolean) {
      visible = next;
      for (const listener of [...listeners]) listener();
    },
    listeners: () => listeners.size,
  };
}

/** The shell's one check over a fake clock, source and document. */
async function watched(initiallyVisible = true) {
  const time = fakeTime();
  const source = fakeSource();
  const store = createUiStore();
  const tab = fakeVisibility(initiallyVisible);
  const sync = dataSyncOf({ store, source, now: time.now, scheduler: time.scheduler, visibility: tab.port });
  const state = () => store.get().connection?.state ?? "не подключено";
  const stop = sync.connect();
  await flush();
  /** Changes of the link state after the first answer. */
  const states: string[] = [state()];
  store.subscribe(() => {
    if (states.at(-1) !== state()) states.push(state());
  });
  const show = async () => {
    tab.set(true);
    await flush();
  };
  return { time, source, store, tab, sync, stop, states, state, show, hide: () => tab.set(false), reconnects: () => store.get().reconnects };
}

describe("скрытая вкладка не наблюдает (T1233)", () => {
  it("1. скрытый час: ни таймера, ни запросов, ни переподключений; показ — один запрос и stale, ответ — live и 1", async () => {
    const r = await watched();
    await r.time.advance(1_000);
    r.hide();
    expect(r.time.active()).toBe(0);
    await r.time.advance(3_600_000);
    expect([r.source.calls, r.reconnects(), r.state()]).toEqual([1, 0, "live"]);
    r.source.mode("hang");
    await r.show();
    expect([r.source.calls, r.state()]).toEqual([2, "stale"]);
    r.source.held[0]!.ok();
    await flush();
    expect([r.state(), r.reconnects()]).toEqual(["live", 1]);
  });
  it("2. показ при молчащем сервере: 44 999 мс — stale, 45 000 мс — lost", async () => {
    const r = await watched();
    r.hide();
    await r.time.advance(3_600_000);
    r.source.mode("hang");
    await r.show();
    await r.time.advance(44_999);
    expect(r.state()).toBe("stale");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("3. короткое скрытие: live, без переподключения и внеочередного запроса; следующий — в 15 000 мс", async () => {
    const r = await watched();
    await r.time.advance(1_000);
    r.hide();
    await r.time.advance(9_000);
    await r.show();
    expect([r.state(), r.reconnects(), r.source.calls]).toEqual(["live", 0, 1]);
    await r.time.advance(4_999);
    expect(r.source.calls).toBe(1);
    await r.time.advance(1);
    expect([r.source.calls, r.states.includes("stale")]).toEqual([2, false]);
  });
  it.each([
    [14_999, 1, false],
    [15_000, 2, true],
  ])("4. граница: скрытие на %i мс", async (hidden, calls, renewed) => {
    const r = await watched();
    r.hide();
    await r.time.advance(hidden);
    await r.show();
    expect([r.source.calls, r.states.includes("stale")]).toEqual([calls, renewed]);
    // Первый тик после показа: продолжение лишь шлёт запрос по расписанию и наблюдение заново не начинает.
    await r.time.advance(1_000);
    expect([r.source.calls, r.reconnects()]).toEqual([2, renewed ? 1 : 0]);
  });
  it("повторное «скрыта» не сдвигает начало скрытия", async () => {
    const r = await watched();
    r.hide();
    await r.time.advance(10_000);
    r.hide();
    await r.time.advance(10_000);
    await r.show();
    expect([r.source.calls, r.states.includes("stale")]).toEqual([2, true]);
  });
  it("5. подключение при скрытой вкладке: запросов 0 и «Не подключено»; показ — один запрос", async () => {
    const r = await watched(false);
    await r.time.advance(3_600_000);
    expect([r.source.calls, r.state(), r.time.active()]).toEqual([0, "не подключено", 0]);
    await r.show();
    expect([r.source.calls, r.state(), r.reconnects()]).toEqual([1, "live", 0]);
  });
  async function hiddenWithOneOutstanding() {
    const r = await watched();
    r.source.set({ rev: 2, cards: [] });
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.sync.signal();
    r.hide();
    return r;
  }
  it("ответ, пришедший при скрытой вкладке, ничего не меняет, а отложенный сигнал запроса не шлёт", async () => {
    const r = await hiddenWithOneOutstanding();
    r.source.held[0]!.ok();
    await flush();
    r.sync.signal();
    expect([r.source.calls, r.store.get().revision]).toEqual([2, 1]);
    expect(r.store.get().connection).toEqual({ state: "live", lastConfirmedAt: new Date(T0) });
  });
  it("сбой запроса при скрытой вкладке состояние не меняет", async () => {
    const r = await hiddenWithOneOutstanding();
    r.source.held[0]!.fail();
    await flush();
    expect([r.source.calls, r.state()]).toEqual([2, "live"]);
  });
  it.each([
    ["долгое", 3_600_000],
    ["короткое", 5_000],
  ])("9. скрытие (%s) и обрыв realtime вместе: запросов при скрытой нет, переподключение одно", async (_name, hidden) => {
    const r = await watched();
    await r.time.advance(1_000);
    r.hide();
    r.sync.realtime("reconnecting");
    r.sync.realtime("connected");
    await flush();
    expect(r.source.calls).toBe(1);
    await r.time.advance(hidden);
    await r.show();
    await r.time.advance(15_000);
    expect([r.state(), r.reconnects()]).toEqual(["live", 1]);
  });
  it("отключённая сверка не слушает видимость и на показ не отвечает", async () => {
    const r = await watched();
    r.hide();
    r.stop();
    expect([r.tab.listeners(), r.state()]).toEqual([0, "stale"]);
    await r.show();
    expect([r.source.calls, r.time.active()]).toEqual([1, 0]);
  });
});

describe("разрыв тиков без подтверждения не начинает наблюдение заново (T1233, правило 2)", () => {
  it("6. редкие тики, сервер молчит: 60 000 мс — stale и запрос, 120 000 мс — lost без переподключения", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.wake(T0 + 60_000);
    expect([r.state(), r.source.calls]).toEqual(["stale", 2]);
    await r.time.wake(T0 + 120_000);
    expect([r.state(), r.reconnects()]).toEqual(["lost", 0]);
  });
  it("7. редкие тики, сервер отвечает, час: lost ни разу, после каждого ответа live", async () => {
    const r = await watched();
    const after: string[] = [];
    for (let minute = 1; minute <= 60; minute += 1) {
      await r.time.wake(T0 + minute * 60_000);
      after.push(r.state());
    }
    expect([after.filter((s) => s === "live").length, r.states.includes("lost")]).toEqual([60, false]);
  });
  it("8. сон при видимой вкладке: один тик через час — stale, ответ — live и 1; без ответа lost на 3 645 000 мс", async () => {
    const answered = await watched();
    await answered.time.wake(T0 + 3_600_000);
    expect([answered.states, answered.reconnects()]).toEqual([["live", "stale", "live"], 1]);
    const silent = await watched();
    silent.source.mode("hang");
    await silent.time.wake(T0 + 3_600_000);
    expect([silent.state(), silent.source.calls]).toEqual(["stale", 2]);
    await silent.time.advance(44_999);
    expect(silent.state()).toBe("stale");
    await silent.time.advance(1);
    expect(silent.state()).toBe("lost");
  });
});

describe("короткие скрытия подряд (T1231, находка 1)", () => {
  it("сценарий ревьюера: ответ в 0, скрытия 14,0–28,9 и 29,8–44,7 с — «Нет связи» нет, просроченный запрос уходит при показе", async () => {
    const r = await watched();
    await r.time.advance(14_000);
    r.hide();
    await r.time.advance(14_900); // 28 900
    await r.show();
    expect([r.source.calls, r.store.get().connection]).toEqual([2, { state: "live", lastConfirmedAt: new Date(T0 + 28_900) }]);
    await r.time.advance(900); // 29 800
    r.hide();
    await r.time.advance(14_900); // 44 700
    await r.show();
    expect([r.source.calls, r.store.get().connection]).toEqual([3, { state: "live", lastConfirmedAt: new Date(T0 + 44_700) }]);
    await r.time.advance(1_000); // 45 700: раньше здесь была плашка
    expect([r.states, r.reconnects()]).toEqual([["live"], 0]);
  });
  /** Ten times: hidden 14.9 s, shown 0.9 s — shorter than one tick. */
  async function flicker(r: Awaited<ReturnType<typeof watched>>) {
    const shown: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      r.hide();
      await r.time.advance(14_900);
      await r.show();
      shown.push(r.state());
      await r.time.advance(900);
    }
    return shown;
  }
  it("десять коротких скрытий, сервер отвечает: lost не наступает", async () => {
    const r = await watched();
    expect(await flicker(r)).toEqual(Array.from({ length: 10 }, () => "live"));
    expect(r.states).toEqual(["live"]);
  });
  it("21. тот же сценарий, после ответа в 0 мс сервер молчит: запросы уходят при показе, lost — на 75 700 мс (D354)", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(14_000);
    r.hide();
    await r.time.advance(14_900);
    await r.show();
    expect(r.source.calls).toBe(2);
    await r.time.advance(900);
    r.hide();
    await r.time.advance(14_900); // 44 700: видимого времени без подтверждения 14 900
    await r.show();
    await r.time.advance(30_999); // 75 699
    expect(r.state()).toBe("live");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("десять коротких скрытий, сервер молчит: видимые 9 с копятся, lost — ещё через 36 000 мс видимости", async () => {
    const r = await watched();
    r.source.mode("hang");
    expect(await flicker(r)).toEqual(Array.from({ length: 10 }, () => "live"));
    r.hide();
    await r.time.advance(14_900);
    await r.show();
    await r.time.advance(35_999);
    expect(r.state()).toBe("live");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("lost до скрытия и короткое скрытие: состояние не меняется", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(45_000);
    r.hide();
    await r.time.advance(5_000);
    await r.show();
    expect(r.state()).toBe("lost");
  });
});

/** The server answered at 0 and hangs since; times are milliseconds from that answer. */
async function hung() {
  const r = await watched();
  r.source.mode("hang");
  const to = (ms: number) => r.time.advance(T0 + ms - r.time.now());
  const hidden = async (from: number, until: number) => {
    await to(from);
    r.hide();
    await to(until);
    await r.show();
  };
  /** «lost» appears on the check at `ms` and not a millisecond before it. */
  const lostAt = async (ms: number) => {
    await to(ms - 1);
    expect(r.state()).not.toBe("lost");
    await to(ms);
    expect(r.state()).toBe("lost");
  };
  return { ...r, to, hidden, lostAt };
}

describe("порог по видимому времени внутри наблюдения (P4-02d, D354)", () => {
  it("(1) сервер молчит, два коротких скрытия: на тике 74 700 — нет, на 75 700 — lost и дальше lost", async () => {
    const r = await hung();
    await r.hidden(14_000, 28_900);
    await r.hidden(29_800, 44_700);
    await r.to(74_700);
    expect(r.state()).toBe("live");
    await r.lostAt(75_700);
    await r.to(89_700);
    expect(r.state()).toBe("lost");
  });
  it("(2) тот же сценарий, сервер отвечает: lost не наступает, переподключений 0", async () => {
    const r = await watched();
    await r.time.advance(14_000);
    r.hide();
    await r.time.advance(14_900);
    await r.show();
    await r.time.advance(900);
    r.hide();
    await r.time.advance(14_900);
    await r.show();
    await r.time.advance(45_000);
    expect([r.states, r.reconnects()]).toEqual([["live"], 0]);
  });
  it.each([
    ["видна 60 с, скрыта 10 с: lost на тике 45 000", [], 45_000],
    ["видна 40 с, скрыта 5 с: lost на тике 50 000", [[40_000, 45_000]], 50_000],
    ["видна 30 с, скрыта 10 с: lost на тике 55 000", [[30_000, 40_000]], 55_000],
    ["видна 20 с, скрыта 14 с: lost на тике 73 000", [[20_000, 34_000], [54_000, 68_000]], 73_000],
  ])("(3) %s", async (_name, hides, lost) => {
    const r = await hung();
    for (const [from, until] of hides as number[][]) await r.hidden(from!, until!);
    await r.lostAt(lost);
  });
  it("(4) четыре показа по 9 с и пятый без скрытия: на 84 000 — нет, на 85 000 — lost", async () => {
    const r = await hung();
    for (const from of [9_000, 28_000, 47_000, 66_000]) await r.hidden(from, from + 10_000);
    await r.lostAt(85_000);
  });
  it("(5) между наблюдениями не переносится: после 40 с молчания и скрытия на 15 с — stale, lost только на 100 000", async () => {
    const r = await hung();
    await r.hidden(40_000, 55_000);
    expect(r.state()).toBe("stale");
    await r.to(60_000);
    expect(r.state()).toBe("stale");
    await r.to(99_000);
    expect(r.state()).toBe("stale");
    await r.lostAt(100_000);
  });
  it("(6) подтверждение обнуляет накопленное: ответ в 30 000, скрытие на 5 с — на 79 000 нет, на 80 000 lost", async () => {
    const r = await hung();
    await r.to(30_000);
    r.source.held.at(-1)!.ok();
    await flush();
    await r.hidden(30_000, 35_000);
    await r.lostAt(80_000);
  });
  it("(6) скрытие до подтверждения после него не вычитается", async () => {
    const r = await hung();
    await r.hidden(5_000, 15_000);
    await r.to(30_000);
    r.source.held.at(-1)!.ok();
    await flush();
    await r.lostAt(75_000);
  });
  it.each([
    ["одно скрытие на 300 мс", [[10_000, 10_300]], 45_300],
    ["два скрытия, 300 и 400 мс", [[10_000, 10_300], [20_500, 20_900]], 45_900],
  ])("(6а) порог между тиками, %s", async (_name, hides, lost) => {
    const r = await hung();
    for (const [from, until] of hides) await r.hidden(from!, until!);
    await r.lostAt(lost);
  });
  it.each([
    ["(7) скрытие на 14 999 мс — продолжение с вычетом", 44_999, "live", 59_999],
    ["(7) скрытие на 15 000 мс — новое наблюдение с нуля", 45_000, "stale", 90_000],
  ])("%s", async (_name, shown, state, lost) => {
    const r = await hung();
    await r.hidden(30_000, shown);
    expect(r.state()).toBe(state);
    await r.lostAt(lost);
  });
  it("часы переведены назад во время скрытия: наблюдение считается от показа, скрытое не уменьшает порог", async () => {
    const r = await hung();
    await r.to(20_000);
    r.hide();
    r.time.jump(-3_600_000);
    await r.show();
    const shown = r.time.now();
    await r.time.advance(44_999);
    expect(r.state()).not.toBe("lost");
    await r.time.advance(1);
    expect([r.state(), r.time.now() - shown]).toEqual(["lost", 45_000]);
  });
  it("новое наблюдение не наследует накопленное скрытие: после 10 с скрытия и нового наблюдения с 45 000 — lost на 90 000", async () => {
    const r = await hung();
    await r.hidden(10_000, 20_000);
    await r.hidden(30_000, 45_000);
    await r.lostAt(90_000);
  });
  it("часы переведены назад при видимой вкладке: отсчёт с замеченного перевода, прежнее скрытие не вычитается", async () => {
    const r = await hung();
    await r.hidden(5_000, 15_000);
    await r.to(20_000);
    r.time.jump(-3_600_000);
    await r.time.advance(1_000);
    await r.time.advance(44_999);
    expect(r.state()).not.toBe("lost");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("часы переведены на 8 с назад во время скрытия: видимое молчание не теряется, lost — после 45 000 мс видимости", async () => {
    const r = await hung();
    await r.to(10_000);
    r.hide();
    r.time.jump(-8_000);
    await r.show();
    await r.time.advance(34_999);
    expect(r.state()).not.toBe("lost");
    await r.time.advance(1);
    expect(r.state()).toBe("lost");
  });
  it("негативные: при 40 разных чередованиях коротких скрытий lost — не раньше 45 000 мс видимого молчания и не позже чем через 999 мс", async () => {
    // Fixed seed: the same schedules on every run.
    let seed = 1354;
    const draw = (from: number, to: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return from + (seed % (to - from + 1));
    };
    for (let run = 0; run < 40; run += 1) {
      const r = await hung();
      let shownMs = 0;
      let at = 0;
      let visibleSince = 0;
      /** Visible time passed when «lost» appeared. */
      let lostAfter = -1;
      r.store.subscribe(() => {
        if (lostAfter < 0 && r.state() === "lost") lostAfter = shownMs + (r.time.now() - T0 - visibleSince);
      });
      for (let i = draw(0, 12); i > 0; i -= 1) {
        at += draw(1, 20_000);
        await r.to(at);
        r.hide();
        shownMs += at - visibleSince;
        at += draw(0, 14_999);
        await r.to(at);
        visibleSince = at;
        await r.show();
      }
      await r.to(at + 46_000);
      expect([run, lostAfter >= 45_000, lostAfter <= 45_999]).toEqual([run, true, true]);
      r.stop();
    }
  });
});

describe("отложенный сигнал и уход потребителей (T1231, выжившая мутация)", () => {
  it("сигнал ждал ответа, потребители ушли: ответ приходит, нового запроса нет", async () => {
    const r = await watched();
    r.source.mode("hang");
    await r.time.advance(15_000);
    r.sync.signal();
    r.stop();
    r.source.held[0]!.ok();
    await flush();
    expect([r.source.calls, r.time.active()]).toEqual([2, 0]);
  });
});

describe("18. область следит за счётчиком переподключений", () => {
  /** What a screen of P4-04 does: it remembers the counter it applied its last snapshot at. */
  function area(store: ReturnType<typeof createUiStore>) {
    let seen = store.get().reconnects;
    return (): boolean => {
      const reconnected = store.get().reconnects > seen;
      seen = store.get().reconnects;
      return reconnected;
    };
  }
  it("обе области получают reconnected: true, повторный снимок при том же счётчике — false", async () => {
    const r = await watched();
    const board = area(r.store);
    const projects = area(r.store);
    r.stop();
    r.sync.connect();
    await flush();
    expect([r.reconnects(), board(), projects(), board(), projects()]).toEqual([1, true, true, false, false]);
  });
});

describe("статусы области (T067)", () => {
  const retry = () => undefined;
  const q = (patch: object): PaneStatus =>
    areaStatus<string[]>({ hasSource: true, data: undefined, error: undefined, isEmpty: (d) => d.length === 0, onRetry: retry, ...patch });
  it("без источника — только unconnected, даже при пустых данных и ошибке", () => {
    expect(q({ hasSource: false, data: [] })).toEqual({ kind: "unconnected" });
    expect(q({ hasSource: false, error: { details: "x" } })).toEqual({ kind: "unconnected" });
  });
  it("первая загрузка → loading", () => expect(q({})).toEqual({ kind: "loading" }));
  it("loading → ready", () => expect(q({ data: ["a"] })).toEqual({ kind: "ready" }));
  it("loading → empty", () => expect(q({ data: [] })).toEqual({ kind: "empty" }));
  it("loading → error: только первая загрузка", () => {
    expect(q({ error: { details: "ECONNRESET" } })).toEqual({ kind: "error", details: "ECONNRESET", onRetry: retry });
  });
  it("ready + ошибка перезапроса → ready с плашкой, не error", () => {
    expect(q({ data: ["a"], error: { details: "ECONNRESET" } })).toEqual({ kind: "ready", staleError: { details: "ECONNRESET", onRetry: retry } });
  });
  it("empty + ошибка перезапроса → empty с плашкой, не error", () => {
    expect(q({ data: [], error: {} })).toEqual({ kind: "empty", staleError: { onRetry: retry } });
  });
});
