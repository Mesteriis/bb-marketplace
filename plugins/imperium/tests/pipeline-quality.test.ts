// К-Q3: решение на поставляемом ядре и отчёт по буквальным фактам замера.
import { afterAll, beforeAll, expect, it } from "vitest";
import { createRustCore, type RustJson } from "../src/adapters/bb/rust-core.ts";
import type { QualityStep } from "../src/core/domain/pipeline-checks.ts";
import type { QualityMeasure } from "../src/core/ports/quality-measure.ts";
import { decidePipelineQuality } from "../src/core/quality/pipeline-quality.ts";
import { qualityFailureText } from "../src/core/orchestration/pipeline/quality-notes.ts";
import { decodedQuality, saveQualityResult } from "../src/core/storage/pipeline-quality.ts";
import type { Tx } from "../src/core/storage/unit-of-work.ts";

const wasm = createRustCore();
const core = { call: (op: "quality_decide", payload: unknown) => wasm.call(op, payload as RustJson) };
beforeAll(() => wasm.start());
afterAll(() => wasm.dispose());

const step: QualityStep = { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } };
const base = "1111111111111111111111111111111111111111";
const head = "2222222222222222222222222222222222222222";
const path = "src/a.ts";
const symbol = (complexity: number, line = 41) => ({ name: "parseRow", line, endLine: line + 19, complexity });
const fixture = (earlier: number | null): QualityMeasure => ({
  base, head, policy: null, changed: [{ path, previous: null, status: earlier === null ? "A" : "M" }], unmeasured: [],
  files: [{ path, language: "typescript", isTest: false, isNew: earlier === null,
    base: earlier === null ? null : { lines: 100, symbols: [symbol(earlier)] },
    head: { lines: 100, symbols: [symbol(14)] } }],
});

it.each([[null, "new", "fail"], [14, "debt", "pass"], [12, "grown", "fail"]] as const)(
  "сложность 14, в базе %s: %s и %s", (prior, kind, outcome) => {
    const result = decidePipelineQuality(core, step, fixture(prior), []);
    expect(result).toMatchObject({ outcome, report: { base, head, findings: [{ path, line: 41, symbol: "parseRow", metric: "complexity", value: 14, limit: 10, base: prior, kind }] } });
  },
);

it("та же находка дважды вернула: на третьем круге пропускается даже при сдвиге строки", () => {
  const first = decidePipelineQuality(core, step, fixture(null), []);
  const second = decidePipelineQuality(core, step, fixture(null), [first.blocked]);
  const changed = fixture(null);
  const third = decidePipelineQuality(core, step, {
    ...changed, files: [{ ...changed.files[0]!, head: { lines: 100, symbols: [symbol(15, 51)] } }],
  }, [first.blocked, second.blocked]);
  expect(third).toMatchObject({ outcome: "pass", report: { findings: [{ line: 51, value: 15, kind: "waived" }] } });
});

it.each([
  [null, 700, false, "fail", [{ kind: "new", metric: "file_lines", value: 700, base: null }]],
  [590, 610, false, "fail", [{ kind: "grown", metric: "file_lines", value: 610, base: 590 }]],
  [2_000, 2_010, false, "pass", [{ kind: "remark", metric: "file_lines", value: 2_010, base: 2_000 }]],
  [null, 900, true, "pass", []],
] as const)("размер базы %s, кандидат %s, тест %s: %s", (prior, lines, isTest, outcome, findings) => {
  const measured = fixture(prior);
  const noSymbols = { ...measured, files: [{
    ...measured.files[0]!, isTest, base: prior === null ? null : { lines: prior, symbols: [] }, head: { lines, symbols: [] },
  }] };
  expect(decidePipelineQuality(core, step, noSymbols, [])).toMatchObject({ outcome, report: { findings } });
});

it("observe пропускает нарушение, а неразобранная база не выдаётся за новый символ", () => {
  expect(decidePipelineQuality(core, { ...step, mode: "observe" }, fixture(null), []))
    .toMatchObject({ outcome: "pass", report: { findings: [{ kind: "remark" }] } });
  const measured = fixture(12);
  const parseError = { ...measured, files: [{ ...measured.files[0]!, base: { lines: 100, symbols: null } }] };
  expect(decidePipelineQuality(core, step, parseError, [])).toMatchObject({ outcome: "unmeasured", report: {
    findings: [], unmeasured: [{ language: "typescript", metric: "complexity", files: 1, reason: "parse_error" },
      { language: "typescript", metric: "function_lines", files: 1, reason: "parse_error" }],
  } });
});

