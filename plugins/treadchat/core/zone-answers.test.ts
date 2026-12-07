import { describe, expect, it } from "vitest";
import { zoneAnswerLines, type ZoneField } from "./zone-answers";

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
