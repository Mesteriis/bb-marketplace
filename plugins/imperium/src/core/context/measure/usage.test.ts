import { describe, expect, it } from "vitest";
import { advanceUsage, emptyUsage, newTokens, normalizedCounts, windowPercent, type UsageEvent } from "./usage.ts";

const counts = (n: number) => ({ input: n, cacheWrite: 0, cacheRead: 0, output: 0, total: n });
const turn = (seq: number, kind: "start" | "end", id: string): UsageEvent => ({ seq, at: seq, kind, turn: id, session: "s" });
const usage = (seq: number, id: string, n: number): Extract<UsageEvent, { kind: "tokens" }> => ({
  seq, at: seq, kind: "tokens", turn: id, session: "s", total: counts(n), last: counts(n),
});
const feed = (...events: UsageEvent[]) => events.reduce(advanceUsage, emptyUsage("th"));
const claude = {
  inputTokens: 24, cachedInputTokens: 1_151_402, cacheReadInputTokens: 1_074_872, cacheWriteInputTokens: 76_530,
  outputTokens: 25_019, reasoningOutputTokens: 0, totalTokens: 1_176_445,
};
const codex = {
  inputTokens: 11_045_559, cachedInputTokens: 10_812_985, outputTokens: 26_498, reasoningOutputTokens: 1_128, totalTokens: 11_072_057,
};

describe("показания BB", () => {
  it("разделяет вход, запись, чтение и выход; reasoning уже в выходе", () => {
    const c = normalizedCounts("claude-code", claude)!;
    const d = normalizedCounts("codex", codex)!;
    expect(c).toEqual({ input: 24, cacheWrite: 76_530, cacheRead: 1_074_872, output: 25_019, total: 1_176_445 });
    expect(d).toEqual({ input: 232_574, cacheWrite: 0, cacheRead: 10_812_985, output: 26_498, total: 11_072_057 });
    expect([newTokens(c), newTokens(d)]).toEqual([101_573, 259_072]);
    expect(normalizedCounts("unknown", codex)).toBeNull();
  });

  it("145 за тред, 45 за ход, повтор seq не суммируется", () => {
    const snapshot = feed(turn(1, "start", "a"), usage(2, "a", 100), turn(3, "end", "a"),
      turn(4, "start", "b"), usage(5, "b", 110), usage(6, "b", 145), usage(6, "b", 145), turn(8, "end", "b"));
    expect(snapshot.tokens?.total.total).toBe(145);
    expect(snapshot.turns.map(({ counts: measured }) => measured.total)).toEqual([100, 45]);
    expect(snapshot.cursor).toBe(8);
  });

  it("сброс сохраняет 12 с пометкой, второго итога нет", () => {
    const snapshot = feed(turn(1, "start", "a"), usage(2, "a", 145), turn(3, "end", "a"),
      turn(4, "start", "b"), usage(5, "b", 12), turn(6, "end", "b"));
    expect(snapshot.tokens?.total.total).toBe(12);
    expect(snapshot.gaps).toContain("reset");
    expect(snapshot.turns.map(({ turn: id }) => id)).toEqual(["a"]);
  });

  it("три хода и единственный снимок дают итог треда, но не разбивку", () => {
    const snapshot = feed(turn(1, "start", "a"), turn(2, "end", "a"), turn(3, "start", "b"), turn(4, "end", "b"),
      turn(5, "start", "c"), { ...usage(6, "c", 1_768_837), last: counts(203_851) }, turn(7, "end", "c"));
    expect(snapshot.tokens?.total.total).toBe(1_768_837);
    expect(snapshot.tokens?.last?.total).toBe(203_851);
    expect(snapshot.turns).toEqual([]);
    expect(snapshot.gaps).toContain("missing");
  });

  it("отсутствие отличается от нуля, оценка окна не становится точным процентом", () => {
    const window = { kind: "window", seq: 4, at: 4, used: 700, capacity: 1000, estimated: true, model: null } as const;
    expect(emptyUsage("th").tokens).toBeNull();
    const snapshot = feed(usage(3, "a", 0), window);
    expect(snapshot.tokens?.total.total).toBe(0);
    expect(windowPercent(snapshot.window)).toBeNull();
    expect(windowPercent({ ...window, estimated: false })).toBe(70);
  });
});
