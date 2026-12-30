import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createRustCore, type RustJson } from "../../src/adapters/bb/rust-core.ts";

type Observation = { cpu: number; wall: number };
type Series = { base: Observation[]; candidate: Observation[] };
type Group = { seconds: number; pairs: { percent: 100 | 150 | 200; series: Series[] }[] };
type Probe = { seconds: number; calibration_cpu_us: number[]; count_per_child: number; groups: Record<"loaded" | "idle", Group> };
type Core = ReturnType<typeof createRustCore>;
type Previous = "regression" | "errors" | null;
const scope = process.env.IMPERIUM_CPU_PROBE;
const literals = [100, 150, 200] as const;

function assess(core: Core, pair: Series, previous: Previous) {
  const side = (name: keyof Series) => ({
    side: name, scenario_id: "счёт", scenario_version: "CPU", warmup: 1,
    env_fingerprint: "a".repeat(64), tree_sha256: "b".repeat(64),
    total: 6, errors: 0, samples_us: pair[name].map(item => item.cpu),
  });
  const payload: RustJson = {
    base: side("base"), candidate: side("candidate"), limits: { min_samples: 6, max_regression_permille: 250 },
    confirmation: { previous, min_delta_us: 50_000, min_base_us: 0,
      wall: { base: pair.base.map(item => item.wall), candidate: pair.candidate.map(item => item.wall) } },
  };
  return core.call("quality_performance", payload) as {
    signal: string; confirmed: boolean; base_cpu_median_us: number;
  };
}

function evaluate(core: Core, run: Group) {
  const counts = { 100: { pairs: 0, signals: 0, confirmed: 0 }, 150: { pairs: 0, signals: 0, confirmed: 0 },
    200: { pairs: 0, signals: 0, confirmed: 0 } };
  const causes: Record<string, number> = {};
  const bases: number[] = [];
  for (const { percent, series } of run.pairs) {
    const group = counts[percent];
    group.pairs += 1;
    let previous: Previous = null;
    for (const pair of series) {
      const result = assess(core, pair, previous);
      causes[result.signal] = (causes[result.signal] ?? 0) + 1;
      bases.push(result.base_cpu_median_us);
      if (result.signal === "regression") group.signals += 1;
      if (result.confirmed) group.confirmed += 1;
      previous = result.signal === "regression" || result.signal === "errors" ? result.signal : null;
    }
  }
  bases.sort((a, b) => a - b);
  return { seconds: run.seconds, minBaseUs: bases[0], medianBaseUs: bases[Math.floor(bases.length / 2)], counts, causes };
}

it.skipIf(!scope)("оценивает обе пробы CPU по прежним порогам без исключения серий", async () => {
  const probe = JSON.parse(readFileSync(scope!, "utf8")) as Probe;
  const core = createRustCore();
  await core.start();
  try {
    const result = { seconds: probe.seconds, calibrationCpuUs: probe.calibration_cpu_us,
      loaded: evaluate(core, probe.groups.loaded), idle: evaluate(core, probe.groups.idle) };
    const text = JSON.stringify(result);
    if (process.env.IMPERIUM_CPU_RESULT) writeFileSync(process.env.IMPERIUM_CPU_RESULT, text + "\n");
    console.log(text);
    expect(result.seconds).toBeLessThan(480);
    expect(literals.map(key => result.loaded.counts[key].pairs)).toEqual([40, 10, 10]);
    expect(literals.map(key => result.idle.counts[key].pairs)).toEqual([10, 10, 10]);
    for (const group of [result.loaded, result.idle]) {
      expect(group.causes.too_short ?? 0).toBe(0);
      expect(group.causes.near_minimum ?? 0).toBe(0);
      expect(group.counts[100].confirmed).toBe(0);
      expect(group.counts[200].confirmed).toBeGreaterThanOrEqual(9);
      expect(group.counts[150].confirmed).toBeGreaterThanOrEqual(7);
    }
  } finally {
    core.dispose();
  }
});
