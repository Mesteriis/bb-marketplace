import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import entry from "../host.ts";
import { createGitLaunch } from "../src/adapters/bb/projects-repo-facts-host.ts";
import { createQualityHostHandlers } from "../src/adapters/bb/quality-host.ts";
import { createRustCore, type RustJson } from "../src/adapters/bb/rust-core.ts";
import type { QualityStep } from "../src/core/domain/pipeline-checks.ts";
import { codeLanguage, codeLines, codeTest, hasGeneratedMarker, pathSkip } from "../src/core/quality/code-files.ts";
import { createQualityMeasure, type QualityMeasureBb } from "../src/adapters/bb/quality-measure.ts";
import { qualityFailureText } from "../src/core/orchestration/pipeline/quality-notes.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import { decidePipelineQuality } from "../src/core/quality/pipeline-quality.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { qualityRepository } from "./support/quality-measure-fixture.ts";

let sandbox: Sandbox;
let host: ReturnType<typeof experimental_createHostEntryHarness>;

beforeEach(() => {
  sandbox = createSandbox();
  host = experimental_createHostEntryHarness(entry);
});
afterEach(async () => {
  await host.experimental_dispose();
  sandbox.close();
});

const call = (method: string, input: unknown): Promise<unknown> =>
  (host.experimental_call as unknown as (name: string, body: unknown) => Promise<unknown>)(method, input);

it("частичная политика передаёт только объявленные пределы", async () => {
  const base = "1111111111111111111111111111111111111111";
  const head = "2222222222222222222222222222222222222222";
  const mockHost = { hosts: { experimental_client: () => ({ call: async () => ({
    ok: true, base, changed: [], policy: { kind: "text", text: '{ "revision": 1, "profiles": { "static": { "required": false } } }' },
  }) }) } } as unknown as QualityMeasureBb;
  const measured = await createQualityMeasure(mockHost, { call: () => { throw new Error("нет файлов для замера"); } }).measure({
    hostId: "test", repository: "/проект", branch: "imperium/run", defaultBranch: "main", head, copy: null, today: "2026-12-27",
  });
  expect(measured).toEqual({ ok: true, value: { base, head, policy: { required: false }, files: [], changed: [], unmeasured: [] } });
});

it("читает два merge-base, переименование с LF и политику из доверенного коммита", async () => {
  const { repository, base, head, branch, defaultBranch, policy } = await qualityRepository(sandbox);
  const actual = await call("qualitySnapshot", { repository, branch, defaultBranch, head });
  expect(actual).toMatchObject({
    ok: true, base,
    policy: { kind: "text", text: policy },
    changed: expect.arrayContaining([
      { path: ".bb/quality-guard.json", previous: null, status: "M" },
      { path: "renamed\n.ts", previous: "to-rename.ts", status: "R" },
      { path: "to-delete.ts", previous: null, status: "D" },
    ]),
  });
  expect(await call("qualityRead", { repository, commit: head, path: "added.test.ts" })).toEqual({
    ok: true, blob: { kind: "text", text: "function added() {\r\n  if (true) {}\r\n}\r\n" },
  });
});

it("отказывает пути вне git-дерева и отличает размер и двоичные байты", async () => {
  const { repository, head } = await qualityRepository(sandbox);
  for (const path of ["../out.ts", "/out.ts", "./out.ts", "dir//out.ts", "dir/../out.ts"]) {
    await expect(call("qualityRead", { repository, commit: head, path })).rejects.toThrow();
  }
  for (const path of ["binary.ts", "almost-text.ts"]) {
    expect(await call("qualityRead", { repository, commit: head, path })).toEqual({ ok: true, blob: { kind: "binary" } });
  }
  expect(await call("qualityRead", { repository, commit: head, path: "large.ts" })).toEqual({ ok: true, blob: { kind: "too_large" } });
  expect(await call("qualityReadBatch", { repository, commit: head, paths: ["binary.ts", "large.ts", "absent.ts", "added.test.ts"] })).toEqual({
    ok: true, blobs: [
      { kind: "binary" }, { kind: "too_large" }, { kind: "missing" },
      { kind: "text", text: "function added() {\r\n  if (true) {}\r\n}\r\n" },
    ],
  });
});

