import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createRustCore, type RustJson } from "../../src/adapters/bb/rust-core.ts";

const path = process.env.IMPERIUM_PERF_PROBE;
it.skipIf(path === undefined)("оценивает все сырые серии нагрузочной пробы без подбора порогов", async () => {
  const probe = JSON.parse(readFileSync(path!, "utf8")) as { seconds: number; prior_seconds?: number; iterations: number;
    pairs: { percent: 100 | 150 | 200; series: { base: number[]; candidate: number[] }[] }[] };
  const core = createRustCore();
  await core.start();
  try {
    const groups = { 100: { pairs: 0, signals: 0, confirmed: 0 }, 150: { pairs: 0, signals: 0, confirmed: 0 },
      200: { pairs: 0, signals: 0, confirmed: 0 } };
    const medians: number[] = [];
    for (const { percent, series } of probe.pairs) {
      const group = groups[percent];
      group.pairs += 1;
      let previous: "errors" | "regression" | null = null;
      for (const pair of series) {
        medians.push(...pair.base);
        const facts = { scenario_id: "счёт", scenario_version: "1", warmup: 1,
          env_fingerprint: "a".repeat(64), tree_sha256: "b".repeat(64), total: 6, errors: 0 };
        const payload: RustJson = {
          base: { ...facts, side: "base", samples_us: pair.base },
          candidate: { ...facts, side: "candidate", samples_us: pair.candidate },
          limits: { min_samples: 6, max_regression_permille: 250 },
          confirmation: { previous, min_delta_us: 50_000, min_base_us: 200_000 },
        };
        const result = core.call("quality_performance", payload) as { signal: string; confirmed: boolean };
        if (result.signal === "regression") group.signals += 1;
        if (result.confirmed) group.confirmed += 1;
        previous = result.signal === "regression" || result.signal === "errors" ? result.signal : null;
      }
    }
    medians.sort((a, b) => a - b);
    const result = JSON.stringify({ seconds: probe.seconds, medianBaseUs: medians[Math.floor(medians.length / 2)], groups });
    if (process.env.IMPERIUM_PERF_RESULT) writeFileSync(process.env.IMPERIUM_PERF_RESULT, result + "\n");
    console.log(result);
    expect(probe.seconds + (probe.prior_seconds ?? 0)).toBeLessThan(600);
    expect(groups[100].signals).toBe(0);
    expect(groups[100].confirmed).toBe(0);
    if (probe.prior_seconds) {
      expect([groups[100].pairs, groups[150].pairs, groups[200].pairs]).toEqual([5, 8, 8]);
    } else {
      expect(groups[200].confirmed).toBeGreaterThanOrEqual(9);
      expect(groups[150].confirmed).toBeGreaterThanOrEqual(7);
    }
  } finally {
    core.dispose();
  }
});
