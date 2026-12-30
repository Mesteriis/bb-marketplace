// PR-12, R30-23, ADR-0014 §11.22
import { beforeAll, expect, it } from "vitest";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

let raw: Awaited<ReturnType<typeof loadRawHost>>;
beforeAll(async () => {
  raw = await loadRawHost(buildCoreWasm().bytes);
}, 120_000);

const policy_fragment = { profiles: { static: { maxComplexity: 10 }, performance: { p95MaxMs: 100, p95_max_us: 100000 } } };
const payload = { remark_text: "сложность до 12", policy_fragment, last_findings: [] };

function call(input: unknown) {
  const request = JSON.stringify({ abi: 1, schema: 1, op: "quality_propose_rule", payload: input });
  const reply = raw.call(new TextEncoder().encode(request));
  expect(reply.status).toBe(0);
  const bytes = new TextDecoder().decode(reply.output);
  expect(bytes).not.toContain("TESTMARK");
  return bytes;
}

it("ADR14:AC-QG-230 выдаёт правку фрагмента побайтно одинаково", () => {
  const bytes = call(payload);
  expect(call(payload)).toBe(bytes);
  expect(JSON.parse(bytes)).toEqual({ abi: 1, schema: 1, ok: true, result: {
    kind: "policy", field: "profiles.static.maxComplexity", old: 10, new: 12, examples: [],
    diff: '@@ -1 +1 @@\n-"maxComplexity": 10\n+"maxComplexity": 12\n',
  } });
});

it("не отражает текст замечания и не предлагает неясный порог", () => {
  expect(JSON.parse(call({ ...payload, remark_text: "TESTMARK" })).result)
    .toEqual({ kind: "manual_review", examples: [] });
});

it("отклоняет посторонние поля, неизвестные правила и вложенные запрещённые ключи", () => {
  for (const bad of [{ extra: true }, { policy_fragment: {} }, { remark_text: 1 },
    { last_findings: [{ rule: "TESTMARK", observed: 14, symbol: "f" }] },
    { policy_fragment: { profiles: { ...policy_fragment.profiles, extra: true } } }]) {
    expect(JSON.parse(call({ ...payload, ...bad })).error.code).toBe("invalid_request");
  }
  expect(JSON.parse(call({ ...payload, last_findings: [{ "API-Key": "TESTMARK" }] })).error.code).toBe("forbidden_key");
});

it("выбирает только сценарий превышения p95 при другом пороге базы", () => {
  const request = {
    remark_text: "p95 должен быть не больше 80 мс",
    policy_fragment: { profiles: { static: { maxComplexity: 10 }, performance: { p95MaxMs: 120, p95_max_us: 120000 } } },
    last_findings: [
      { rule: "max-complexity", symbol: "f", observed: 90 },
      { rule: "perf_p95_exceeded", symbol: "search", observed: 80001 },
      { rule: "perf_p95_exceeded", symbol: "open", observed: 80000 },
    ],
  };
  expect(JSON.parse(call(request)).result).toEqual({
    kind: "policy", field: "profiles.performance.p95MaxMs", old: 120, new: 80, old_us: 120000, new_us: 80000, examples: ["search"],
    diff: '@@ -1 +1 @@\n-"p95MaxMs": 120\n+"p95MaxMs": 80\n',
  });
});

function withLimit(performance: unknown, remark_text = "p95 не больше 80 мс") {
  return JSON.parse(call({ remark_text, policy_fragment: {
    profiles: { static: { maxComplexity: 10 }, performance },
  }, last_findings: [
    { rule: "perf_p95_exceeded", symbol: "s79999", observed: 79999 },
    { rule: "perf_p95_exceeded", symbol: "s80000", observed: 80000 },
    { rule: "perf_p95_exceeded", symbol: "s80001", observed: 80001 },
  ] }));
}

