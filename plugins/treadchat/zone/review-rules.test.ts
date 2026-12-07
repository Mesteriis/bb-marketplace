import { describe, expect, it } from "vitest";
import { APPROVE_TEXT, askText, asksQuestion, changesText, firstLines, ownAnswerText } from "./review-rules";

describe("the question the card quotes", () => {
  it("cuts to the last paragraph that holds a question", () => {
    const reply = "Done with the migration.\n\nShould I also drop the old table?\n\nThe tests pass.";
    expect(askText(reply)).toBe("Should I also drop the old table?");
  });

  it("takes the last of several questions", () => {
    expect(askText("Which region?\n\nAnd which tier?\n\nThat is all.")).toBe("And which tier?");
  });

  it("without a question shows the last paragraph, where the summary sits", () => {
    expect(askText("Done with the migration.\n\nThe tests pass.\n\nSummary: 3 files changed.")).toBe("Summary: 3 files changed.");
  });

  it("a last paragraph over 600 characters keeps its first 600 and an ellipsis", () => {
    expect(askText(`First.\n\n${"a".repeat(700)}`)).toBe(`${"a".repeat(600)}…`);
  });

  it("a last paragraph of exactly 600 characters is whole", () => {
    expect(askText(`First.\n\n${"b".repeat(600)}`)).toBe("b".repeat(600));
  });

  it("says whether a question paragraph was found", () => {
    expect(asksQuestion("Done.\n\nShould I push?")).toBe(true);
    expect(asksQuestion("Done.\n\nTests pass.")).toBe(false);
    expect(asksQuestion("```js\nx ? 1 : 2\n```")).toBe(false);
    expect(asksQuestion("")).toBe(false);
  });

  it("caps a long question paragraph at 600 characters too", () => {
    expect(askText(`${"c".repeat(650)}?`)).toBe(`${"c".repeat(600)}…`);
  });

  it("does not take a question mark inside a code fence", () => {
    expect(askText("Ready.\n\n```js\nconst a = b ? 1 : 2;\n```")).toBe("```js\nconst a = b ? 1 : 2;\n```");
  });

  it("is empty for an empty reply", () => {
    expect(askText("")).toBe("");
    expect(askText("  \n\n ")).toBe("");
  });
});

describe("previews", () => {
  it("keeps the first 40 lines and says there is more", () => {
    const text = Array.from({ length: 55 }, (_, i) => `line ${i + 1}`).join("\n");
    const preview = firstLines(text);
    expect(preview.truncated).toBe(true);
    expect(preview.text.split("\n")).toHaveLength(40);
    expect(preview.text.split("\n")[39]).toBe("line 40");
  });

  it("keeps a short file whole", () => {
    expect(firstLines("one\ntwo\n")).toEqual({ text: "one\ntwo", truncated: false });
  });

  it("exactly 40 lines is not truncated", () => {
    const text = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    expect(firstLines(text).truncated).toBe(false);
  });

  it("cuts very long lines", () => {
    const preview = firstLines("x".repeat(5000));
    expect(preview.truncated).toBe(true);
    expect(preview.text.length).toBeLessThanOrEqual(2500);
  });
});

describe("what a button sends", () => {
  it("approve", () => expect(APPROVE_TEXT).toBe("Одобряю."));
  it("request changes names the changes", () => expect(changesText("  Rename the helper  ")).toBe("Нужны правки: Rename the helper"));
  it("request changes needs text", () => {
    expect(changesText("")).toBeNull();
    expect(changesText("   \n")).toBeNull();
  });
  it("the own answer is sent as written", () => {
    expect(ownAnswerText("Сделай A, потом B")).toBe("Сделай A, потом B");
    expect(ownAnswerText("")).toBeNull();
    expect(ownAnswerText(" \t")).toBeNull();
  });
});
