import { describe, expect, it } from "vitest";
import { parseZoneBlock, removeText, vanishedBlocks, zoneAnswerLines, zoneBlockId, type ZoneField } from "./zone-answers";

const fields: ZoneField[] = [
  { id: "do", label: "What to do", type: "multi" },
  { id: "note", label: "Note", type: "text" },
];

describe("zoneAnswerLines", () => {
  it("one line per answered field", () => {
    expect(zoneAnswerLines("Publish", fields, { do: ["Commit", "Push"], note: "after tests" })).toBe(
      "Publish\n- What to do: Commit, Push\n- Note: after tests",
    );
  });

  it("unanswered fields are left out", () => {
    expect(zoneAnswerLines("Publish", fields, { note: "after tests" })).toBe("Publish\n- Note: after tests");
    expect(zoneAnswerLines("Publish", fields, { do: null, note: "x" })).toBe("Publish\n- Note: x");
  });

  it("empty multi is left out", () => {
    expect(zoneAnswerLines("Publish", fields, { do: [], note: "x" })).toBe("Publish\n- Note: x");
  });

  it("all empty returns an empty string", () => {
    expect(zoneAnswerLines("Publish", fields, {})).toBe("");
    expect(zoneAnswerLines("Publish", fields, { do: [], note: "" })).toBe("");
  });

  it("whitespace-only text counts as unanswered", () => {
    expect(zoneAnswerLines("Publish", fields, { note: "  \n\t" })).toBe("");
  });

  it("undefined values are unanswered", () => {
    const values = { do: undefined, note: "x" } as unknown as Record<string, string | null>;
    expect(zoneAnswerLines("Publish", fields, values)).toBe("Publish\n- Note: x");
  });

  it("ids that are not fields are ignored", () => {
    expect(zoneAnswerLines("Publish", fields, { other: "x" })).toBe("");
    expect(zoneAnswerLines("Publish", fields, { other: "x", note: "y" })).toBe("Publish\n- Note: y");
  });

  it("follows the order of fields, not of values", () => {
    expect(zoneAnswerLines("Publish", fields, { note: "n", do: ["A"] })).toBe("Publish\n- What to do: A\n- Note: n");
  });

  it("a label that ends in ? or : gets no second colon", () => {
    const asked: ZoneField[] = [
      { id: "a", label: "Which plan?", type: "single" },
      { id: "b", label: "Name:", type: "text" },
      { id: "c", label: "Notes", type: "text" },
    ];
    expect(zoneAnswerLines("Setup", asked, { a: "Pro", b: "Ada", c: "none" })).toBe(
      "Setup\n- Which plan? Pro\n- Name: Ada\n- Notes: none",
    );
  });
});

describe("zone block ids", () => {
  it("round-trips a view and an item id, even one with colons", () => {
    expect(zoneBlockId(12, "plan:b")).toBe("zone:12:plan:b");
    expect(parseZoneBlock("zone:12:plan:b")).toEqual({ viewId: 12, itemId: "plan:b" });
  });
  it("is null for any other block", () => {
    expect(parseZoneBlock("m1:0")).toBeNull();
    expect(parseZoneBlock("zone:x:a")).toBeNull();
    expect(parseZoneBlock("zone:3:")).toBeNull();
  });
});

