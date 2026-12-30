import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { PerformanceItem, PerformanceRule, PerformanceSummary } from "../../core/domain/quality-performance.ts";
import type { QualityChangedPath } from "../../core/ports/quality-measure.ts";
import type { performanceHostResult } from "./quality-performance-host.ts";
import { matchesPerformancePaths, PERFORMANCE_RETRY_MS, readPerformancePolicy, type PerformanceScenario } from "./quality-performance-policy.ts";

type RunResult = z.infer<typeof performanceHostResult>;
type Series = Extract<RunResult, { status: "ok" }>;
type Call = (op: "quality_performance", payload: unknown) => unknown;
const signalSchema = z.enum(["clear", "invalid", "incomparable", "insufficient", "base_errors",
  "too_short", "near_minimum", "waits", "noisy", "uncertain", "regression", "errors"]);
type Signal = z.infer<typeof signalSchema>;
type Suspect = Extract<Signal, "regression" | "errors">;
type Previous = { readonly kind: Suspect; readonly fingerprint: string };
const fingerprint = (result: Series): string =>
  JSON.stringify([result.revisions ?? null, result.base.tree, result.candidate.tree, result.environment]);
const answer = z.object({
  perf_rules_version: z.enum(["3", "4"]), signal: signalSchema, confirmed: z.boolean(),
  p95_us: z.number().int().nonnegative().optional(), base_p95_us: z.number().int().nonnegative().optional(),
  cpu_median_us: z.number().int().nonnegative().optional(), base_cpu_median_us: z.number().int().nonnegative().optional(),
});
const RETRY = new Set<Signal>(["regression", "errors", "noisy", "uncertain", "insufficient"]);
const round = Math.round;

function limitsOf(scenario: PerformanceScenario) {
  return { mode: "no-regression", min_samples: scenario.minSamples, required: true,
    p95_max_us: round(scenario.maxP95Ms * 1000), max_error_ppm: round(scenario.maxErrorRate * 1_000_000),
    max_noise_cv_permille: round(scenario.maxNoiseCv * 1000), max_regression_permille: round(scenario.maxRegressionPercent * 10) };
}

function evaluate(core: Call, scenario: PerformanceScenario, result: Series, previous: Previous | undefined) {
  const facts = { scenario_id: scenario.id, scenario_version: scenario.scenarioVersion, warmup: scenario.warmup, env_fingerprint: result.environment };
  const series = ({ samples, errors, tree }: Series["base"], side: "base" | "candidate") => ({
    ...facts, side, tree_sha256: tree, samples_us: samples, errors, total: scenario.iterations,
  });
  return answer.parse(core("quality_performance", {
    base: series(result.base, "base"), candidate: series(result.candidate, "candidate"), limits: limitsOf(scenario),
    confirmation: { previous: previous?.fingerprint === fingerprint(result) ? previous.kind : null, min_delta_us: round(scenario.minRegressionMs * 1000), min_base_us: 0,
      ...(scenario.metric === "time" ? { wall: { base: result.base.wallUs, candidate: result.candidate.wallUs } } : {}) },
  }));
}

function ppm(errors: number, total: number) { return round(errors * 1_000_000 / total); }

const signalRules: Readonly<Record<Exclude<Signal, "clear">, PerformanceRule>> = {
  too_short: "perf_too_short", near_minimum: "perf_near_minimum", waits: "perf_waits", invalid: "perf_invalid_sample", incomparable: "perf_incomparable",
  insufficient: "perf_insufficient_samples", base_errors: "perf_base_exit", noisy: "perf_noisy",
  uncertain: "perf_uncertain", regression: "perf_regression", errors: "perf_error_rate",
};

function finding(summary: PerformanceSummary, rule: PerformanceRule, kind: PerformanceItem["kind"],
  value = 0, limit = 0, base: number | null = null, extra: { readonly exitCode?: number | null; readonly file?: string } = {}): PerformanceItem {
  return { detail: { ...summary, rule, ruleLimit: limit, ...extra }, kind, value, limit, base };
}

function signalFinding(summary: PerformanceSummary, result: Series, verdict: z.infer<typeof answer>, scenario: PerformanceScenario) {
  const { signal, confirmed } = verdict;
  if (signal === "clear") return [];
  const rule = signalRules[signal];
  if (signal === "errors") return [finding(summary, rule, confirmed ? "new" : "remark",
    ppm(result.candidate.errors, scenario.iterations), limitsOf(scenario).max_error_ppm)];
  if (signal === "regression") return [finding(summary, rule, confirmed ? "grown" : "remark", 0, limitsOf(scenario).max_regression_permille)];
  if (signal === "base_errors") return [finding(summary, rule, "remark", 0, 0, null,
    { ...(result.base.exitCode === undefined ? {} : { exitCode: result.base.exitCode }) })];
  return [finding(summary, rule, "remark")];
}

function p95Finding(summary: PerformanceSummary, confirmed: boolean, limit: number): PerformanceItem[] {
  const { p95Us, baseP95Us } = summary;
  if (p95Us === undefined || p95Us <= limit) return [];
  const kind = baseP95Us !== undefined && baseP95Us > limit ? "debt" : confirmed ? "new" : "remark";
  return [finding(summary, "perf_p95_exceeded", kind, p95Us, limit, baseP95Us ?? null)];
}

function scenarioSummary(scenario: PerformanceScenario): PerformanceSummary {
  return { scenario: scenario.id, metric: scenario.metric, scriptSource: "candidate" };
}

type Measure = { readonly summary: PerformanceSummary; readonly findings: PerformanceItem[]; readonly retry?: boolean; readonly previous?: Previous };

