// D1113: когда перечитывание считается оконченным. Чтения — подставные: их счёт двигает тест.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefresh } from "./refresh.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function fixture() {
  let count = { pending: 0, failed: 0 };
  const listeners: (() => void)[] = [];
  const changed = vi.fn();
  const refresh = createRefresh(changed, { state: () => count, subscribe: (listener) => (listeners.push(listener), () => undefined) });
  return {
    changed, refresh,
    reads(pending: number, failed = count.failed): void {
      count = { pending, failed };
      for (const listener of listeners) listener();
    },
  };
}

describe("createRefresh", () => {
  it("чтение, начавшееся и кончившееся раньше остальных, перечитывание не заканчивает", async () => {
    const f = fixture();
    f.refresh.now();
    expect([f.refresh.state(), f.changed.mock.calls.length]).toEqual(["reading", 1]);
    f.reads(1);
    f.reads(0);
    await vi.advanceTimersByTimeAsync(199);
    expect(f.refresh.state()).toBe("reading");
    f.reads(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.refresh.state()).toBe("reading");
    f.reads(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.refresh.state()).toBe("idle");
  });

  it("не завершает обновление в паузе между звеньями чтения", async () => {
    const f = fixture();
    f.refresh.now();
    f.reads(1);
    await vi.advanceTimersByTimeAsync(200);
    f.reads(0);
    await Promise.resolve();
    f.reads(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.refresh.state()).toBe("reading");
    f.reads(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.refresh.state()).toBe("idle");
  });

  it("сбой запуска чтения освобождает кнопку для повтора", async () => {
    const f = fixture();
    f.changed.mockImplementationOnce(() => { throw new Error("offline"); });
    f.refresh.now();
    expect(f.refresh.state()).toBe("failed");
    f.refresh.now();
    expect([f.refresh.state(), f.changed.mock.calls.length]).toEqual(["reading", 2]);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("idle");
  });

  it("ничего не читается — кончается само; прежние сбои не считаются, новый — «failed» до следующего раза", async () => {
    const f = fixture();
    f.reads(0, 3);
    f.refresh.now();
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("idle");
    f.refresh.now();
    f.reads(1);
    f.reads(0, 4);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("failed");
    f.refresh.now();
    expect(f.refresh.state()).toBe("reading");
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("idle");
  });

  it("тихое перечитывание (D1136) не пишет «Обновляется…», но сбой не прячет; удачное снимает прежний сбой", async () => {
    const f = fixture();
    f.refresh.quiet();
    expect([f.refresh.state(), f.changed.mock.calls.length]).toEqual(["idle", 1]);
    f.reads(1);
    f.reads(0, 1);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("failed");
    f.refresh.quiet();
    expect(f.refresh.state()).toBe("failed");
    await vi.advanceTimersByTimeAsync(200);
    expect(f.refresh.state()).toBe("idle");
  });

  it("нажатие во время тихого перечитывания — обычное перечитывание; тихое во время обычного ничего не добавляет", async () => {
    const f = fixture();
    f.refresh.quiet();
    await vi.advanceTimersByTimeAsync(100);
    f.refresh.now();
    expect([f.refresh.state(), f.changed.mock.calls.length]).toEqual(["reading", 2]);
    f.refresh.quiet();
    expect(f.changed.mock.calls.length).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.refresh.state()).toBe("reading");
    await vi.advanceTimersByTimeAsync(100);
    expect(f.refresh.state()).toBe("idle");
  });

  it("сбой чтения вне перечитывания кнопку не меняет; периодических таймеров нет", async () => {
    const f = fixture();
    f.reads(0, 1);
    expect(f.refresh.state()).toBe("idle");
    f.refresh.now();
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
  });
});