it("предъявленный итог можно сверить, даже если его UTF-8 длиннее лимита замера", async () => {
  const { repository } = await qualityRepository(sandbox);
  sandbox.write(join(repository, "RESULT.md"), "я".repeat(600_000));
  const head = await sandbox.commit(repository, "Итог из 600000 знаков");
  expect(await call("qualityRead", { repository, commit: head, path: "RESULT.md" }))
    .toEqual({ ok: true, blob: { kind: "too_large" } });
  const result = await call("qualityRead", { repository, commit: head, path: "RESULT.md", resultFile: true }) as
    { ok: true; blob: { kind: string; text?: string } };
  expect({ kind: result.blob.kind, length: result.blob.text?.length }).toEqual({ kind: "text", length: 600_000 });
});

function port() {
  const mockHost = { hosts: { experimental_client: () => ({ call }) } } as unknown as QualityMeasureBb;
  const core = {
    call(_op: string, payload: unknown) {
      const { path } = payload as { path: string };
      if (path === "invalid.ts") return { status: "failed", reason: "parse_error", symbols: [], gaps: [path] } as const;
      const symbol = {
        "added.test.ts": { name: "added", line: 1, end_line: 3, complexity: 2 },
        "expired.ts": { name: "expired", line: 1, end_line: 1, complexity: 1 },
        "renamed\n.ts": { name: "keep", line: 1, end_line: 3, complexity: 1 },
        "to-rename.ts": { name: "keep", line: 1, end_line: 3, complexity: 1 },
      }[path];
      if (symbol === undefined) throw new Error("неожиданный вызов измерителя");
      return { status: "measured", gaps: [], symbols: [{ ...symbol, id: "fixture" }] } as const;
    },
  };
  return createQualityMeasure(mockHost, core);
}

it("порт сводит стороны, сохраняет строки при parse_error и применяет только действующие исключения", async () => {
  const { repository, base, head, branch, defaultBranch } = await qualityRepository(sandbox);
  const result = await port().measure({
    hostId: "test", repository, branch, defaultBranch, head, copy: "/не используется", today: "2026-12-27",
  });
  expect(result).toMatchObject({
    ok: true, value: {
      base, head, policy: { mode: "observe", maxComplexity: 11, required: false },
      files: [
        { path: "added.test.ts", language: "typescript", isNew: true, isTest: true, base: null,
          head: { lines: 3, symbols: [{ name: "added", line: 1, endLine: 3, complexity: 2 }] } },
        { path: "altered.rs", language: "rust", isNew: false, isTest: false,
          base: { lines: 1, symbols: null }, head: { lines: 2, symbols: null } },
        { path: "expired.ts", language: "typescript", isNew: true, isTest: false,
          base: null, head: { lines: 1, symbols: [{ name: "expired", line: 1, endLine: 1, complexity: 1 }] } },
        { path: "invalid.ts", language: "typescript", isNew: true, isTest: false,
          base: null, head: { lines: 1, symbols: null } },
        { path: "renamed\n.ts", language: "typescript", isNew: false, isTest: false,
          base: { lines: 3, symbols: [{ name: "keep", line: 1, endLine: 3, complexity: 1 }] },
          head: { lines: 3, symbols: [{ name: "keep", line: 1, endLine: 3, complexity: 1 }] } },
      ],
      unmeasured: expect.arrayContaining([
        { path: "binary.ts", language: "typescript", metric: "file_lines", reason: "binary" },
        { path: "large.ts", language: "typescript", metric: "function_lines", reason: "too_large" },
        { path: "generated.ts", language: "typescript", metric: "complexity", reason: "generated" },
        { path: "excluded.ts", language: "typescript", metric: "complexity", reason: "excluded" },
        { path: "invalid.ts", language: "typescript", metric: "complexity", reason: "parse_error" },
        { path: "invalid.ts", language: "typescript", metric: "function_lines", reason: "parse_error" },
        { path: "altered.rs", language: "rust", metric: "function_lines", reason: "unsupported_language" },
      ]),
    },
  });
  expect(sandbox.read(join(repository, "added.test.ts"))).toBe("копия расходится с вершиной");
});

it("при повреждённой доверенной политике исходники не уходят в измеритель", async () => {
  const repository = await sandbox.repo("bad-policy");
  mkdirSync(join(repository, ".bb"));
  writeFileSync(join(repository, ".bb", "quality-guard.json"), "{}");
  await sandbox.commit(repository, "некорректная политика");
  await sandbox.git(repository, "branch", "imperium/request");
  await sandbox.git(repository, "switch", "-c", "candidate");
  writeFileSync(join(repository, "new.ts"), "function neverCalled() {}");
  const head = await sandbox.commit(repository, "исходник");
  const result = await port().measure({
    hostId: "test", repository, branch: "imperium/request", defaultBranch: "main", head, copy: null, today: "2026-12-27",
  });
  expect(result).toMatchObject({ ok: true, value: { policy: "invalid", files: [], unmeasured: [
    { path: "new.ts", language: "typescript", metric: "complexity", reason: "policy_invalid" },
    { path: "new.ts", language: "typescript", metric: "function_lines", reason: "policy_invalid" },
    { path: "new.ts", language: "typescript", metric: "file_lines", reason: "policy_invalid" },
  ] } });
});