function compared(core: Call, scenario: PerformanceScenario, result: Series, previous: Previous | undefined): Measure {
  if (scenario.metric === "time" && (!result.base.wallUs || !result.candidate.wallUs)) {
    return skipped(scenarioSummary(scenario), "perf_cpu_unavailable", previous);
  }
  const verdict = evaluate(core, scenario, result, previous);
  const summary: PerformanceSummary = { ...scenarioSummary(scenario),
    ...(verdict.p95_us === undefined ? {} : { p95Us: verdict.p95_us }),
    ...(verdict.base_p95_us === undefined ? {} : { baseP95Us: verdict.base_p95_us }),
    ...(verdict.cpu_median_us === undefined ? {} : { cpuMedianUs: verdict.cpu_median_us }),
    ...(verdict.base_cpu_median_us === undefined ? {} : { baseCpuMedianUs: verdict.base_cpu_median_us }),
    errors: result.candidate.errors, baseErrors: result.base.errors, total: scenario.iterations,
    baseTotal: scenario.iterations, networkIsolated: result.networkIsolated,
    ...(result.scriptPaths?.length ? { scriptPaths: result.scriptPaths } : {}),
    scriptSource: result.scriptPaths?.length === 0 && scenario.files.length > 0 ? "trusted" : "candidate",
  };
  const findings = [
    ...p95Finding(summary, verdict.confirmed && verdict.signal === "regression", limitsOf(scenario).p95_max_us),
    ...signalFinding(summary, result, verdict, scenario),
  ];
  if (previous !== undefined && !verdict.confirmed) findings.push(finding(summary, "perf_unconfirmed", "remark"));
  const pending = verdict.signal === "regression" || verdict.signal === "errors"
    ? { previous: { kind: verdict.signal, fingerprint: fingerprint(result) } } : {};
  return { summary, findings, retry: RETRY.has(verdict.signal), ...pending };
}

type Reader = (scenario: string, remainingMs: number) => Promise<RunResult>;

async function measureScenario(read: Reader, core: Call, scenario: PerformanceScenario, deadline: number, previous?: Previous): Promise<Measure> {
  const summary = scenarioSummary(scenario);
  const remainingMs = Math.floor(deadline - performance.now());
  if (remainingMs <= 0) return skipped(summary, "perf_budget", previous);
  try {
    const result = await read(scenario.id, remainingMs);
    if (result.status === "ok") return compared(core, scenario, result, previous);
    return { ...skipped(summary, `perf_${result.status}`, previous), retry: result.status === "busy" };
  } catch {
    return skipped(summary, "perf_unavailable", previous);
  }
}

function skipped(summary: PerformanceSummary, rule: PerformanceRule, previous?: Previous): Measure {
  const findings = [finding(summary, rule, "remark")];
  if (previous !== undefined) findings.push(finding(summary, "perf_unconfirmed", "remark"));
  return { summary, findings };
}

async function repeatUncertain(results: Measure[], scenarios: readonly PerformanceScenario[], read: Reader, core: Call,
  deadline: number, signal: AbortSignal, wait: (ms: number, signal: AbortSignal) => Promise<void>) {
  const pending = results.flatMap(({ retry }, index) => retry ? [index] : []);
  if (pending.length === 0) return;
  if (deadline - performance.now() <= PERFORMANCE_RETRY_MS) {
    for (const index of pending) {
      const current = results[index]!;
      if (current.previous !== undefined) current.findings.push(finding(current.summary, "perf_unconfirmed", "remark"));
    }
    return;
  }
  await wait(PERFORMANCE_RETRY_MS, signal);
  for (const index of pending) {
    signal.throwIfAborted();
    results[index] = await measureScenario(read, core, scenarios[index]!, deadline, results[index]?.previous);
  }
}

function scriptChanges(scenario: PerformanceScenario, summary: PerformanceSummary, changes: readonly QualityChangedPath[]) {
  return scenario.files.filter(file => changes.some(({ path, previous }) => file === path || file === previous))
    .map(file => finding(summary, "perf_script_changed", "remark", 0, 0, null, { file }));
}

function invalidPolicy(rule: PerformanceRule) {
  return { scenarios: [], findings: [finding({ scenario: "Производительность" }, rule, "remark")] };
}

export async function measurePerformance(request: { readonly policy: ReturnType<typeof readPerformancePolicy>; readonly scope: "card" | "final";
  readonly changed: readonly QualityChangedPath[]; readonly read: Reader; readonly core: Call; readonly signal: AbortSignal;
  readonly started?: number; readonly onStart?: () => void; readonly wait?: (ms: number, signal: AbortSignal) => Promise<void> }) {
  const { policy: parsed, scope, changed, read, core, signal, wait = (ms, signal) => delay(ms, undefined, { signal }) } = request;
  if (parsed.kind === "missing") return undefined;
  if (parsed.kind === "invalid") {
    return invalidPolicy(parsed.reason === "policy_unknown_field" ? "perf_policy_unknown_field" : "perf_policy_invalid");
  }
  if ((scope === "card") !== parsed.value.onEachCard) return undefined;
  const scenarios = parsed.value.scenarios.filter((scenario) => matchesPerformancePaths(scenario, changed));
  if (scenarios.length === 0) return undefined;
  request.onStart?.();
  const deadline = (request.started ?? performance.now()) + parsed.value.budgetMs;
  const results: Measure[] = [];
  for (const scenario of scenarios) {
    signal.throwIfAborted();
    results.push(await measureScenario(read, core, scenario, deadline));
  }
  await repeatUncertain(results, scenarios, read, core, deadline, signal, wait);
  signal.throwIfAborted();
  return { scenarios: results.map(({ summary }) => summary),
    findings: results.flatMap(({ summary, findings }, index) => [...findings, ...scriptChanges(scenarios[index]!, summary, changed)]) };
}
