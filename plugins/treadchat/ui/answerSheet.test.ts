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

describe("only answers whose lines went out are marked sent", () => {
  function setup() {
    const sheet = new AnswerSheet(null);
    const fake = fakeComposer("thr_sent");
    const heard: Settled[] = [];
    sheet.onSettled((settled) => heard.push(settled));
    sheet.attach(fake.composer);
    sheet.observe(fake.composer);
    return { sheet, fake, heard };
  }
  const zone = { ...entry("zone:1:a", "Publish\n- Steps: Commit"), question: "a" };
  const blocks = (entries: readonly SheetEntry[]) => entries.map((item) => item.block);
  /** BB sends: the sheet first looks at the draft while the composer reports it is submitting, then the draft is emptied. */
  const sendSeenWhileSubmitting = (sheet: AnswerSheet, fake: ReturnType<typeof fakeComposer>) => {
    const handle = fake.composer as unknown as { isSubmitting: boolean };
    handle.isSubmitting = true;
    sheet.observe(fake.composer);
    fake.send();
    handle.isSubmitting = false;
  };

  it("an answer whose lines were erased before sending is not marked sent", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    sheet.observe(fake.composer);
    fake.type("my own words");
    sendSeenWhileSubmitting(sheet, fake);
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
    expect(sheet.snapshot("zone:1:a").sent).toBeNull();
    expect(sheet.entriesOf("zone:")).toEqual([]);
  });

  it("an answer edited inside the block and then sent without its lines stays open", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    sheet.observe(fake.composer);
    // Edited inside the block, one line still reads: the entry stays staged and the block is the owner's now.
    fake.type("Publish\n- Steps: Commit, edited");
    sheet.observe(fake.composer);
    fake.type("a fresh text");
    sendSeenWhileSubmitting(sheet, fake);
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
    expect(sheet.snapshot("zone:1:a").sent).toBeNull();
  });

  it("an answer whose block never reached the draft is not marked sent", () => {
    const { sheet, fake, heard } = setup();
    const composer = fake.composer;
    const replace = composer.replace.bind(composer);
    composer.replace = () => {
      throw new Error("draft gone");
    };
    sheet.stage(zone);
    composer.replace = replace;
    fake.type("only my words");
    sendSeenWhileSubmitting(sheet, fake);
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
    expect(sheet.snapshot("zone:1:a").sent).toBeNull();
  });

  it("an answer present in the sent text is marked sent, with the owner's text around it", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    sheet.observe(fake.composer);
    fake.type(`Please hurry.\n\n${fake.text()}\n\nThanks`);
    sendSeenWhileSubmitting(sheet, fake);
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:a"]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual([]);
    expect(sheet.snapshot("zone:1:a").sent).toEqual([{ question: "a", text: "Publish\n- Steps: Commit" }]);
  });

  it("an answer staged and sent in the same breath, before the sheet looked at the draft again, is sent", () => {
    const { sheet, fake, heard } = setup();
    fake.type("Please hurry.");
    sheet.observe(fake.composer);
    sheet.stage(zone);
    expect(fake.text()).toContain("Publish");
    fake.send();
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:a"]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual([]);
  });

  it("two answers, only one of them sent: the other is erased", () => {
    const { sheet, fake, heard } = setup();
    sheet.stage(zone);
    sheet.stage({ ...entry("zone:1:b", "Mode\n- Mode: Safe"), question: "b", position: 1 });
    sheet.observe(fake.composer);
    fake.type("Mode\n- Mode: Safe\nmine");
    sendSeenWhileSubmitting(sheet, fake);
    expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:b"]);
    expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
  });

  describe("an answer reads by its block, not by one of its lines", () => {
    const first = { ...entry("zone:1:a", "Публикация\n- Что: Коммит"), question: "a" };
    const second = { ...entry("zone:1:b", "Публикация\n- Когда: Сейчас"), question: "b", position: 1 };

    it("two answers with the same title: the erased one is not sent", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage(first);
      sheet.stage(second);
      sheet.observe(fake.composer);
      fake.type("Публикация\n- Когда: Сейчас");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:b"]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
      expect(sheet.snapshot("zone:1:a").sent).toBeNull();
      expect(sheet.snapshot("zone:1:b").sent).toEqual([{ question: "b", text: "Публикация\n- Когда: Сейчас" }]);
    });

    it("the same lines twice, one block left: only the first answer in reply order reads", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация\n- Что: Коммит"), question: "a" });
      sheet.stage({ ...entry("zone:1:b", "Публикация\n- Что: Коммит"), question: "b", position: 1 });
      sheet.observe(fake.composer);
      fake.type("Публикация\n- Что: Коммит");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:a"]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:b"]);
    });

    it("a line the owner typed that equals the title does not keep an erased answer", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация 0.6.2\n- Что: Коммит"), question: "a" });
      sheet.observe(fake.composer);
      fake.type("Публикация 0.6.2\n\nспасибо");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
      expect(sheet.snapshot("zone:1:a").sent).toBeNull();
    });

    it("a value the owner edited inside the block still counts as sent", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация\n- Что: Коммит\n- Когда: Сейчас"), question: "a" });
      sheet.observe(fake.composer);
      fake.type("Публикация\n- Что: Коммит\n- Когда: сейчас, но после тестов");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:a"]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual([]);
    });

    it("the title alone does not count", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация\n- Что: Коммит\n- Когда: Сейчас"), question: "a" });
      sheet.observe(fake.composer);
      fake.type("Публикация\nпросто текст");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["zone:1:a"]);
    });

    it("the labels out of order do not count", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация\n- Что: Коммит\n- Когда: Сейчас"), question: "a" });
      sheet.observe(fake.composer);
      fake.type("Публикация\n- Когда: Сейчас\n- Что: Коммит");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual([]);
    });

    it("blank lines between the title and its lines are allowed", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("zone:1:a", "Публикация\n- Что: Коммит\n- Когда: Сейчас"), question: "a" });
      sheet.observe(fake.composer);
      fake.type("Публикация\n\n- Что: Коммит\n\n- Когда: Сейчас");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["zone:1:a"]);
    });

    it("an entry without labels reads only as its whole text, and one place counts once", () => {
      const { sheet, fake, heard } = setup();
      sheet.stage({ ...entry("m:0", "Выбрано: Pro"), question: "p" });
      sheet.stage({ ...entry("m:1", "Выбрано: Pro"), question: "q", position: 1 });
      sheet.observe(fake.composer);
      fake.type("Выбрано: Pro");
      sendSeenWhileSubmitting(sheet, fake);
      expect(heard.flatMap((settled) => blocks(settled.sent))).toEqual(["m:0"]);
      expect(heard.flatMap((settled) => blocks(settled.erased))).toEqual(["m:1"]);
    });

    it("names the zone answers missing from the draft by block, not by a shared title", () => {
      const { sheet, fake } = setup();
      sheet.stage(first);
      sheet.stage(second);
      expect(sheet.zoneBlocksMissingFrom("Публикация\n- Когда: Сейчас")).toEqual(["zone:1:a"]);
      expect(sheet.zoneBlocksMissingFrom(fake.text())).toEqual([]);
    });
  });
});
