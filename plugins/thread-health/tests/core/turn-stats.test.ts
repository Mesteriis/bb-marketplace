import { describe, expect, it } from "vitest";
import { diagnose } from "../../src/core/diagnose.ts";
import { DEFAULT_THRESHOLDS } from "../../src/core/thresholds.ts";
import { buildTurnStats } from "../../src/core/turn-stats.ts";
import type { ThreadEventLite } from "../../src/core/types.ts";

const completedTurn = (seq: number): ThreadEventLite[] => [
  { seq, type: "turn/started", createdAt: seq * 1000 },
  { seq: seq + 1, type: "turn/completed", createdAt: seq * 1000 + 500, turnStatus: "completed" },
];

describe("buildTurnStats", () => {
  it("counts drops and first-item delay per turn", () => {
    const r = buildTurnStats([
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "provider/error", createdAt: 9000, errorCategory: "stream-disconnected" },
      { seq: 3, type: "provider/error", createdAt: 20000, errorCategory: "stream-disconnected" },
      { seq: 4, type: "turn/completed", createdAt: 21000, turnStatus: "failed" },
      { seq: 5, type: "turn/started", createdAt: 30000 },
      { seq: 6, type: "item/started", createdAt: 113000 },
      { seq: 7, type: "turn/completed", createdAt: 120000, turnStatus: "completed" },
    ]);
    expect(r.turns).toEqual([
      { status: "failed", streamDrops: 2, firstItemDelayMs: null },
      { status: "completed", streamDrops: 0, firstItemDelayMs: 83000 },
    ]);
  });

  it("drops events before the first turn start and keeps a running turn", () => {
    const r = buildTurnStats([
      { seq: 1, type: "provider/error", createdAt: 100, errorCategory: "stream-disconnected" },
      { seq: 2, type: "turn/completed", createdAt: 200, turnStatus: "completed" },
      { seq: 3, type: "turn/started", createdAt: 300 },
    ]);
    expect(r.turns).toEqual([{ status: "running", streamDrops: 0, firstItemDelayMs: null }]);
  });

  it("returns no turns for an empty page", () => {
    expect(buildTurnStats([])).toEqual({ turns: [], context: null });
  });

  it("keeps only the last three turns", () => {
    const turnWithDrops = (seq: number, drops: number): ThreadEventLite[] => [
      { seq, type: "turn/started", createdAt: seq * 1000 },
      ...Array.from({ length: drops }, (_, i): ThreadEventLite => ({
        seq: seq + 1 + i,
        type: "provider/error",
        createdAt: seq * 1000 + 1 + i,
        errorCategory: "stream-disconnected",
      })),
      { seq: seq + 1 + drops, type: "turn/completed", createdAt: seq * 1000 + 500, turnStatus: "completed" },
    ];
    const r = buildTurnStats([turnWithDrops(10, 1), turnWithDrops(20, 2), turnWithDrops(30, 3), turnWithDrops(40, 4)].flat());
    expect(r.turns.map((t) => t.streamDrops)).toEqual([2, 3, 4]);
  });

  it("skips a usage event without tokens and keeps the earlier reading", () => {
    const r = buildTurnStats([
      { seq: 1, type: "thread/contextWindowUsage/updated", createdAt: 100, usedTokens: 201240, windowTokens: 258400 },
      { seq: 2, type: "thread/contextWindowUsage/updated", createdAt: 200 },
      { seq: 3, type: "thread/contextWindowUsage/updated", createdAt: 300, usedTokens: 5 },
    ]);
    expect(r.context).toEqual({ usedTokens: 201240, windowTokens: 258400, turnsSinceCompaction: null });
  });

  it("reads context usage and turns since compaction", () => {
    const r = buildTurnStats([
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "thread/contextWindowUsage/updated", createdAt: 1500, usedTokens: 100, windowTokens: 258400 },
      { seq: 3, type: "turn/completed", createdAt: 2000, turnStatus: "completed" },
      { seq: 4, type: "thread/compacted", createdAt: 3000 },
      { seq: 5, type: "turn/started", createdAt: 4000 },
      { seq: 6, type: "thread/contextWindowUsage/updated", createdAt: 4500, usedTokens: 201240, windowTokens: 258400 },
      { seq: 7, type: "turn/completed", createdAt: 5000, turnStatus: "completed" },
      { seq: 8, type: "turn/started", createdAt: 6000 },
    ]);
    expect(r.context).toEqual({ usedTokens: 201240, windowTokens: 258400, turnsSinceCompaction: 2 });
  });

  it("reports null turnsSinceCompaction when the page has no compaction", () => {
    const r = buildTurnStats([
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "thread/contextWindowUsage/updated", createdAt: 1500, usedTokens: 10, windowTokens: 100 },
    ]);
    expect(r.context).toEqual({ usedTokens: 10, windowTokens: 100, turnsSinceCompaction: null });
  });

  it("sorts unordered input by seq", () => {
    const r = buildTurnStats([
      { seq: 3, type: "turn/completed", createdAt: 3000, turnStatus: "completed" },
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "item/started", createdAt: 1400 },
    ]);
    expect(r.turns).toEqual([{ status: "completed", streamDrops: 0, firstItemDelayMs: 400 }]);
  });

  it("closes an open turn as running when a new turn starts", () => {
    const r = buildTurnStats([
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "provider/error", createdAt: 1100, errorCategory: "stream-disconnected" },
      { seq: 3, type: "turn/started", createdAt: 2000 },
      { seq: 4, type: "turn/completed", createdAt: 2500, turnStatus: "interrupted" },
    ]);
    expect(r.turns).toEqual([
      { status: "running", streamDrops: 1, firstItemDelayMs: null },
      { status: "interrupted", streamDrops: 0, firstItemDelayMs: null },
    ]);
  });

  it("ignores provider errors of other categories", () => {
    const r = buildTurnStats([
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "provider/error", createdAt: 1100, errorCategory: "rate-limited" },
      { seq: 3, type: "turn/completed", createdAt: 1200, turnStatus: "completed" },
    ]);
    expect(r.turns).toEqual([{ status: "completed", streamDrops: 0, firstItemDelayMs: null }]);
  });

  it("takes context from before the first turn and nulls a zero window", () => {
    const early = buildTurnStats([
      { seq: 1, type: "thread/contextWindowUsage/updated", createdAt: 100, usedTokens: 50, windowTokens: 200 },
    ]);
    expect(early).toEqual({ turns: [], context: { usedTokens: 50, windowTokens: 200, turnsSinceCompaction: null } });
    const zero = buildTurnStats([
      { seq: 1, type: "thread/contextWindowUsage/updated", createdAt: 100, usedTokens: 50, windowTokens: 0 },
    ]);
    expect(zero.context).toBeNull();
  });

  it("forgets the usage reported before a compaction and counts only what follows it", () => {
    const before: ThreadEventLite[] = [
      { seq: 1, type: "turn/started", createdAt: 1000 },
      { seq: 2, type: "thread/contextWindowUsage/updated", createdAt: 1500, usedTokens: 250000, windowTokens: 258400 },
      { seq: 3, type: "turn/completed", createdAt: 2000, turnStatus: "completed" },
      { seq: 4, type: "thread/compacted", createdAt: 3000 },
    ];
    const compacted = buildTurnStats(before);
    expect(compacted.context).toBeNull();
    const d = diagnose({ attachments: null, turns: compacted.turns, context: compacted.context }, DEFAULT_THRESHOLDS);
    expect(d.signs.find((sign) => sign.id === "context-limit")?.severity).toBe("unknown");
    expect(d.showBanner).toBe(false);

    const after = buildTurnStats([
      ...before,
      { seq: 5, type: "thread/contextWindowUsage/updated", createdAt: 3500, usedTokens: 40000, windowTokens: 258400 },
    ]);
    expect(after.context).toEqual({ usedTokens: 40000, windowTokens: 258400, turnsSinceCompaction: 0 });
  });
});
