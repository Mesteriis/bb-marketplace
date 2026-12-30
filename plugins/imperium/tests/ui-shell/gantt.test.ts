import { it, expect } from "vitest";
import { timeline } from "../../src/ui/pipeline/timeline.ts";

const row = (cardId: string, after: string[], startedAt: number | null = null, endedAt: number | null = null) => ({
  state: "new" as const,
  cardId,
  after,
  blocks: [],
  createdAt: 100,
  startedAt,
  endedAt,
});
it("shows real intervals, dependency waits and untimed successive waves", () => {
  const data = timeline([row("c", ["a", "b"]), row("a", [], 100, 200), row("b", [], 150), row("d", ["c"]), row("e", ["a"])], 500);
  expect(data.get("b")?.end).toBe(500);
  expect(data.get("c")?.waitEnd).toBe(500);
  expect(data.get("c")?.level).toBe(1);
  expect(data.get("d")?.level).toBe(2);
  expect(data.get("e")?.level).toBe(1);
  expect(data.get("e")?.waitEnd).toBe(200);
  expect(data.get("d")?.start).toBeNull();
  expect(data.get("a")?.next).toEqual(["c", "e"]);
});
it("does not invent a wait after creation when the prerequisite was already done", () => {
  expect(timeline([row("a", [], 10, 50), row("b", ["a"])], 600).get("b")?.waitEnd).toBeNull();
});
