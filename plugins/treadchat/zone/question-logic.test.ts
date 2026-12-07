import { describe, expect, it } from "vitest";
import { answersInPlace, emptyValues, isAnswered, missingRequired } from "./question-logic";
import type { Field, Item } from "./schema";

const single: Field = { id: "go", label: "Publish how?", type: "single", options: ["Commit", "Commit and push"] };
const multi: Field = { id: "steps", label: "Steps", type: "multi", options: ["Commit", "Push"], required: true };
const text: Field = { id: "why", label: "Why", type: "text" };
const list: Field = { id: "files", label: "Files", type: "list" };

function item(fields: Field[]): Pick<Item, "question"> {
  return { question: { fields } };
}

describe("answersInPlace", () => {
  it("one or two single or multi fields answer in the banner", () => {
    expect(answersInPlace(item([multi]))).toBe(true);
    expect(answersInPlace(item([single, multi]))).toBe(true);
  });
  it("three fields, or any other type, open the panel", () => {
    expect(answersInPlace(item([single, multi, single]))).toBe(false);
    expect(answersInPlace(item([single, text]))).toBe(false);
    expect(answersInPlace(item([list]))).toBe(false);
  });
  it("an item without a question has nothing to answer in place", () => {
    expect(answersInPlace({ question: undefined })).toBe(false);
  });
});

describe("values", () => {
  it("start empty: text for one value, a list for many", () => {
    expect(emptyValues([single, multi, text, list])).toEqual({ go: "", steps: [], why: "", files: [] });
  });
  it("a blank string or an empty list is no answer", () => {
    expect(isAnswered("  ")).toBe(false);
    expect(isAnswered([])).toBe(false);
    expect(isAnswered(undefined)).toBe(false);
    expect(isAnswered("Pro")).toBe(true);
    expect(isAnswered(["a"])).toBe(true);
  });
  it("lists the required fields still without an answer", () => {
    expect(missingRequired([single, multi], { go: "Commit", steps: [] }).map((field) => field.id)).toEqual(["steps"]);
    expect(missingRequired([single, multi], { steps: ["Push"] })).toEqual([]);
  });
});