it("ревью качества: Vue и Lua видны рядом с измеренным TS, служебные форматы исключены", async () => {
  const repository = await sandbox.repo("mixed-languages");
  await sandbox.commit(repository, "Начало");
  await sandbox.git(repository, "branch", "imperium/request");
  await sandbox.git(repository, "switch", "-c", "candidate");
  for (const [path, text] of [
    ["added.test.ts", "function added() {}\n"], ["Panel.VUE", "<template><div/></template>\n"],
    ["worker.lua", "return 1\n"], ["picture.svg", "<svg/>\n"], ["readme.md", "# Документ\n"],
    ["data.csv", "key,value\n"], ["settings.json", "{}\n"], ["settings.yaml", "key: value\n"],
  ] as const) writeFileSync(join(repository, path), text);
  const head = await sandbox.commit(repository, "Код и служебные файлы");
  const measured = await port().measure({
    hostId: "test", repository, branch: "imperium/request", defaultBranch: "main", head, copy: null, today: "2026-12-27",
  });
  if (!measured.ok) throw new Error("Не получен замер");
  expect(measured.value.files.map(({ path }) => path)).toEqual(["Panel.VUE", "added.test.ts", "worker.lua"]);
  const decision = decidePipelineQuality({ call: () => ({ status: "passed", blocking: false, finding_ids: [] }) },
    { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: {} }, measured.value, []);
  expect(decision).toMatchObject({ outcome: "unmeasured", report: { unmeasuredFiles: 2, unmeasured: [
    { language: "other", metric: "complexity", reason: "unsupported_language", files: 2 },
    { language: "other", metric: "function_lines", reason: "unsupported_language", files: 2 },
  ] } });
});

