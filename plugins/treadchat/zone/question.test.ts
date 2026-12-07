import { describe, expect, it } from "vitest";
import { describeIssues, parseView, viewSchema } from "./schema.js";

const viewWith = (item: Record<string, unknown>) => JSON.stringify({ title: "T", sections: [{ items: [{ id: "a", title: "A", ...item }] }] });
const field = (extra: Record<string, unknown> = {}) => ({ id: "do", label: "What to do", type: "multi", options: ["Commit", "Push"], ...extra });

function issuesOf(fields: unknown[]): string[] {
  const parsed = viewSchema.safeParse(JSON.parse(viewWith({ question: { fields } })));
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => issue.message);
}

describe("question items", () => {
  it("accepts a multi question", () => {
    const item = parseView(viewWith({ question: { fields: [field()] } })).sections[0]!.items[0]!;
    expect(item.question).toEqual({ fields: [{ id: "do", label: "What to do", type: "multi", options: ["Commit", "Push"] }] });
  });

  it("accepts every field type, and leaves question off an ordinary item", () => {
    const types = ["text", "number", "date", "list"].map((type, i) => ({ id: `f${i}`, label: type, type, required: true }));
    const item = parseView(viewWith({ question: { fields: [...types, field({ id: "pick", type: "single" })] } })).sections[0]!.items[0]!;
    expect(item.question!.fields.map((f) => f.type)).toEqual(["text", "number", "date", "list", "single"]);
    expect(parseView(viewWith({})).sections[0]!.items[0]!.question).toBeUndefined();
  });

  it("rejects malformed questions, one issue each, naming the field id", () => {
    const issues = (fields: unknown[]) => issuesOf(fields);
    expect(issues([field({ id: "bad", type: "radio" })])).toEqual([expect.stringContaining('field "bad"')]);
    expect(issues([field({ id: "dup" }), field({ id: "dup", label: "Again" })])).toEqual([expect.stringContaining('"dup"')]);
    expect(issuesOf(Array.from({ length: 21 }, (_, i) => field({ id: `f${i}` })))).toHaveLength(1);
    expect(issues([field({ id: "nopts", type: "single", options: undefined })])).toEqual([expect.stringContaining('field "nopts"')]);
    expect(issues([field({ id: "long", options: ["x".repeat(81)] })])).toEqual([expect.stringContaining('field "long"')]);
  });

  it("names the field in the parse error the agent reads", () => {
    expect(() => parseView(viewWith({ question: { fields: [field({ id: "bad", type: "radio" })] } }))).toThrow(/question\.fields\.0\.type: field "bad"/);
    const parsed = viewSchema.safeParse(JSON.parse(viewWith({ question: { fields: [] } })));
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(describeIssues(parsed.error)).toMatch(/question\.fields/);
  });

  it("limits ids, labels and option counts", () => {
    expect(issuesOf([field({ id: "Has Space" })])).toHaveLength(1);
    expect(issuesOf([field({ id: "a".repeat(41) })])).toHaveLength(1);
    expect(issuesOf([field({ label: "" })])).toHaveLength(1);
    expect(issuesOf([field({ options: Array.from({ length: 13 }, (_, i) => `o${i}`) })])).toHaveLength(1);
    expect(issuesOf([field({ options: Array.from({ length: 12 }, (_, i) => `o${i}`) })])).toHaveLength(0);
  });
});

describe("command actions are gone", () => {
  it("fails to parse a view with a command action", () => {
    const command = { type: "command", label: "Run", command: "ls" };
    expect(() => parseView(viewWith({ actions: [command] }))).toThrow(/actions\.0\.type/);
  });

  it("has no changes field either", () => {
    expect(parseView(viewWith({ changes: [{ label: "x", patch: "+a" }] })).sections[0]!.items[0]).not.toHaveProperty("changes");
  });
});
