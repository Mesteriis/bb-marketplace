// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeComposer } from "../zone/test-support";
import { AnswerSheet, type Settled, type SheetEntry } from "./answerSheet";

/** Vitest's jsdom environment exposes the JSDOM instance; only its window is used here. */
declare const jsdom: { window: Window & typeof globalThis };

const KEY = "bb.genui.sheet:thr_windows";

function entry(block: string, text: string): Omit<SheetEntry, "seq"> {
  return { block, question: "q", message: "m", reply: 0, fence: 0, position: 0, text, selection: text };
}

beforeEach(() => {
  // Node 25+ has its own global localStorage (undefined without --localstorage-file), which hides jsdom's.
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("two windows on one thread", () => {
  it("never answer each other's writes: no write follows another window's, the last writer wins", () => {
    const one = new AnswerSheet(KEY);
    const two = new AnswerSheet(KEY);
    const setItem = vi.spyOn(jsdom.window.Storage.prototype, "setItem");
    one.stage(entry("a", "Pro"));
    expect(setItem).toHaveBeenCalledTimes(1);
    // What the browser does for every other window when one writes the key.
    window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: localStorage.getItem(KEY) }));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect([...two.snapshot("a").staged.keys()]).toEqual([]);
    two.stage(entry("b", "Basic"));
    window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: localStorage.getItem(KEY) }));
    expect(setItem).toHaveBeenCalledTimes(2);
    // A fresh page reads the last write.
    const fresh = new AnswerSheet(KEY);
    expect([...fresh.snapshot("a").staged.keys()]).toEqual([]);
    expect([...fresh.snapshot("b").staged.values()].map((item) => item.text)).toEqual(["Basic"]);
    setItem.mockRestore();
  });
});

describe("entries leaving the draft", () => {
  function setup() {
    const sheet = new AnswerSheet(null);
    const fake = fakeComposer("thr_x");
    const heard: Settled[] = [];
    sheet.onSettled((settled) => heard.push(settled));
    sheet.attach(fake.composer);
    return { sheet, fake, heard };
  }
  const zone = { ...entry("zone:1:a", "Publish\n- Steps: Commit"), question: "a" };

  it("tells the listeners which entries were sent", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    fake.send();
    expect(heard.map((settled) => settled.sent.map((item) => item.block))).toEqual([["zone:1:a"]]);
    expect(heard[0].erased).toEqual([]);
  });

  it("a reply's entry whose lines the owner removed stays staged: only the zone follows the lines", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(entry("reply", "- Plan: Pro"));
    fake.type("- Plan: Pro, edited");
    sheet.observe(fake.composer);
    expect(sheet.entriesOf("reply").length).toBe(1);
    expect(heard).toEqual([]);
  });

  it("discard cuts an edited block's lines out of the draft without telling the listeners", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    sheet.stage({ ...entry("zone:1:b", "Mode\n- Mode: Safe"), question: "b", position: 1 });
    fake.type("mine\n\nPublish\n- Steps: Commit\nMode\n- Mode: Safe, then lunch");
    sheet.observe(fake.composer);
    sheet.discard(["zone:1:a"]);
    expect(fake.text()).toBe("mine\n\nMode\n- Mode: Safe, then lunch");
    expect(sheet.entriesOf("zone:").map((item) => item.block)).toEqual(["zone:1:b"]);
    expect(heard).toEqual([]);
  });
});