it("отмечает первые 200 путей кода по порядку, остальные идут в too_many", async () => {
  const base = "3a3168b88725f6fe657f34b70971f739098e3976";
  const head = "62805f76aa9d34fb4d18c6219351767f7a395708";
  const changed = [
    { path: "z.ts", previous: null, status: "A" },
    ...Array.from({ length: 200 }, (_, index) => ({ path: `${index.toString().padStart(3, "0")}.gen.ts`, previous: null, status: "M" })),
  ];
  const bb = { hosts: { experimental_client: () => ({ async call(method: string) {
    if (method !== "qualitySnapshot") throw new Error("пропущенный файл прочитан");
    return { ok: true, base, changed, policy: { kind: "missing" } };
  } }) } } as unknown as QualityMeasureBb;
  const result = await createQualityMeasure(bb, { call: () => { throw new Error("пропущенный файл разобран"); } }).measure({
    hostId: "test", repository: "/проект", branch: "imperium/request", defaultBranch: "main", head, copy: null, today: "2026-12-27",
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error("замер отклонён");
  expect(result.value.policy).toBeNull();
  expect(result.value.unmeasured).toHaveLength(603);
  expect(result.value.unmeasured.slice(-3)).toEqual([
    { path: "z.ts", language: "typescript", metric: "complexity", reason: "too_many" },
    { path: "z.ts", language: "typescript", metric: "function_lines", reason: "too_many" },
    { path: "z.ts", language: "typescript", metric: "file_lines", reason: "too_many" },
  ]);
});

it("помечает тестовые и порождённые пути и считает физические строки", () => {
  expect(codeLanguage("src/main.rs")).toBe("rust");
  expect(codeLanguage("src/ts/README")).toBeUndefined();
  expect(codeTest("src/x.test.d.ts")).toBe(true);
  expect(codeTest("test_foo.py")).toBe(true);
  expect(codeTest("foo_test.py")).toBe(true);
  expect(codeTest("lib/__tests__/endpoint.go")).toBe(true);
  expect(codeTest("lib/contest/endpoint.go")).toBe(false);
  expect(pathSkip("vendor/x.ts")).toBe("vendored");
  expect(pathSkip("src/dist/x.ts")).toBe("generated");
  expect(pathSkip("src/x.gen.d.ts")).toBe("generated");
  expect(hasGeneratedMarker("1\n2\n3\n4\r// Code generated\n")).toBe(true);
  expect(hasGeneratedMarker("1\n2\n3\n4\n5\n// @generated\n")).toBe(false);
  expect(codeLines("")).toBe(0);
  expect(codeLines("\n")).toBe(1);
  expect(codeLines("a\rb\r\nc\nd\u2028e\u2029f")).toBe(6);
});

it("ссылка из коммита не измеряется как текст исходника", async () => {
  const repository = await sandbox.repo("symlink");
  sandbox.link("target.ts", join(repository, "alias.ts"));
  const head = await sandbox.commit(repository, "кандидат");
  expect(await call("qualityRead", { repository, commit: head, path: "alias.ts" })).toEqual({
    ok: true, blob: { kind: "symlink" },
  });
  expect(await call("qualityReadBatch", { repository, commit: head, paths: ["alias.ts"] })).toEqual({
    ok: true, blobs: [{ kind: "symlink" }],
  });
});

it("решает порождённость по кандидату и прежней пометке, а предел выхода изолирует по файлу", async () => {
  const repository = await sandbox.repo("markers");
  writeFileSync(join(repository, "manual.ts"), "function a() {}");
  writeFileSync(join(repository, "rewritten.ts"), "// @generated\nfunction a() {}");
  await sandbox.commit(repository, "база");
  await sandbox.git(repository, "branch", "request");
  writeFileSync(join(repository, "manual.ts"), "// @generated\nfunction a() { if (x) {} }");
  writeFileSync(join(repository, "rewritten.ts"), "function a() {}");
  writeFileSync(join(repository, "large-response.ts"), "function a() { if (x) {} }");
  const head = await sandbox.commit(repository, "кандидат");
  const bb = { hosts: { experimental_client: () => ({ call }) } } as unknown as QualityMeasureBb;
  const core = { call(_op: string, value: unknown) {
    if ((value as { path: string }).path === "large-response.ts") {
      throw Object.assign(Error("limit_exceeded"), { name: "RustCoreError", code: "limit_exceeded", params: { direction: "output" } });
    }
    return { status: "measured", gaps: [], symbols: [{ id: "fixture", name: "a", line: 1, end_line: 1, complexity: 1 }] };
  } };
  const measure = await createQualityMeasure(bb, core).measure({
    hostId: "test", repository, branch: "request", defaultBranch: "request", head, copy: null, today: "2026-12-27",
  });
  expect(measure).toMatchObject({ ok: true, value: {
    files: [
      { path: "large-response.ts", head: { lines: 1, symbols: null } },
      { path: "manual.ts", head: { lines: 2, symbols: [{ name: "a" }] } },
      { path: "rewritten.ts", head: { lines: 1, symbols: [{ name: "a" }] } },
    ],
    unmeasured: [
      { path: "large-response.ts", language: "typescript", metric: "complexity", reason: "too_large" },
      { path: "large-response.ts", language: "typescript", metric: "function_lines", reason: "too_large" },
    ],
  } });
});

it("несуществующий календарный срок делает политику неверной", async () => {
  const repository = await sandbox.repo("policy-date");
  mkdirSync(join(repository, ".bb"));
  writeFileSync(join(repository, ".bb", "quality-guard.json"), JSON.stringify({
    revision: 1, mode: "observe", profiles: { static: { maxComplexity: 11, required: false } },
    exclusions: [{ profile: "static", path: "new.ts", reviewBy: "2026-02-29" }],
  }));
  await sandbox.commit(repository, "база");
  await sandbox.git(repository, "branch", "request");
  writeFileSync(join(repository, "new.ts"), "function a() {}");
  const head = await sandbox.commit(repository, "кандидат");
  expect(await port().measure({
    hostId: "test", repository, branch: "request", defaultBranch: "request", head, copy: null, today: "2026-12-27",
  })).toMatchObject({ ok: true, value: { policy: "invalid" } });
});

describe("переводы карточки из Git", () => {
  const B = "i18n/{locale}.json";
  const policyFile = ".bb/imperium-quality.json";
  const policy = (path = B, fallbacks?: Record<string, string[]>) => JSON.stringify({
    schema_version: 1, i18n: { catalogs: [path], sourceLocale: "en", requiredLocales: ["ru"], fallbacks },
  });
  const step: QualityStep = { kind: "quality", mode: "no-regression", limits: { complexity: null, functionLines: null, fileLines: null }, byLanguage: {} };
  let wasm: ReturnType<typeof createRustCore>;
  beforeAll(async () => { wasm = createRustCore(); await wasm.start(); });
  afterAll(() => wasm?.dispose());
  const core = { call: (op: string, value: unknown) => wasm.call(op, value as RustJson) };

  async function setup(path = B, accepted = true, fallbacks?: Record<string, string[]>, rawPolicy?: string, baseline?: (write: (path: string, value: string) => void, repo: string) => void) {
    const repository = await sandbox.repo("переводы");
    mkdirSync(join(repository, ".bb"));
    mkdirSync(join(repository, "i18n"));
    const write = (file: string, data: string) => sandbox.write(join(repository, file), data);
    write(".bb/quality-guard.json", '{"revision":1}');
    if (accepted) write(policyFile, rawPolicy ?? policy(path, fallbacks));
    write("i18n/en.json", '{"message":{"old":"old","gone":"gone","hello":"Hi {name}"}}');
    write("i18n/ru.json", '{"message.gone":"Ушло","message.hello":"Привет {name}"}');
    baseline?.(write, repository);
    await sandbox.commit(repository, "принятая политика и каталоги");
    await sandbox.git(repository, "switch", "-c", "imperium/run");
    // Удаление настроек кандидатом или в ветке заявки не отключает проверку.
    if (accepted) sandbox.remove(join(repository, policyFile)); else write(policyFile, policy());
    const base = await sandbox.commit(repository, "ветка заявки");
    await sandbox.git(repository, "switch", "-c", "candidate");
    const calls: string[] = [];
    const refused = new Set<string>();
    const refusedInBase = new Set<string>();
    const bb = { hosts: { experimental_client: () => ({ call(method: string, input: unknown) {
      calls.push(method);
      if (method === "qualityRead") {
        const { path, commit } = input as { path: string; commit: string };
        if (refused.has(path) || (commit === base && refusedInBase.has(path))) return { ok: false, reason: "git_failed" };
      }
      return call(method, input);
    } }) } } as unknown as QualityMeasureBb;
    async function check(mode = step.mode) {
      const head = await sandbox.commit(repository, "снимок карточки");
      // Содержимое открытой копии расходится с вершиной.
      write("i18n/ru.json", '{"message.old":"старый","message.gone":"ушло","message.hello":"Привет {name}"}');
      const result = await createQualityMeasure(bb, core).measure({ hostId: "test", repository, branch: "imperium/run",
        defaultBranch: "main", head, copy: null, today: "2026-12-27" });
      if (!result.ok) throw new Error(result.error.message);
      return decidePipelineQuality(core, { ...step, mode }, result.value, []);
    }
    return { repository, write, calls, check, refused, refusedInBase };
  }

  it("сверяет плоский и вложенный каталоги, указывает файл, ключ и локаль", async () => {
    const { write, check } = await setup();
    write("i18n/ru.json", '{"message":{"gone":"Ушло","hello":"Привет {other}"}}');
    const result = await check();
    expect(result).toMatchObject({ outcome: "fail", report: { findings: [
      { path: "i18n/ru.json", symbol: "message.hello", translation: { locale: "ru", rule: "i18n_placeholder_name" }, kind: "new" },
      { path: "i18n/ru.json", symbol: "message.old", translation: { locale: "ru", rule: "i18n_missing_key" }, kind: "debt" },
    ] } });
    expect(result.blocked).toHaveLength(1);
  });

  it("при удалении каталога перевода различает новые потери и прежний долг", async () => {
    const { repository, check } = await setup();
    sandbox.remove(join(repository, "i18n/ru.json"));
    const result = await check();
    expect(result.outcome).toBe("fail");
    expect(result.report.findings.map(({ path, symbol, kind }) => [path, symbol, kind])).toEqual([
      ["i18n/ru.json", "message.gone", "new"], ["i18n/ru.json", "message.hello", "new"], ["i18n/ru.json", "message.old", "debt"],
    ]);
  });

  it.each([
    ["i18n/{locale}.yaml", "i18n/en.yaml", "", "catalog_format"],
    [B, "i18n/en.json", null, "catalog_missing"],
    [B, "i18n/ru.json", '{"message.old":"a","message":{"old":"b"}}', "catalog_invalid"],
    [B, "i18n/ru.json", "x".repeat(131_073), "too_large"],
  ] as const)("неполный замер %s, путь %s, остаётся на шаге", async (pattern, path, text, reason) => {
    const { write, check, repository } = await setup(pattern);
    if (text === null) sandbox.remove(join(repository, path)); else write(path, text);
    const result = await check();
    expect(result).toMatchObject({ outcome: "unmeasured", retry: true, blocked: [], report: {
      findings: [], unmeasured: [{ metric: "i18n", reason, files: 1 }],
    } });
  });

  it("принятая запасная исходная локаль даёт замечание без возврата", async () => {
    const { write, check } = await setup(B, true, { ru: ["en"] });
    write("i18n/ru.json", '{"message.hello":"Привет {name}"}');
    const result = await check();
    expect(result).toMatchObject({ outcome: "pass", blocked: [], report: { findings: [
      { path: "i18n/ru.json", symbol: "message.gone", translation: { locale: "ru", rule: "i18n_fallback_used" }, kind: "remark" },
      { path: "i18n/ru.json", symbol: "message.old", translation: { locale: "ru", rule: "i18n_fallback_used" }, kind: "remark" },
    ] } });
  });

  it("найденный пропавший перевод решает исход при отказе Git на a.ts", async () => {
    const { write, check, refused } = await setup();
    write("a.ts", "export const missing = true;");
    write("i18n/ru.json", '{"message.hello":"Привет {name}"}');
    refused.add("a.ts");
    const result = await check();
    expect(result).toMatchObject({ outcome: "fail", retry: false, report: {
      findings: [
        { path: "i18n/ru.json", symbol: "message.gone", kind: "new" },
        { path: "i18n/ru.json", symbol: "message.old", kind: "debt" },
      ],
      unmeasured: [
        { metric: "complexity", reason: "tool_error", files: 1 },
        { metric: "function_lines", reason: "tool_error", files: 1 },
        { metric: "file_lines", reason: "tool_error", files: 1 },
      ],
    } });
    expect(result.blocked).toHaveLength(1);
  });

  it("блокирующая статика видна при повреждённом каталоге кандидата", async () => {
    const { write, check } = await setup();
    write("broken.ts", "export function broken( {");
    write("i18n/ru.json", "[");
    expect(await check()).toMatchObject({ outcome: "fail", report: {
      syntaxErrors: ["broken.ts"],
      unmeasured: [
        { metric: "complexity", reason: "parse_error", files: 1 },
        { metric: "function_lines", reason: "parse_error", files: 1 },
        { metric: "i18n", reason: "catalog_invalid", location: "i18n/ru.json" },
      ],
    } });
  });

  it("старый долг русского перевода не прячет ошибку исходного файла", async () => {
    const { write, check } = await setup();
    write("i18n/en.json", '{"message":{"old":"old {","gone":"gone","hello":"Hi {name}"}}');
    expect(await check()).toMatchObject({ outcome: "fail", report: { findings: [
      { path: "i18n/en.json", symbol: "message.old", translation: { locale: "en", rule: "i18n_syntax" }, kind: "new" },
      { path: "i18n/ru.json", symbol: "message.old", translation: { locale: "ru", rule: "i18n_missing_key" }, kind: "debt" },
    ] } });
  });

  it.each([
    ["Hallo {other}", "i18n_placeholder_name"],
    ["Hallo {", "i18n_syntax"],
  ] as const)("ошибка запасной локали %s указывает её файл", async (text, rule) => {
    const { write, check } = await setup(B, true, { ru: ["de"] });
    write("i18n/ru.json", '{"message.gone":"Ушло"}');
    write("i18n/de.json", JSON.stringify({ "message.hello": text }));
    expect(await check()).toMatchObject({ outcome: "fail", report: { findings: expect.arrayContaining([
      { path: "i18n/de.json", symbol: "message.hello", translation: { locale: "de", rule }, kind: "new" },
    ].map((finding) => expect.objectContaining(finding))) } });
  });

  it.each(["{}", "{"])("только замечания: каталог %s не возвращает и не держит карточку", async (text) => {
    const { write, check } = await setup();
    write("i18n/ru.json", text);
    expect(await check("observe")).toMatchObject({ outcome: "pass", blocked: [], retry: false });
  });

  it.each([null, "{"])("кандидат с исправленным исходным каталогом проверяется без базы %s", async (old) => {
    const { write, check } = await setup(B, true, undefined, undefined, (put, repo) => {
      if (old === null) sandbox.remove(join(repo, "i18n/en.json")); else put("i18n/en.json", old);
    });
    write("i18n/en.json", '{"message":{"gone":"gone","hello":"Hi {name}"}}');
    expect(await check()).toMatchObject({ outcome: "pass", report: { findings: [], unmeasured: [] } });
  });

  it("порча одного перевода сохраняет найденную ошибку другой локали", async () => {
    const raw = policy().replace('"requiredLocales":["ru"]', '"requiredLocales":["ru","de"]');
    const { write, check } = await setup(B, true, undefined, raw, (put) => put("i18n/de.json", '{"message.hello":"Hallo {name}"}'));
    write("i18n/ru.json", "[");
    write("i18n/de.json", '{"message.hello":"Hallo {other}"}');
    expect(await check()).toMatchObject({ outcome: "fail", report: {
      findings: expect.arrayContaining([expect.objectContaining({ path: "i18n/de.json", symbol: "message.hello", kind: "new" })]),
      unmeasured: [{ metric: "i18n", reason: "catalog_invalid", location: "i18n/ru.json" }],
    } });
  });

  it("без каталога перевода в базе находка кандидата считается новой", async () => {
    const { write, check } = await setup(B, true, undefined, undefined, (_put, repo) =>
      sandbox.remove(join(repo, "i18n/ru.json")));
    write("i18n/ru.json", '{"message.gone":"Ушло","message.hello":"Привет {name}"}');
    expect(await check()).toMatchObject({ outcome: "fail", report: {
      findings: [{ path: "i18n/ru.json", symbol: "message.old", kind: "new" }], unmeasured: [],
    } });
  });

  it("отсутствующая запасная fr не превращает старый пропуск ru в новый", async () => {
    const { write, check } = await setup(B, true, { ru: ["fr"] });
    write("mark.txt", "правка вне каталогов");
    expect(await check()).toMatchObject({ outcome: "pass", blocked: [], report: {
      findings: [{ path: "i18n/ru.json", symbol: "message.old", kind: "debt" }], unmeasured: [],
    } });
  });

  it("правка вне каталогов не создаёт новых находок при отказе чтения файла базы", async () => {
    const { write, check, refusedInBase } = await setup();
    refusedInBase.add("i18n/ru.json");
    write("mark.txt", "только документация");
    expect(await check()).toMatchObject({ outcome: "pass", blocked: [], report: {
      findings: [{ path: "i18n/ru.json", symbol: "message.old", kind: "debt" }], unmeasured: [],
    } });
  });

  it("добавление полной новой локали не меняет долг в другой локали", async () => {
    const raw = policy().replace('"requiredLocales":["ru"]', '"requiredLocales":["ru","fr"]');
    const { write, check } = await setup(B, true, undefined, raw);
    write("i18n/fr.json", '{"message.old":"ancien","message.gone":"parti","message.hello":"Bonjour {name}"}');
    expect(await check()).toMatchObject({ outcome: "pass", blocked: [], report: {
      findings: [{ path: "i18n/ru.json", symbol: "message.old", kind: "debt" }], unmeasured: [],
    } });
  });

  it("отсутствие локали на обеих сторонах — долг даже при изменении другого каталога", async () => {
    const raw = policy().replace('"requiredLocales":["ru"]', '"requiredLocales":["ru","fr"]');
    const { write, check } = await setup(B, true, undefined, raw);
    write("i18n/en.json", '{"message.old":"old","message.gone":"gone","message.hello":"Hi {name}","message.fresh":"Fresh"}');
    write("i18n/ru.json", '{"message.old":"Старый","message.gone":"Ушло","message.hello":"Привет {name}","message.fresh":"Новое"}');
    expect(await check()).toMatchObject({ outcome: "pass", blocked: [], report: {
      findings: [
        { path: "i18n/fr.json", symbol: "message.fresh", kind: "debt" },
        { path: "i18n/fr.json", symbol: "message.gone", kind: "debt" },
        { path: "i18n/fr.json", symbol: "message.hello", kind: "debt" },
        { path: "i18n/fr.json", symbol: "message.old", kind: "debt" },
      ], unmeasured: [],
    } });
  });

  it("повреждённая база одной локали не меняет долг в остальных", async () => {
    const raw = policy().replace('"requiredLocales":["ru"]', '"requiredLocales":["ru","fr"]');
    const { write, check } = await setup(B, true, undefined, raw, (put) => put("i18n/fr.json", "{"));
    write("i18n/fr.json", '{"message.gone":"parti","message.hello":"Bonjour {name}"}');
    expect(await check()).toMatchObject({ outcome: "fail", report: {
      findings: [
        { path: "i18n/ru.json", symbol: "message.old", kind: "debt" },
        { path: "i18n/fr.json", symbol: "message.old", kind: "new" },
      ], unmeasured: [],
    } });
  });

  it("починка исходного каталога сохраняет сравнение неповреждённого перевода", async () => {
    const { write, check } = await setup(B, true, undefined, undefined, (put) => put("i18n/en.json", "{"));
    write("i18n/en.json", '{"message.old":"old","message.gone":"gone","message.hello":"Hi {name}"}');
    write("i18n/ru.json", '{"message.gone":"Ушло","message.hello":"Привет {other}"}');
    expect(await check()).toMatchObject({ outcome: "fail", report: { findings: [
      { path: "i18n/ru.json", symbol: "message.hello", kind: "new" },
      { path: "i18n/ru.json", symbol: "message.old", kind: "debt" },
    ] } });
  });

  it("поручение автору ограничивает длинный список и показывает число скрытых находок", async () => {
    const { write, check } = await setup();
    write("i18n/en.json", JSON.stringify(Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`key${100 + index}`, "text"]))));
    write("i18n/ru.json", "{}");
    const result = await check();
    const report_json = JSON.stringify({ ...result.report, blocked: result.blocked });
    const sql: SqlReader = { all: <T>() => [{ report_json }] as T[], get: () => undefined };
    const lines = qualityFailureText(sql, { task_id: "card", round: 1, step: 0 }).split("\n");
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe("i18n/ru.json — key100 (ru): нет перевода");
    expect(lines[19]).toBe("Ещё замечаний: 6");
  });

  it.each([
    ["{", "policy_invalid"],
    ['{"schema_version":2,"i18n":{}}', "policy_invalid"],
    [policy().replace('"schema_version":1', '"schema_version":1,"unknown":true'), "policy_unknown_field"],
    [policy().replace('"i18n":{', '"i18n":{"unknown":true,'), "policy_unknown_field"],
  ] as const)("неполная или неизвестная политика %s оставляет шаг без исхода", async (raw, reason) => {
    const { write, check, calls } = await setup(B, true, undefined, raw);
    write("i18n/ru.json", "{}");
    const result = await check();
    expect(result).toMatchObject({ outcome: "unmeasured", retry: true, report: { unmeasured: [
      { metric: "i18n", reason, location: ".bb/imperium-quality.json" },
    ] } });
    expect(calls).toEqual(["qualitySnapshot"]);
  });

  it("без принятого раздела не читает каталоги, даже если его добавила заявка", async () => {
    const { write, calls, check } = await setup(B, false);
    write("i18n/ru.json", "не JSON");
    expect(await check()).toMatchObject({ outcome: "pass", report: { findings: [], measured: [], unmeasured: [] } });
    expect(calls).toEqual(["qualitySnapshot"]);
  });
});

