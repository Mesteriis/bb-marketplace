// Tails, money 3 (`match.ts`, `apply.ts:466`): the worst case of a run of one sum — every operation sees every row of its
// week. Each pair of texts is compared once per call and neighbouring rows of a window are chained once, so 2 000 × 2 000
// takes well under 3 s of processor time (the bound leaves room for a loaded machine; the earlier 5,7 s still fails it) (before: 3,4–4,9 s; 5 000 × 5 000 took 19–28 s, now 3–6 s). Processor time, not
// the wall clock: a loaded machine does not stretch it. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements } from "../../src/core/zenmoney/match.ts";

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
const run = (n: number, text: string) => ({
  sides: Array.from({ length: n }, (_, i) => ({ key: `z${i}`, date: day(i % 5), minor: "-240", currency: "EUR", text, synced: true })),
  rows: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, date: day((i % 5) + 1), minor: "-240", currency: "EUR", description: "TMB METRO" })),
});

for (const [text, pairs, doubts] of [["Metro", 2000, 0], ["", 2000, 0]] as const) {
  test(`худший случай: 2 000 × 2 000 одной суммы за неделю (${text || "без названия"}) — ${pairs} пар, ${doubts} вопросов, меньше 3 с процессора`, () => {
    const { sides, rows } = run(2000, text);
    const cpu = process.cpuUsage();
    const result = pairStatements(sides, rows);
    const used = process.cpuUsage(cpu);
    const ms = (used.user + used.system) / 1000;
    assert.deepEqual([result.pairs.size, result.doubts.size], [pairs, doubts]);
    assert.ok(ms < 3000, `${ms} мс процессора`);
  });
}
