import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSwitchTimer } from "../src/ui/switch-timing.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function fixture() {
  let time = 0;
  const frames: (() => void)[] = [];
  const send = vi.fn();
  const watchers = new Set<() => void>();
  const timer = createSwitchTimer({ now: () => time, frame: (run) => { frames.push(run); }, send,
    watchHidden: (lost) => { watchers.add(lost); return () => { watchers.delete(lost); }; } });
  return {
    timer, send,
    hide() { watchers.forEach((lost) => lost()); },
    watching: () => watchers.size,
    at(value: number) { time = value; },
    paint() { frames.splice(0).forEach((run) => run()); },
    pending: () => frames.length,
  };
}

test("measures click to commit and commit to the second frame, and sends a batch later", () => {
  const { timer, send, at, paint } = fixture();
  at(100);
  timer.start("chat-a");
  at(130);
  timer.committed("chat-a");
  at(140);
  paint();
  at(148);
  paint();
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenCalledExactlyOnceWith([{ commit: 30, frame: 18 }]);
});

test("sends a full batch of twenty switches at once", () => {
  const { timer, send, at, paint } = fixture();
  for (let index = 0; index < 20; index++) {
    at(index * 100);
    timer.start("chat-a");
    at(index * 100 + 5);
    timer.committed("chat-a");
    paint();
    at(index * 100 + 12);
    paint();
  }
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![0]).toHaveLength(20);
  expect(send.mock.calls[0]![0][0]).toEqual({ commit: 5, frame: 7 });
});

test("counts only the latest clicked chat, once, and drops one that never renders", () => {
  const { timer, send, at, paint, pending } = fixture();
  timer.start("chat-a");
  timer.start("chat-b");
  timer.committed("chat-a");
  expect(pending()).toBe(0);
  timer.committed("chat-b");
  timer.committed("chat-b");
  expect(pending()).toBe(1);
  paint();
  paint();
  at(1_000);
  timer.start("chat-c");
  at(12_000);
  timer.committed("chat-c");
  expect(pending()).toBe(0);
  timer.flush();
  expect(send).toHaveBeenCalledExactlyOnceWith([{ commit: 0, frame: 0 }]);
  timer.flush();
  expect(send).toHaveBeenCalledOnce();
});

test("drops a switch whose frame came too late or while the window was hidden, and keeps the rest of the batch", () => {
  const { timer, send, at, paint, hide, watching } = fixture();
  timer.start("chat-a");
  at(10);
  timer.committed("chat-a");
  paint();
  at(20_000);
  paint();
  timer.start("chat-b");
  at(20_010);
  timer.committed("chat-b");
  hide();
  paint();
  paint();
  timer.start("chat-c");
  at(20_030);
  timer.committed("chat-c");
  paint();
  at(20_046);
  paint();
  expect(watching()).toBe(0);
  timer.flush();
  expect(send).toHaveBeenCalledExactlyOnceWith([{ commit: 20, frame: 16 }]);
});
