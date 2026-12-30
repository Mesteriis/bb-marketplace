// T1552: расписание быстрой проверки остановки — подставной планировщик вместо таймера.
import { describe, expect, it } from "vitest";
import { createStopFollower } from "./follow.ts";

/** Часы в миллисекундах: задание выполняется, когда подошло его время. */
function world(confirmedAt: number) {
  let now = 0;
  let next: { at: number; run: () => void } | undefined;
  let left = ["d1"];
  const checked: number[] = [];
  const follower = createStopFollower({
    schedule: (delay, run) => {
      const planned = { at: now + delay, run };
      next = planned;
      return () => void (next === planned && (next = undefined));
    },
    pending: () => left,
    check: async () => {
      checked.push(now);
      if (now >= confirmedAt) left = [];
    },
    log: (error) => { throw error; },
  });
  async function pass(until: number) {
    while (next !== undefined && next.at <= until) {
      const { at, run } = next;
      next = undefined;
      now = at;
      run();
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    }
  }
  return { follower, pass, checked, confirmedSeenAt: () => (left.length === 0 ? checked.at(-1) : undefined), planned: () => next !== undefined };
}

describe("быстрая проверка остановки (T1552)", () => {
  it.each([[5_000, 6_000], [40_000, 41_000], [90_000, 96_000]])("подтверждение на %i мс замечено на %i мс", async (confirmedAt, seenAt) => {
    const w = world(confirmedAt);
    w.follower.wake();
    await w.pass(200_000);
    expect(w.confirmedSeenAt()).toBe(seenAt);
    expect(w.planned()).toBe(false);
  });

  it("сначала сразу и по секундам, затем реже и не дольше трёх минут", async () => {
    const w = world(Number.POSITIVE_INFINITY);
    w.follower.wake();
    await w.pass(3_600_000);
    expect(w.checked).toEqual([0, 1_000, 3_000, 6_000, 11_000, 16_000, 21_000, 31_000, 41_000, 51_000, 66_000, 81_000, 96_000, 126_000, 156_000]);
    expect(w.planned()).toBe(false);
  });

  it("новая остановка начинает ряд заново", async () => {
    const w = world(Number.POSITIVE_INFINITY);
    w.follower.wake();
    await w.pass(41_000);
    w.follower.wake();
    await w.pass(44_000);
    expect(w.checked.slice(-3)).toEqual([41_000, 42_000, 44_000]);
  });

  it("после выгрузки проверок нет", async () => {
    const w = world(Number.POSITIVE_INFINITY);
    w.follower.wake();
    w.follower.stop();
    await w.pass(200_000);
    expect(w.checked).toEqual([]);
  });
});