const violations: QualityMeasure = {
  ...fixture(null),
  translations: { files: 1, base: [], head: [{
    id: "translation", path: "ru.json", key: "key", locale: "ru", rule: "i18n_missing_key", kind: "violation",
  }] },
  layers: { files: 1, base: [], head: [{
    id: "layer", path: "src/a.ts", line: 1, target: "node:fs", from: "core", to: "host", typeOnly: false,
  }] },
  performance: { scenarios: [], findings: [{
    detail: { scenario: "замер", rule: "perf_error_rate" }, kind: "new", value: 500_000, limit: 10_000, base: null,
  }] },
};

it.each([
  ["observe", undefined, "observe", []],
  ["no-regression", undefined, "no-regression", ["complexity", "i18n", "layers", "performance"]],
  ["strict", undefined, "strict", ["complexity", "i18n", "layers", "performance"]],
  ["observe", "observe", "observe", []],
  ["no-regression", "observe", "observe", []],
  ["strict", "observe", "observe", []],
  ["observe", "no-regression", "no-regression", ["complexity", "i18n", "layers", "performance"]],
  ["no-regression", "no-regression", "no-regression", ["complexity", "i18n", "layers", "performance"]],
  ["strict", "no-regression", "no-regression", ["complexity", "i18n", "layers", "performance"]],
  ["observe", "strict", "strict", ["complexity", "i18n", "layers", "performance"]],
  ["no-regression", "strict", "strict", ["complexity", "i18n", "layers", "performance"]],
  ["strict", "strict", "strict", ["complexity", "i18n", "layers", "performance"]],
] as const)("режим шага %s и политики %s даёт %s для всех четырёх проверок", (stage, policy, mode, blocked) => {
  const result = decidePipelineQuality(core, { ...step, mode: stage }, { ...violations, policy: policy ? { mode: policy } : null }, []);
  expect(result.report.mode).toBe(mode);
  expect(result.report.findings.filter(({ id }) => result.blocked.includes(id)).map(({ metric }) => metric)).toEqual(blocked);
});

it("измеримый кандидат с ошибкой синтаксиса возвращается с путём файла", () => {
  const measured = fixture(null);
  const candidate = { ...measured, files: [{ ...measured.files[0]!, head: { lines: 2, symbols: null } }],
    unmeasured: [{ path: "src/a.ts", language: "typescript", metric: "complexity", reason: "parse_error" }] } satisfies QualityMeasure;
  expect(decidePipelineQuality(core, step, candidate, [])).toMatchObject({
    outcome: "fail", report: { syntaxErrors: ["src/a.ts"] },
  });
});

it("ревью качества: в режиме наблюдения синтаксис кандидата остаётся замечанием без перепроверки", () => {
  const measured = fixture(null);
  const candidate = { ...measured, policy: { mode: "observe" }, files: [{ ...measured.files[0]!, head: { lines: 2, symbols: null } }],
    unmeasured: [{ path: "src/a.ts", language: "typescript", metric: "complexity", reason: "parse_error" }] } satisfies QualityMeasure;
  expect(decidePipelineQuality(core, step, candidate, [])).toMatchObject({
    outcome: "unmeasured", retry: false, blocked: [], report: { mode: "observe", syntaxErrors: ["src/a.ts"] },
  });
});

it("две неизмеренные метрики Rust дают один файл и исход «не измерено»", () => {
  const rust = { ...fixture(null), changed: [{ path: "src/a.rs", previous: null, status: "A" }], files: [],
    unmeasured: [
      { path: "src/a.rs", language: "rust", metric: "complexity", reason: "unsupported_language" },
      { path: "src/a.rs", language: "rust", metric: "function_lines", reason: "unsupported_language" },
    ] } satisfies QualityMeasure;
  expect(decidePipelineQuality(core, step, rust, [])).toMatchObject({
    outcome: "unmeasured", report: { unmeasuredFiles: 1, unmeasured: [
      { language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 },
      { language: "rust", metric: "function_lines", reason: "unsupported_language", files: 1 },
    ] },
  });
});