it.each([
  [100, 100000, '"p95MaxMs": 100'],
  ["100.5", 100500, '"p95MaxMs": 100.5'],
  ["100.500499", 100500, '"p95MaxMs": 100.500499'],
  ["100.500500", 100501, '"p95MaxMs": 100.500500'],
  ["0.0005", 1, '"p95MaxMs": 0.0005'],
  ["9007199254740.991499", 9007199254740991, '"p95MaxMs": 9007199254740.991499'],
  ["100.000000", 100000, '"p95MaxMs": 100.000000'],
  [70, 70000, '"p95MaxMs": 70'],
  [9007199254740, 9007199254740000, '"p95MaxMs": 9007199254740'],
] as const)("T975 сохраняет исходный порог %s и точные мкс", (p95MaxMs, p95_max_us, removed) => {
  expect(withLimit({ p95MaxMs, p95_max_us }).result).toEqual({
    kind: "policy", field: "profiles.performance.p95MaxMs", old: p95MaxMs, new: 80,
    old_us: p95_max_us, new_us: 80000, examples: ["s80001"],
    diff: '@@ -1 +1 @@\n-' + removed + '\n+"p95MaxMs": 80\n',
  });
});

it("выдаёт мкс только для предложенного p95", () => {
  const pair = { p95MaxMs: "100.5", p95_max_us: 100500 };
  expect(withLimit(pair, "p95 max 120000 ms").result).toMatchObject({ new: 120000, new_us: 120000000 });
  expect(withLimit(pair, "сложность до 8").result).toEqual({
    kind: "policy", field: "profiles.static.maxComplexity", old: 10, new: 8, examples: [],
    diff: '@@ -1 +1 @@\n-"maxComplexity": 10\n+"maxComplexity": 8\n',
  });
  for (const text of ["функция f слишком сложная, p95 80 мс", "p95 12.5 ms", "p95 9007199254741 ms"]) {
    expect(withLimit(pair, text).result).toEqual({ kind: "manual_review", examples: [] });
  }
});

function rejected(performance: unknown, code: string, key = "core.error." + code) {
  const reply = withLimit(performance, "сложность до 8");
  expect(reply).toMatchObject({ ok: false, error: { code, message_key: key } });
  expect(reply).not.toHaveProperty("result");
}

it("отклоняет отсутствие полей, лишние ключи и неверные типы до разбора замечания", () => {
  for (const bad of [{ p95MaxMs: 100 }, { p95_max_us: 100000 }, { p95MaxMs: 100, p95_max_us: 100000, extra: 1 },
    { p95MaxMs: 100, p95_max_us: "100000" }, { p95MaxMs: false, p95_max_us: 100000 }, null]) {
    rejected(bad, "invalid_request");
  }
  rejected({ p95MaxMs: 100.5, p95_max_us: 100500 }, "invalid_request", "core.codec.number_format");
  rejected({ p95MaxMs: 100, p95_max_us: 9007199254740992 }, "invalid_request", "core.codec.number_range");
});

it("проверяет согласованность пары, диапазон и формат Н6 даже для сложности", () => {
  for (const p95MaxMs of [9007199254741, "9007199254740.991500", "0.0004", "1.0000001", "1e-3", "01.2",
    ".1", "1.", "+1.2", "18446744073709551616.0", "100", "1e2", "100.0\n", 0, -1]) {
    rejected({ p95MaxMs, p95_max_us: 100000 }, "policy_invalid_field");
  }
  for (const p95_max_us of [100501, 0, -1]) {
    rejected({ p95MaxMs: "100.5", p95_max_us }, "policy_invalid_field");
  }
  rejected({ p95MaxMs: 100, p95_max_us: 100001 }, "policy_invalid_field");
  rejected({ p95MaxMs: "0.0004", p95_max_us: 0 }, "policy_invalid_field");
  rejected({ p95MaxMs: "9007199254740.991500", p95_max_us: 9007199254740991 }, "policy_invalid_field");
  rejected({ p95MaxMs: "1.0000001", p95_max_us: 1000 }, "policy_invalid_field");
  rejected({ p95MaxMs: "01.2", p95_max_us: 1200 }, "policy_invalid_field");
});
