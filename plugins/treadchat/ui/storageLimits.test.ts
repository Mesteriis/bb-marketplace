// @vitest-environment jsdom
// What the page keeps in localStorage and in memory stays bounded, and a keystroke does not write storage each time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeComposer } from "../zone/test-support";
import { alreadyAutoOpened, markAutoOpened } from "../zone/auto-open";
import { focusOf, setFocus } from "../zone/focus";
import { AnswerSheet, isAnswersKey, liveSheets, sheetFor, type SheetEntry } from "./answerSheet";
import { trackKey } from "./storageLru";

declare const jsdom: { window: Window & typeof globalThis };

const entry = (block: string, text: string): Omit<SheetEntry, "seq"> => ({ block, question: "q", message: "m", reply: 0, fence: 0, position: 0, text, selection: text });
const keysWith = (prefix: string) => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key.startsWith(prefix));

beforeEach(() => {
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the answer sheet's writes", () => {
  it("a burst of keystrokes writes storage once per 300 ms, and a page hide writes the latest at once", () => {
    const sheet = new AnswerSheet("bb.genui.sheet:thr_burst");
    const fake = fakeComposer("thr_burst");
    sheet.attach(fake.composer);
    sheet.stage(entry("a", "- Plan: Pro"));
    const setItem = vi.spyOn(jsdom.window.Storage.prototype, "setItem");
    setItem.mockClear();
    // The owner types around the answers block: the sheet tracks where it moved.
    const block = fake.text();
    for (let i = 0; i < 20; i++) {
      fake.type(`note${"x".repeat(i)}\n\n${block}`);
      sheet.observe(fake.composer);
    }
    expect(setItem).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(300);
    expect(setItem).toHaveBeenCalledTimes(1);
    fake.type(`note${"x".repeat(20)}y\n\n${block}`);
    sheet.observe(fake.composer);
    expect(setItem).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem("bb.genui.sheet:thr_burst")!).base).toBe(fake.text());
    setItem.mockRestore();
  });
});

describe("keys kept in localStorage", () => {
  it("trackKey drops the least recently used key past the limit, and a touched key moves up", () => {
    for (const key of ["k1", "k2", "k3"]) {
      localStorage.setItem(key, "x");
      trackKey("test", key, 3);
    }
    trackKey("test", "k1", 3);
    localStorage.setItem("k4", "x");
    trackKey("test", "k4", 3);
    expect(["k1", "k2", "k3", "k4"].filter((key) => localStorage.getItem(key) !== null)).toEqual(["k1", "k3", "k4"]);
  });

  it("keys written before tracking began count toward the limit, oldest unknown first", () => {
    for (const key of ["old:a", "old:b", "old:c"]) localStorage.setItem(key, "x");
    localStorage.setItem("new:d", "x");
    trackKey("legacy", "new:d", 2, (key) => key.startsWith("old:") || key.startsWith("new:"));
    expect(["old:a", "old:b", "old:c", "new:d"].filter((key) => localStorage.getItem(key) !== null)).toEqual(["old:c", "new:d"]);
  });

  it("sheets of 205 threads leave 200 keys, and the sheets in memory are bounded", () => {
    for (let i = 0; i < 205; i++) sheetFor(`thr_${i}`).stage(entry("a", `t${i}`));
    expect(keysWith("bb.genui.sheet:")).toHaveLength(200);
    expect(localStorage.getItem("bb.genui.sheet:thr_0")).toBeNull();
    expect(localStorage.getItem("bb.genui.sheet:thr_204")).not.toBeNull();
    expect(liveSheets()).toBeLessThanOrEqual(64);
  });

  it("dropping idle sheets from memory writes nothing and does not touch their place in storage", () => {
    sheetFor("thr_quiet").stage(entry("a", "x"));
    const setItem = vi.spyOn(jsdom.window.Storage.prototype, "setItem");
    setItem.mockClear();
    for (let i = 0; i < 100; i++) sheetFor(`thr_churn_${i}`);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it("only this plugin's block keys are answers keys", () => {
    expect(isAnswersKey("bb.genui.state:thr:assistant:1#ui#0:answers")).toBe(true);
    expect(isAnswersKey("zone:1:pub:answers")).toBe(true);
    expect(isAnswersKey("somebody-else:answers")).toBe(false);
    expect(isAnswersKey("bb.genui.state:thr#ui#0")).toBe(false);
  });

  it("a sheet with a composer attached is not dropped from memory", () => {
    const first = sheetFor("thr_attached");
    first.attach(fakeComposer("thr_attached").composer);
    for (let i = 0; i < 100; i++) sheetFor(`thr_other_${i}`);
    expect(sheetFor("thr_attached")).toBe(first);
  });

  it("auto-opened marks of 205 threads leave 200", () => {
    for (let i = 0; i < 205; i++) markAutoOpened(`thr_${i}`, `${i}@x`);
    expect(keysWith("makosh-treadchat:auto-opened:")).toHaveLength(200);
    expect(alreadyAutoOpened("thr_0", "0@x")).toBe(false);
    expect(alreadyAutoOpened("thr_204", "204@x")).toBe(true);
  });
});

describe("what the panel shows per thread", () => {
  it("remembers the focus of the last 50 threads", () => {
    for (let i = 0; i < 60; i++) setFocus(`thr_${i}`, { viewId: i, itemId: null });
    expect(focusOf("thr_0")).toBeUndefined();
    expect(focusOf("thr_9")).toBeUndefined();
    expect(focusOf("thr_10")).toEqual({ viewId: 10, itemId: null });
    expect(focusOf("thr_59")).toEqual({ viewId: 59, itemId: null });
  });
});
