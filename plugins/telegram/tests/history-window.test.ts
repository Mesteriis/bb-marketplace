// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { captureHistoryScroll, observeHistoryResize } from "../src/ui/history-scroll.ts";

test("locates a deep visible anchor without measuring every preceding message", () => {
  const list = document.createElement("ol");
  list.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
  let reads = 0;
  for (let i = 0; i < 1024; i++) {
    const row = document.createElement("li");
    row.dataset.messageId = String(i);
    row.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(0, i * 50 - 50020, 400, 50);
    };
    list.append(row);
  }
  expect(captureHistoryScroll(list, "keep", new Set(["1001"]))).toMatchObject({ rowId: "1002", rowOffset: 80 });
  expect(reads).toBeLessThan(20);
});

test("following the bottom needs no row geometry until the reader scrolls up", () => {
  let resize!: ResizeObserverCallback;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const list = document.createElement("ol");
  const row = document.createElement("li");
  row.dataset.messageId = "42";
  list.append(row);
  let height = 600;
  let start = 130;
  let following = true;
  Object.defineProperties(list, { scrollHeight: { get: () => height }, clientHeight: { value: 200 } });
  list.getBoundingClientRect = vi.fn(() => new DOMRect(0, 0, 400, 200));
  row.getBoundingClientRect = vi.fn(() => new DOMRect(0, start - list.scrollTop, 400, 64));
  list.scrollTop = 400;
  const disconnect = observeHistoryResize(list, () => true, () => following, () => {});
  try {
    height = 680;
    resize([], {} as ResizeObserver);
    expect(list.scrollTop).toBe(680);
    list.dispatchEvent(new Event("scroll"));
    expect(list.getBoundingClientRect).not.toHaveBeenCalled();
    expect(row.getBoundingClientRect).not.toHaveBeenCalled();

    list.scrollTop = 100;
    list.dispatchEvent(new Event("scroll"));
    following = false;
    start = 180;
    height = 730;
    resize([], {} as ResizeObserver);
    expect(list.scrollTop).toBe(150);
  } finally {
    disconnect?.();
    vi.unstubAllGlobals();
  }
});