it("отсутствие политики Империума добавляет только проверку пути в доверенном дереве", async () => {
  const { repository, base, head, branch, defaultBranch, policy } = await qualityRepository(sandbox);
  const commands: { args: readonly string[]; input: string }[] = [];
  const git = createGitLaunch();
  const handlers = createQualityHostHandlers((args, options) => {
    commands.push({ args, input: options.input ?? "" });
    return git(args, options);
  });
  const result = await handlers.qualitySnapshot({ repository, head, branch, defaultBranch }, { signal: new AbortController().signal });
  expect(result).toMatchObject({ ok: true, base, policy: { kind: "text", text: policy } });
  expect(result).not.toHaveProperty("imperiumPolicy");
  const calls = commands.filter(({ args, input }) => [...args, input].some((arg) => arg.includes(".bb/imperium-quality.json")));
  expect(calls.map(({ args }) => args.slice(args.indexOf("ls-tree"), args.indexOf("ls-tree") + 2))).toEqual([["ls-tree", "-z"]]);
});

it("поиск сценария отличает отсутствие файла политики от отказа чтения", async () => {
  const { repository, branch, defaultBranch } = await qualityRepository(sandbox);
  const git = createGitLaunch();
  let unreadable = true;
  const handlers = createQualityHostHandlers((args, options) => {
    if (unreadable && args.includes("ls-tree") && args.includes(".bb/imperium-quality.json")) {
      return Promise.resolve({ code: 128, stdout: "" });
    }
    return git(args, options);
  });
  const read = () => handlers.qualityPerformancePlan({ repository, branch, defaultBranch }, { signal: new AbortController().signal });
  expect(await read()).toEqual({ ok: false, reason: "git_failed" });
  unreadable = false;
  expect(await read()).toEqual({ ok: true, plan: null });
});
