// P3B-04: порядок причин блокировки в ops/rules.ts равен принятому шлюзу P3D-02b (`blockPrecedence`). Правило продублировано
// намеренно (application не импортирует orchestration, ADR-0001), расхождение ловит этот тест.
import { describe, expect, it } from "vitest";
import { BLOCK_PRECEDENCE, blockPrecedence } from "../src/core/orchestration/dispatch/current-work.ts";
import { resumeAvailability } from "../src/core/application/ops/recompute.ts";
import { BLOCK_ORDER, restoreBlock } from "../src/core/application/ops/rules.ts";
import { BLOCK_REASONS } from "../src/core/domain/index.ts";

describe("ops/rules ↔ current-work", () => {
  it("порядок причин совпадает с BLOCK_PRECEDENCE и покрывает словарь без двух пауз", () => {
    expect([...BLOCK_ORDER]).toEqual([...BLOCK_PRECEDENCE]);
    expect([...BLOCK_ORDER].sort()).toEqual([...BLOCK_REASONS].sort());
  });
  const group = (r: string) => (r.startsWith("paused") ? "paused" : ["unknown_attempt_state", "safe_mode"].includes(r) ? "unknown" : ["approval_required", "decision_pending", "acceptance_pending"].includes(r) ? "waiting_decision" : r === "context_missing" ? "needs_context" : "blocked");
  it("P3B-04c: пересчёт после паузы и планировщик выбирают одну причину из каждой пары", () => {
    const free = BLOCK_ORDER.filter((r) => !r.startsWith("paused"));
    expect(free).toHaveLength(22);
    for (const a of free) for (const b of free) {
      const sa = { availability: group(a), block_reason: a };
      const sb = { availability: group(b), block_reason: b };
      expect(resumeAvailability([a, b]), `${a}/${b}`).toEqual(blockPrecedence(sa as never, sb as never) === "replace" ? sb : sa);
    }
  });
  it("для каждой пары причин restoreBlock выбирает ту же старшую, что blockPrecedence", () => {
    for (const a of BLOCK_ORDER) for (const b of BLOCK_ORDER) {
      const sa = { availability: group(a), block_reason: a };
      const sb = { availability: group(b), block_reason: b };
      const chosen = restoreBlock([sa, sb] as never);
      expect(chosen, `${a}/${b}`).toEqual(blockPrecedence(sa, sb) === "replace" ? sb : sa);
    }
  });
});
