import { describe, expect, it } from "vitest";
import { diagnose } from "../../src/core/diagnose.ts";
import { DEFAULT_THRESHOLDS } from "../../src/core/thresholds.ts";
import type { AttachmentWeight, ContextUsage, Diagnosis, SignId, TurnStat } from "../../src/core/types.ts";

const T = DEFAULT_THRESHOLDS;
const turn = (
  status: TurnStat["status"],
  streamDrops = 0,
  firstItemDelayMs: number | null = 1000,
): TurnStat => ({ status, streamDrops, firstItemDelayMs });
const weight = (totalBytes: number): AttachmentWeight => ({
  totalBytes,
  audio: { count: 1, bytes: totalBytes },
  image: { count: 0, bytes: 0 },
  other: { count: 0, bytes: 0 },
});
const ctx = (pct: number, turnsSinceCompaction: number | null = null): ContextUsage => ({
  usedTokens: pct * 1000,
  windowTokens: 100_000,
  turnsSinceCompaction,
});
const quiet = [turn("completed"), turn("completed"), turn("completed")];
const sev = (d: Diagnosis, id: SignId) => d.signs.find((s) => s.id === id)!.severity;

describe("diagnose", () => {
  it("flags the 2026-12-16 incident as overloaded", () => {
    const d = diagnose(
      {
        attachments: weight(59_600_000),
        turns: [turn("completed"), turn("failed", 6, null), turn("failed", 6, null)],
        context: { usedTokens: 201240, windowTokens: 258400, turnsSinceCompaction: 2 },
      },
      T,
    );
    expect(sev(d, "heavy-history")).toBe("critical");
    expect(sev(d, "stream-drops")).toBe("critical");
    expect(sev(d, "context-limit")).toBe("ok");
    expect(d.signs.find((s) => s.id === "context-limit")!.value).toBe(77);
    expect(d.signs.find((s) => s.id === "heavy-history")!.text).toBe("Каждый запрос несёт 59,6 МБ вложений");
    expect(d.status).toBe("overloaded");
    expect(d.showBanner).toBe(true);
  });

  it("is healthy for a quiet thread", () => {
    const d = diagnose({ attachments: weight(0), turns: quiet, context: ctx(40) }, T);
    expect(d.signs.map((s) => s.severity)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(d.status).toBe("healthy");
    expect(d.showBanner).toBe(false);
  });

  it("heavy history boundaries", () => {
    const at = (b: number) => sev(diagnose({ attachments: weight(b), turns: quiet, context: ctx(40) }, T), "heavy-history");
    expect(at(7_999_999)).toBe("ok");
    expect(at(8_000_000)).toBe("warn");
    expect(at(31_999_999)).toBe("warn");
    expect(at(32_000_000)).toBe("critical");
  });

  it("carries thresholds in the unit of value", () => {
    const d = diagnose({ attachments: weight(1), turns: quiet, context: ctx(40) }, T);
    const by = (id: SignId) => d.signs.find((s) => s.id === id)!;
    expect([by("heavy-history").warnAt, by("heavy-history").criticalAt]).toEqual([8_000_000, 32_000_000]);
    expect([by("stream-drops").warnAt, by("stream-drops").criticalAt]).toEqual([3, 2]);
    expect([by("context-limit").warnAt, by("context-limit").criticalAt]).toEqual([85, 95]);
    expect([by("slow-start").warnAt, by("slow-start").criticalAt]).toEqual([45_000, null]);
  });

  it("stream drops boundaries", () => {
    const at = (turns: TurnStat[]) => sev(diagnose({ attachments: weight(0), turns, context: ctx(40) }, T), "stream-drops");
    expect(at([turn("completed", 1), turn("completed", 1), turn("completed")])).toBe("ok");
    expect(at([turn("completed"), turn("completed"), turn("completed", 3)])).toBe("warn");
    expect(at([turn("completed"), turn("failed", 1), turn("failed", 1)])).toBe("critical");
    expect(at([turn("completed"), turn("failed"), turn("failed")])).toBe("ok");
    expect(at([turn("failed", 1)])).toBe("ok");
  });

  it("context boundaries", () => {
    const at = (c: ContextUsage) => sev(diagnose({ attachments: weight(0), turns: quiet, context: c }, T), "context-limit");
    expect(at(ctx(84))).toBe("ok");
    expect(at(ctx(85))).toBe("warn");
    expect(at(ctx(95, 4))).toBe("critical");
    expect(at(ctx(95, 5))).toBe("warn");
    expect(at(ctx(95, null))).toBe("warn");
  });

  it("slow start needs two turns in a row", () => {
    const at = (delays: (number | null)[]) =>
      sev(
        diagnose({ attachments: weight(0), turns: delays.map((d) => turn("completed", 0, d)), context: ctx(40) }, T),
        "slow-start",
      );
    expect(at([1000, 45000])).toBe("ok");
    expect(at([45000, 45000])).toBe("warn");
    expect(at([45000, null])).toBe("ok");
    expect(at([45000])).toBe("ok");
  });

  it("one warn is attention without a banner, two warns show the banner", () => {
    const one = diagnose({ attachments: weight(8_000_000), turns: quiet, context: ctx(40) }, T);
    expect(one.status).toBe("attention");
    expect(one.showBanner).toBe(false);
    const two = diagnose({ attachments: weight(8_000_000), turns: quiet, context: ctx(85) }, T);
    expect(two.status).toBe("overloaded");
    expect(two.showBanner).toBe(true);
  });

  it("unknown inputs do not raise severity", () => {
    const d = diagnose({ attachments: null, turns: [], context: null }, T);
    expect(sev(d, "heavy-history")).toBe("unknown");
    expect(sev(d, "context-limit")).toBe("unknown");
    expect(sev(d, "stream-drops")).toBe("ok");
    expect(sev(d, "slow-start")).toBe("ok");
    expect(d.signs.find((s) => s.id === "heavy-history")!.value).toBeNull();
    expect(d.status).toBe("healthy");
    expect(d.showBanner).toBe(false);
  });

  it("always returns four signs in SignId order", () => {
    const d = diagnose({ attachments: null, turns: [], context: null }, T);
    expect(d.signs.map((s) => s.id)).toEqual(["heavy-history", "stream-drops", "context-limit", "slow-start"]);
  });

  it("computes the context percent without float error", () => {
    const d = diagnose(
      { attachments: weight(0), turns: quiet, context: { usedTokens: 57, windowTokens: 100, turnsSinceCompaction: null } },
      T,
    );
    expect(d.signs.find((s) => s.id === "context-limit")!.value).toBe(57);
  });

  it("mentions compaction only for a critical context sign", () => {
    const text = (c: ContextUsage) =>
      diagnose({ attachments: weight(0), turns: quiet, context: c }, T).signs.find((s) => s.id === "context-limit")!.text;
    expect(text(ctx(40))).toBe("Контекст заполнен на 40%");
    expect(text(ctx(90))).toBe("Контекст заполнен на 90%");
    expect(text(ctx(95, 5))).toBe("Контекст заполнен на 95%");
    expect(text(ctx(95, 4))).toBe("Контекст заполнен на 95%, сжатие уже не помогает");
  });
});