describe("vanishedBlocks", () => {
  const entries = [
    { block: "zone:1:a", text: "Publish\n- Steps: Commit" },
    { block: "zone:1:b", text: "Pick a mode\n- Mode: Safe" },
    { block: "m:0", text: "- Plan: Pro" },
  ];
  it("names the zone entries none of whose lines are in the draft", () => {
    expect(vanishedBlocks(entries, "typed first\n\nPick a mode\n- Mode: Safe")).toEqual(["zone:1:a"]);
  });
  it("an edited value is not a vanished entry while its block stands", () => {
    expect(vanishedBlocks(entries, "Publish\n- Steps: Commit, and more\nPick a mode\n- Mode: Safe")).toEqual([]);
  });
  it("a title with none of its lines does not keep an entry", () => {
    expect(vanishedBlocks(entries, "Publish\nPick a mode\n- Mode: Safe")).toEqual(["zone:1:a"]);
  });
  it("two entries with one title: a shared title does not keep the erased one", () => {
    const twins = [
      { block: "zone:1:a", text: "Publish\n- Steps: Commit" },
      { block: "zone:1:b", text: "Publish\n- When: Now" },
    ];
    expect(vanishedBlocks(twins, "Publish\n- When: Now")).toEqual(["zone:1:a"]);
  });
  it("a block whose lines are in the draft word for word is not taken by an entry that only shares its label", () => {
    const twins = [
      { block: "zone:1:a", text: "Pub\n- What: Commit" },
      { block: "zone:1:b", text: "Pub\n- What: Push" },
    ];
    expect(vanishedBlocks(twins, "Pub\n- What: Push")).toEqual(["zone:1:a"]);
  });
  it("an entry without labels that shares a zone title does not take the zone's title line", () => {
    const mixed = [
      { block: "m:0", text: "Publish" },
      { block: "zone:1:a", text: "Publish\n- What: X" },
    ];
    expect(vanishedBlocks(mixed, "Publish\n- What: X")).toEqual([]);
  });
  it("reads the labels of both formats: ending in a question mark, and with a colon added", () => {
    const formats = [{ block: "zone:1:a", text: "Plan\n- Which plan? Pro\n- Seats: 3" }];
    expect(vanishedBlocks(formats, "Plan\n- Which plan? Team\n- Seats: 5")).toEqual([]);
    expect(vanishedBlocks(formats, "Plan\n- Seats: 3\n- Which plan? Pro")).toEqual(["zone:1:a"]);
  });
  it("a value with paragraphs (a blank line inside) reads, also with a label after it", () => {
    const paragraphs = [{ block: "zone:1:a", text: "Notes\n- Text: first\n\nsecond\n- Mode: Safe" }];
    expect(vanishedBlocks(paragraphs, "Notes\n- Text: first\n\nsecond\n- Mode: Safe")).toEqual([]);
    expect(vanishedBlocks(paragraphs, "Notes\n- Text: first, edited\n\nsecond\n- Mode: Safe")).toEqual([]);
  });
  it("a value of several lines stays one block and does not swallow the next title", () => {
    const multi = [
      { block: "zone:1:a", text: "Notes\n- Text: first\nsecond\n- Mode: Safe" },
      { block: "zone:1:b", text: "Next\n- Mode: Fast" },
    ];
    expect(vanishedBlocks(multi, "Notes\n- Text: first\nsecond\n- Mode: Safe\nNext\n- Mode: Fast")).toEqual([]);
    expect(vanishedBlocks(multi, "Notes\n- Text: first\n- Mode: Safe\nNext\n- Mode: Fast")).toEqual([]);
    expect(vanishedBlocks(multi, "Notes\n- Text: first\nNext\n- Mode: Fast")).toEqual(["zone:1:a"]);
  });
  it("leaves entries that are not the zone's alone", () => {
    expect(vanishedBlocks(entries, "Publish\n- Steps: Commit\nPick a mode\n- Mode: Safe")).toEqual([]);
    expect(vanishedBlocks([entries[2]], "")).toEqual([]);
  });
});

describe("removeText", () => {
  it("takes the entry's lines and the line break that set them apart", () => {
    expect(removeText("hello\n\nPublish\n- Steps: Commit\n\nbye", "Publish\n- Steps: Commit")).toBe("hello\n\nbye");
    expect(removeText("hello\n\nPublish\n- Steps: Commit", "Publish\n- Steps: Commit")).toBe("hello");
    expect(removeText("Publish\n- Steps: Commit\nnext", "Publish\n- Steps: Commit")).toBe("next");
  });
  it("is null when the lines are not there whole", () => {
    expect(removeText("hello Publish\n- Steps: Commit", "Publish\n- Steps: Commit")).toBeNull();
  });
});