it("политика меняет только объявленные пределы; собственная правка файла политики идёт замечанием", () => {
  const measured = fixture(14);
  const go = { ...measured, files: [{ ...measured.files[0]!, path: "src/a.go", language: "go" as const }] };
  expect(decidePipelineQuality(core, step, { ...go, policy: { mode: "strict" } }, []))
    .toMatchObject({ outcome: "pass", report: { mode: "strict", policy: "repository", findings: [] } });
  expect(decidePipelineQuality(core, step, { ...go, policy: { mode: "strict", maxComplexity: 10 } }, []))
    .toMatchObject({ outcome: "fail", report: { mode: "strict", findings: [{ metric: "complexity", limit: 10, value: 14, base: 14, kind: "debt" }] } });
  expect(decidePipelineQuality(core, step, { ...go, policy: { required: false, maxComplexity: 10 } }, []))
    .toMatchObject({ outcome: "pass", report: { mode: "no-regression", findings: [{ metric: "complexity", limit: 10, kind: "remark" }] } });
  const changed = { ...measured, files: [], changed: [{ path: ".bb/quality-guard.json", previous: null, status: "M" as const }], policy: { mode: "strict" as const } };
  expect(decidePipelineQuality(core, step, changed, [])).toMatchObject({ outcome: "pass", report: {
    findings: [{ path: ".bb/quality-guard.json", metric: "policy_changed", kind: "remark" }],
  } });
});

it("Go: неотформатированная база остаётся долгом, находка vet на изменённой строке держит", () => {
  const go = { ...fixture(14), changed: [{ path: "src/a.go", previous: null, status: "M" as const }], files: [{
    path: "src/a.go", language: "go" as const, isTest: false, isNew: false,
    base: { lines: 20, symbols: [], gofmt: false }, head: { lines: 20, symbols: [], gofmt: false },
  }] };
  const vet = [{ path: "src/a.go", line: 7, message: "неверный глагол формата" }];
  expect(decidePipelineQuality(core, step, { ...go, govet: [] }, [])).toMatchObject({ outcome: "pass", report: {
    findings: [{ metric: "gofmt", kind: "debt", value: 1, limit: 0, base: 1 }],
  } });
  expect(decidePipelineQuality(core, step, { ...go, govet: vet }, [])).toMatchObject({ outcome: "fail", report: {
    findings: [{ metric: "gofmt", kind: "debt" }, { metric: "govet", kind: "grown", line: 7, value: 1, limit: 0, base: 0 }],
  } });
  expect(decidePipelineQuality(core, step, { ...go, unmeasured: [{ path: "src/a.go", language: "go", metric: "govet", reason: "no_copy" }] }, []))
    .toMatchObject({ outcome: "unmeasured", report: { unmeasured: [{ language: "go", metric: "govet", reason: "no_copy", files: 1 }] } });
});

it("ревью: сдвиг строки одноимённых init сохраняет старую сложность 16", () => {
  const snapshot = fixture(1);
  const a = { name: "init", line: 4, endLine: 10, complexity: 16 };
  const b = { name: "init", line: 20, endLine: 21, complexity: 1 };
  const result = decidePipelineQuality(core, step, { ...snapshot, files: [{
    ...snapshot.files[0]!, path: "src/a.go", language: "go",
    base: { lines: 30, symbols: [a, b] },
    head: { lines: 31, symbols: [{ ...a, line: 5, endLine: 11 }, { ...b, line: 21, endLine: 22 }] },
  }] }, []);
  expect(result.outcome).toBe("pass");
  expect(result.report.findings).toEqual([
    { id: "9b93d9300f7777bd92557f7614de33ae", path: "src/a.go", symbol: "init", line: 5, metric: "complexity", value: 16, limit: 15, base: 16, kind: "debt" },
  ]);
});

