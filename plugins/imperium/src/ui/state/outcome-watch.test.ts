// D1136: пока сервер называет попытку в пути, окно перечитывает само. Время и видимость — подставные.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchReads } from "../rpc/read-watch.ts";
import { createOutcomeWatch, type OutcomeWatch } from "./outcome-watch.ts";
import { createRefresh } from "./refresh.ts";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

const task = (taskId: string, executionState: string, inFlight = false, attemptNo = 1) =>
  ({ taskId, attempt: { attemptNo, executionState, ...(inFlight ? { inFlight: true as const } : {}) } });
const SENDING = task("t1", "dispatching", true);

/** Окно: `server` — что отдаст следующее чтение; каждое чтение приносит снимок обратно наблюдателю. */
function window_(first = [SENDING]) {
  const state = { server: first, visible: true, open: true, reads: [] as number[], asked: 0 };
  const turned: (() => void)[] = [];
  const watch = createOutcomeWatch(
    () => {
      // Закрытая панель не читает: ревизия сменилась, а спросить некому.
      // `refresh.quiet` начинает перечитывание и тогда, когда читать некому.
      if (!state.open) return true;
      state.asked += 1;
      state.reads.push(Date.now() / 1000);
      watch.see(state.server);
      return true;
    },
    { isVisible: () => state.visible, onChange: (fn) => (turned.push(fn), () => undefined) },
    { started: () => state.asked, state: () => ({ pending: 0 }) },
  );
  watch.see(state.server);
  const turn = (visible: boolean): void => {
    state.visible = visible;
    for (const fn of turned) fn();
  };
  return { watch, state, turn, late: () => [...watch.late.get()], wait: (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000) };
}

describe("createOutcomeWatch", () => {
  it("читает через 2, 3, 5 и дальше раз в 5 секунд, не дольше 2 минут; потом называет задачу и больше не читает", async () => {
    const w = window_();
    await w.wait(119);
    expect(w.state.reads).toEqual([2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110, 115]);
    expect(w.late()).toEqual([]);
    await w.wait(1);
    expect([w.state.reads.at(-1), w.late()]).toEqual([120, ["t1"]]);
    await w.wait(600);
    expect([w.state.reads.length, vi.getTimerCount()]).toEqual([25, 0]);
  });

  it("состояние сменилось — ещё одно выравнивающее чтение, затем тишина; слова на карточке сняты", async () => {
    const w = window_();
    await w.wait(120);
    w.state.server = [task("t1", "running")];
    w.watch.see(w.state.server);
    expect(w.late()).toEqual([]);
    await w.wait(600);
    expect([w.state.reads.length, vi.getTimerCount()]).toEqual([26, 0]);
  });

  it("смена состояния на полпути прекращает чтения", async () => {
    const w = window_();
    await w.wait(2);
    w.state.server = [task("t1", "running")];
    await w.wait(600);
    // 2 — ещё «отправляется», 5 — уже «в работе», 7 — выравнивающее: другие области могли прочитать раньше доски.
    expect([w.state.reads, vi.getTimerCount()]).toEqual([[2, 5, 7], 0]);
  });

  it("новое переходное состояние и новая попытка получают свой отсчёт", async () => {
    const w = window_();
    await w.wait(121);
    w.state.server = [task("t1", "stop_requested", true)];
    w.watch.see(w.state.server);
    expect(w.late()).toEqual([]);
    const before = w.state.reads.length;
    await w.wait(2);
    expect(w.state.reads.length).toBeGreaterThan(before);
    await w.wait(120);
    expect(w.late()).toEqual(["t1"]);
    w.state.server = [task("t1", "stop_requested", true, 2)];
    w.watch.see(w.state.server);
    expect(w.late()).toEqual([]);
  });

  it("скрытое окно не читает; при возвращении продолжает, а скрытое время в 2 минуты не входит", async () => {
    const w = window_();
    await w.wait(5);
    w.turn(false);
    await w.wait(600);
    expect([w.state.reads, vi.getTimerCount()]).toEqual([[2, 5], 0]);
    w.turn(true);
    await w.wait(5);
    expect(w.state.reads).toEqual([2, 5, 610]);
    await w.wait(109);
    expect(w.late()).toEqual([]);
    await w.wait(1);
    expect(w.late()).toEqual(["t1"]);
  });

  it("открыто скрытым — не читает, пока не покажут", async () => {
    const w = window_([]);
    w.turn(false);
    w.watch.see([SENDING]);
    await w.wait(60);
    expect([w.state.reads, vi.getTimerCount()]).toEqual([[], 0]);
    w.turn(true);
    await w.wait(2);
    expect(w.state.reads).toEqual([62]);
  });

  it("без попыток в пути не читает вовсе", async () => {
    const w = window_([task("t1", "running"), task("t2", "dispatching"), { taskId: "t3", attempt: null } as never]);
    await w.wait(600);
    expect([w.state.reads, vi.getTimerCount()]).toEqual([[], 0]);
  });

  it("две попытки в пути читаются вместе, срок у каждой свой", async () => {
    const w = window_();
    await w.wait(60);
    w.state.server = [SENDING, task("t2", "stop_requested", true)];
    w.watch.see(w.state.server);
    await w.wait(61);
    expect(w.late()).toEqual(["t1"]);
    await w.wait(60);
    expect(w.late().sort()).toEqual(["t1", "t2"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("D1147: панель закрыта — срок не идёт и таймеров нет; открытая снова ждёт оставшееся", async () => {
    const w = window_();
    await w.wait(10);
    w.state.open = false;
    await w.wait(600);
    expect([w.state.reads, w.late(), vi.getTimerCount()]).toEqual([[2, 5, 10], [], 0]);
    // Панель открыта: доска читается при монтировании и приносит тот же снимок.
    w.state.open = true;
    w.state.asked += 1;
    w.watch.see(w.state.server);
    await w.wait(100);
    expect(w.late()).toEqual([]);
    await w.wait(10);
    expect([w.late(), vi.getTimerCount()]).toEqual([["t1"], 0]);
  });
});

describe("«Обновить» рядом с самочинным чтением (D1152)", () => {
  /** Настоящие учёт чтений и перечитывание; доска читает после смены ревизии следующим тактом, как эффект окна. */
  async function pressedAt(moment: number, answersIn: number): Promise<readonly string[]> {
    const reads = watchReads({ call: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), answersIn)) });
    let watch!: OutcomeWatch;
    const changed = () => void setTimeout(() => void reads.rpc.call("view.board", {}).then(() => watch.see([SENDING])), 0);
    const refresh = createRefresh(changed, reads);
    watch = createOutcomeWatch(refresh.quiet, undefined, reads);
    watch.see([SENDING]);
    await vi.advanceTimersByTimeAsync(moment);
    refresh.now();
    await vi.advanceTimersByTimeAsync(180_000);
    const late = [...watch.late.get()];
    vi.clearAllTimers();
    return late;
  }

  it.each([50, 600])("ответ за %i мс: в какой бы момент ни нажали, срок досчитан и слова сказаны", async (answersIn) => {
    const silent: number[] = [];
    for (let moment = 100; moment <= 15_000; moment += 100) {
      if ((await pressedAt(moment, answersIn)).join() !== "t1") silent.push(moment);
    }
    expect(silent).toEqual([]);
  });
});
