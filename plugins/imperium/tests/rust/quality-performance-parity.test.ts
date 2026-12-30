// PR-09, ADR14 §3.6 и ADR14b §3
import { afterAll, beforeAll, expect, it } from "vitest";
import { createRustCore, type RustJson } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

const op = "quality_performance";
let core: ReturnType<typeof createRustCore>;
afterAll(() => core.dispose());
let raw: Awaited<ReturnType<typeof loadRawHost>>;
beforeAll(async () => {
  const wasm = buildCoreWasm();
  raw = await loadRawHost(wasm.bytes);
  core = createRustCore({ artifactPath: wasm.path });
  await core.start();
}, 120_000);

const meta = { scenario_id: "s", scenario_version: "TESTMARK", warmup: 3, env_fingerprint: "a".repeat(64), tree_sha256: "b".repeat(64) };
const series = (us: number, total = 20) => ({ ...meta, side: "candidate", samples_us: Array<number>(total).fill(us), errors: 0, total });
const base = { ...series(100000), side: "base" };
const limits = { mode: "strict", required: true };
const request = (payload: RustJson) => JSON.stringify({ abi: 1, schema: 1, op, payload });
function call(bytes: string) {
  const reply = raw.call(new TextEncoder().encode(bytes));
  expect(reply.status).toBe(0);
  const text = new TextDecoder().decode(reply.output);
  expect(text).not.toContain("TESTMARK");
  return JSON.parse(text);
}
function evaluate(candidate: RustJson, overrides = {}) {
  const payload = { base, candidate, limits, ...overrides };
  const result = core.call(op, payload);
  expect(call(request(payload))).toEqual({ abi: 1, schema: 1, ok: true, result });
  return result;
}

it("ADR14b: три серии после округления наносекунд", () => {
  expect(evaluate(series(100000))).toEqual({ perf_rules_version: "2", status: "passed", blocking: false, p95_us: 100000, findings: [] });
  for (const us of [100001, 100001]) {
    expect(evaluate(series(us))).toEqual({ perf_rules_version: "2", status: "red", blocking: true, p95_us: 100001,
      findings: [{ rule: "perf_p95_exceeded", kind: "violation" }] });
  }
});

it.each([
  ["no-regression", true, true], ["no-regression", false, false],
  ["observe", true, false], ["observe", false, false],
  ["strict", true, true], ["strict", false, false],
] as const)("AC-QG-038: режим %s, обязательность %s", (mode, required, blocking) => {
  expect(evaluate(series(90, 19), { limits: { mode, required } })).toMatchObject({
    status: "insufficient", blocking, findings: [{ rule: "perf_insufficient_samples" }],
  });
  const key = { profile: "performance", id: "s" };
  const expected = { base_commit: "b".repeat(40), snapshot_sha256: "5".repeat(64), policy_sha256: "a".repeat(64) };
  expect(core.call("quality_decide", {
    snapshot: { base_commit: expected.base_commit, candidate_commit: "c".repeat(40), snapshot_sha256: expected.snapshot_sha256, changed_paths: [] },
    policy: { revision: "1/0", sha256: expected.policy_sha256, mode, profiles: [{ ...key, required }], exclusions: [], exceptions_now: "0" },
    env_fingerprint: meta.env_fingerprint, budget_sha256: "e".repeat(64), core_version: "1.0.0", rules_version: "2",
    expected, profiles: [{ ...key, state: "not_run", cause: "missing_data", findings: [] }], base_measure: null,
  })).toMatchObject({ blocking });
});
it("AC-QG-037: сводка и нулевая база", () => {
  const candidate = { ...meta, side: "candidate", summary: { total: 999, errors: 0, p95_us: 111000 } };
  expect(evaluate(candidate, { base: { ...base, samples_us: Array<number>(20).fill(0) } })).toMatchObject({
    findings: [{ rule: "perf_p95_exceeded", kind: "violation" }, { rule: "perf_baseline_zero", kind: "info" }],
  });
});
it.each([["NaN","literal"],["Infinity","literal"],["-Infinity","literal"],["+Infinity","number_format"],["1.5","number_format"]])(
  "ADR14b: кодек отвергает %s", (token, code) => {
    const bytes = request({ base, candidate: series(12345), limits }).replace("12345", token);
    expect(call(bytes).error).toMatchObject({ code: "invalid_request", message_key: "core.codec." + code });
  });
it("ADR14b: неверные данные раньше доли ошибок", () => {
  for (const candidate of [series(-1), series(9007199254740991), series(10, 0), series(1, 501),
    { ...series(1), errors: 21 }, { ...series(1), errors: 1 }, { ...series(-1), errors: 10, total: 30 }]) {
    expect(evaluate(candidate)).toMatchObject({ status: "insufficient", findings: [{ rule: "perf_invalid_sample" }] });
  }
});
it("PR-09: закрытые формы и рекурсивный фильтр", () => {
  const candidate = series(10);
  const patches: Record<string, RustJson>[] = [{ unknown: true }, { limits: { min_samples: 0 } }, { limits: { mode: "other" } },
    { limits: { max_error_ppm: 1000001 } }, { limits: { max_noise_cv_permille: 0 } }, { limits: { p95_max_us: 0 } },
    { candidate: base }, { candidate: { ...candidate, samples_us: ["TESTMARK"] } },
    { candidate: { ...candidate, summary: { p95_us: 1, total: 20, errors: 0 } } }];
  for (const patch of patches) {
    expect(call(request({ base, candidate, limits, ...patch })).error.code).toBe("invalid_request");
  }
  expect(call(request({ base, candidate, limits: { x: [{ token: "TESTMARK" }] } })).error.code).toBe("forbidden_key");
});