it("ревью: значения TS 2 и 17 сопоставляются с 14 и 17 по отдельности", () => {
  const snapshot = fixture(2);
  const file = { ...snapshot.files[0]!,
    base: { lines: 100, symbols: [symbol(2, 4), symbol(17, 25)] },
    head: { lines: 100, symbols: [symbol(14, 8), symbol(17, 29), symbol(12, 57)] },
  };
  const result = decidePipelineQuality(core, step, { ...snapshot, files: [file] }, []);
  expect(result.outcome).toBe("fail");
  expect(result.blocked).toEqual(expect.arrayContaining(["75b6c05117c66453326af8dfb609ddc2", "3ae5227e21cd8c07d2b0101b93e11dde"]));
  expect(result.report.findings).toEqual([
    { id: "f2d7abdc38d19990d5809c070177749a", path, line: 29, symbol: "parseRow", metric: "complexity", value: 17, limit: 10, base: 17, kind: "debt" },
    { id: "75b6c05117c66453326af8dfb609ddc2", path, line: 8, symbol: "parseRow", metric: "complexity", value: 14, limit: 10, base: 2, kind: "grown" },
    { id: "3ae5227e21cd8c07d2b0101b93e11dde", path, line: 57, symbol: "parseRow", metric: "complexity", value: 12, limit: 10, base: null, kind: "new" },
  ]);
});

it("ревью: неизменные 14 и 2 остаются долгом, сортировка длины независима от сложности", () => {
  const snapshot = fixture(1);
  const file = {
    ...snapshot.files[0]!,
    base: { lines: 130, symbols: [{ ...symbol(14, 1), endLine: 87 }, symbol(2, 90)] },
    head: { lines: 130, symbols: [symbol(14, 1), { ...symbol(2, 25), endLine: 111 }] },
  };
  const result = decidePipelineQuality(core, step, { ...snapshot, files: [file] }, []);
  expect(result.outcome).toBe("pass");
  expect(result.report.findings.map(({ metric, kind, value, base, line }) => ({ metric, kind, value, base, line }))).toEqual([
    { metric: "complexity", kind: "debt", value: 14, base: 14, line: 1 },
    { metric: "function_lines", kind: "debt", value: 87, base: 87, line: 25 },
  ]);
});

it.each([
  { was: [20], now: [21, 20], found: [[21, null, "new"], [20, 20, "debt"]] },
  { was: [16, 1], now: [16, 20], found: [[20, 1, "grown"], [16, 16, "debt"]] },
  { was: [12, 12], now: [12, 12, 12], found: [[12, 12, "debt"], [12, 12, "debt"], [12, null, "new"]] },
])("неизменная одноимённая функция остаётся долгом: было $was, стало $now", ({ was, now, found }) => {
  const snapshot = fixture(1);
  const rows = (values: number[]) => values.map((value, index) => symbol(value, 1 + index * 10));
  const file = { ...snapshot.files[0]!, base: { lines: 100, symbols: rows(was) }, head: { lines: 100, symbols: rows(now) } };
  const { report } = decidePipelineQuality(core, step, { ...snapshot, files: [file] }, []);
  expect(report.findings.map(({ value, base, kind }) => [value, base, kind])).toEqual(found);
  expect(new Set(report.findings.map(({ id }) => id)).size).toBe(found.length);
});

it("тысячи пропусков слоя сворачиваются по причине и оставляют пять путей", () => {
  const measured = fixture(null);
  const result = decidePipelineQuality(core, step, {
    ...measured, files: [],
    unmeasured: Array.from({ length: 1_800 }, (_, i) => ({
      path: `src/core/${String(i).padStart(4, "0")}.ts`, language: "other" as const, metric: "layers" as const, reason: "too_many" as const,
    })),
  }, []);
  expect(result.report).toMatchObject({
    unmeasuredFiles: 1_800,
    unmeasuredExamples: ["src/core/0000.ts", "src/core/0001.ts", "src/core/0002.ts", "src/core/0003.ts", "src/core/0004.ts"],
    unmeasured: [{ language: "other", metric: "layers", reason: "too_many", files: 1_800 }],
  });
});

it("общие ограничения проверки слоёв не засчитываются в пропущенные файлы", () => {
  const measured = fixture(null);
  const result = decidePipelineQuality(core, step, {
    ...measured, files: [],
    unmeasured: [{
      path: ".bb/imperium-quality.json", language: "other", metric: "layers", reason: "architecture_require_binding_not_checked",
    }],
  }, []);
  expect(result).toMatchObject({ outcome: "pass", report: { unmeasuredFiles: 0 } });
  expect(result.report.unmeasuredExamples).toBeUndefined();
});

