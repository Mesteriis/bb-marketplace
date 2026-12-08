// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/closing.test.ts (the banner and panel cases stay with those components)
import { describe, expect, it } from "vitest";
import { closingItem, fillTally, openBeforeClosing, stepsBefore, tally, type ClosingSource } from "./closing.js";
import { parseView } from "./schema.js";

const finding = (id: string) => ({ id, title: id, actions: [{ type: "message", label: "Attach", text: `Attach ${id}` }] });
const verdict = {
  id: "verdict",
  title: "Submit as Request changes",
  summary: "Done with the findings: {tally}.",
  closing: true,
  actions: [{ type: "message", label: "Submit review", text: "Submit the review ({tally})." }],
};

function stored(items: ClosingSource["items"] = {}, sections: unknown[] = [{ items: [verdict, finding("a"), finding("b"), finding("c")] }]): ClosingSource {
  return { view: parseView(JSON.stringify({ title: "Review", sections })), items };
}

const removed = { state: "removed" as const, result: null };
const done = (label: string) => ({ state: "done" as const, result: { label } });

describe("closing step", () => {
  it("is left out of the steps before it", () => {
    expect(closingItem(stored())?.id).toBe("verdict");
    expect(stepsBefore(stored()).map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(closingItem(stored({}, [{ items: [finding("a")] }]))).toBeUndefined();
  });

  it("counts what is left and tallies what was done", () => {
    const some = stored({ a: done("Attach"), c: { state: "dismissed", result: null } });
    expect(openBeforeClosing(some)).toBe(1);
    expect(tally(some)).toBe("1 Attach, 1 open, 1 dismissed");
    expect(fillTally("Submit ({tally})", some)).toBe("Submit (1 Attach, 1 open, 1 dismissed)");
    expect(fillTally("No tally here", some)).toBe("No tally here");
  });

  it("is zero open once every step before it is handled", () => {
    const rest = stored({ a: done("Attach"), b: done("Attach"), c: { state: "dismissed", result: null } });
    expect(openBeforeClosing(rest)).toBe(0);
    expect(tally(rest)).toBe("2 Attach, 1 dismissed");
  });

  it("allows one closing step, and only in the cards layout", () => {
    expect(() => stored({}, [{ items: [verdict, { ...verdict, id: "verdict-2" }] }])).toThrow(/at most one closing step/);
    expect(() => parseView(JSON.stringify({ title: "List", layout: "list", sections: [{ items: [verdict] }] }))).toThrow(/closing step needs the "cards" layout/);
  });
});

describe("tally with removed items", () => {
  it("leaves a removed item out, whatever it was before", () => {
    const some = stored({ a: done("Attach"), b: removed, c: { state: "removed" as const, result: { label: "Attach" } } });
    expect(tally(some)).toBe("1 Attach");
  });
});
