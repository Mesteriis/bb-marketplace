// Отложенный такт повтора: звонит к самому раннему сроку, один раз и не после выгрузки.
import { afterEach, describe, expect, it, vi } from "vitest";
import { retryAlarm } from "./retry-alarm.ts";

afterEach(() => vi.useRealTimers());

describe("такт к сроку повтора", () => {
  const armed = () => {
    vi.useFakeTimers();
    const ring = vi.fn();
    return { ring, alarm: retryAlarm(ring) };
  };

  it("из двух сроков берётся ранний, и звонит он один раз", () => {
    const { ring, alarm } = armed();
    alarm.in(60_000);
    alarm.in(5_000);
    alarm.in(20_000);
    vi.advanceTimersByTime(4_999);
    expect(ring).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(ring).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120_000);
    expect(ring).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("дальний срок не превращается в такт через миллисекунду", () => {
    const { ring, alarm } = armed();
    alarm.in(4_000_000_000);
    vi.advanceTimersByTime(60_000);
    expect(ring).not.toHaveBeenCalled();
    alarm.stop();
  });

  it("завершающийся такт после выгрузки не ставит новый таймер", () => {
    const { ring, alarm } = armed();
    alarm.in(1_000);
    alarm.stop();
    alarm.in(2_000);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3_000);
    expect(ring).toHaveBeenCalledTimes(0);
  });

  it("после звонка назначается следующий; остановленный не звонит", () => {
    const { ring, alarm } = armed();
    alarm.in(1_000);
    vi.advanceTimersByTime(1_000);
    alarm.in(1_000);
    alarm.stop();
    vi.advanceTimersByTime(10_000);
    expect(ring).toHaveBeenCalledTimes(1);
  });
});