it("предел 500 общий для находок, синтаксиса и строк измерения", () => {
  const decision = decidePipelineQuality(core, step, fixture(null), []);
  const finding = decision.report.findings[0]!;
  let saved: ReturnType<typeof decodedQuality>;
  const tx: Tx = {
    get: () => undefined, all: () => [], updateByRev: () => {},
    run: (_sql, params) => {
      saved = decodedQuality(String(params?.[1]));
      return { changes: 1, lastInsertRowid: 0 };
    },
  };
  const report = {
    ...decision.report,
    findings: [
      ...Array.from({ length: 500 }, (_, i) => ({ ...finding, id: String(i) })),
      { ...finding, id: "переводы", metric: "i18n" as const },
      { ...finding, id: "слои", metric: "layers" as const },
      { ...finding, id: "замер", metric: "performance" as const, kind: "remark" as const },
    ],
    measured: [{ language: "typescript" as const, metric: "file_lines" as const, tool: "git", files: 1 }],
    syntaxErrors: ["a.ts", "b.ts"],
    unmeasured: [{ language: "other" as const, metric: "layers" as const, reason: "too_many" as const, files: 1800 }],
  };
  expect(saveQualityResult(tx, { task_id: "task", step: 0, round: 1 }, 1, { ...decision, report }, 2)).toBe(true);
  expect(saved?.findings).toHaveLength(496);
  expect(saved?.findingsTotal).toBe(505);
  expect(saved?.findings.filter(({ metric }) => metric !== finding.metric).map(({ id }) => id)).toEqual(["переводы", "слои", "замер"]);
  expect(saved?.syntaxErrors).toEqual(["a.ts", "b.ts"]);
  expect(saved?.unmeasured).toEqual([{ language: "other", metric: "layers", reason: "too_many", files: 1800 }]);
});

it("двадцать строк автору сохраняют разные профили, даже если статика занимает весь список", () => {
  const decision = decidePipelineQuality(core, step, fixture(null), []);
  const example = decision.report.findings[0]!;
  const staticFindings = Array.from({ length: 25 }, (_, i) => ({ ...example, id: "static" + i }));
  const findings = [...staticFindings,
    { ...example, id: "locale", metric: "i18n", path: "ru.json", symbol: "hello",
      translation: { locale: "ru", rule: "i18n_missing_key" } },
    { ...example, id: "layer", metric: "layers", path: "src/layer.ts", line: 8,
      layer: { from: "core", to: "host", target: "node:fs", typeOnly: false } },
    { ...example, id: "perf", metric: "performance", kind: "remark",
      performance: { scenario: "замер", rule: "perf_noisy" } },
  ];
  const report_json = JSON.stringify({ ...decision.report, findings, blocked: [...staticFindings.map(({ id }) => id), "locale", "layer"] });
  const reader = { all: <T>() => [{ report_json }] as T[], get: () => undefined };
  const rows = qualityFailureText(reader, { task_id: "task", round: 1, step: 0 }).split("\n");
  expect(rows).toHaveLength(20);
  expect(rows.join("\n")).toContain("ru.json — hello (ru): нет перевода");
  expect(rows.join("\n")).toContain("src/layer.ts:8 — core → host: node:fs");
  expect(rows.join("\n")).toContain("замер — Недостоверно: слишком большой разброс");
  expect(rows.at(-1)).toBe("Ещё замечаний: 9");
});

it.each([
  ["web/src/live.test.tsx", true, "<anon@29:21>", "pass"], ["web/src/live.tsx", false, "<anon@29:21>", "fail"],
  ["web/src/live.test.tsx", true, "<anon@29:21>.helper", "fail"],
] as const)("выросшая функция в %s: тест (%s), %s → %s", (file, isTest, name, outcome) => {
  const block = (lines: number) => ({ name, line: 29, endLine: 28 + lines, complexity: 1 });
  const snapshot = fixture(1);
  const result = decidePipelineQuality(core, step, { ...snapshot, changed: [{ path: file, previous: null, status: "M" }],
    files: [{ ...snapshot.files[0]!, path: file, isTest, base: { lines: 200, symbols: [block(166)] }, head: { lines: 201, symbols: [block(167)] } }] }, []);
  expect(result.outcome).toBe(outcome);
});
