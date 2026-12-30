import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { runRecord } from "../src/adapters/bb/check-previous-run.ts";
import { systemProcesses } from "../src/adapters/bb/check-processes.ts";
import { createCheckCommandHandlers } from "../src/adapters/bb/check-commands-host.ts";
import { readCpuTime } from "../src/adapters/bb/quality-process-time.ts";
import { performanceHostResult } from "../src/adapters/bb/quality-performance-host.ts";
import { measurePerformance } from "../src/adapters/bb/quality-performance.ts";
import { readPerformancePolicy } from "../src/adapters/bb/quality-performance-policy.ts";
import { createQualityMeasure, type QualityMeasureBb } from "../src/adapters/bb/quality-measure.ts";
import { createRustCore, type RustJson } from "../src/adapters/bb/rust-core.ts";
import { decidePipelineQuality } from "../src/core/quality/pipeline-quality.ts";
import { createSandbox } from "./support/p3c-repo-facts.ts";

vi.mock("node:timers/promises", async (original) => {
  const timers = await original<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: (ms: number, value: unknown, options?: { signal?: AbortSignal }) =>
    timers.setTimeout(ms === 15_000 ? 1 : ms, value, options) };
});

let sandbox: ReturnType<typeof createSandbox>;
let host: ReturnType<typeof experimental_createHostEntryHarness>;
let rust: ReturnType<typeof createRustCore>;
beforeAll(async () => { rust = createRustCore(); await rust.start(); }, 30_000);
afterAll(() => rust.dispose());
beforeEach(() => {
  sandbox = createSandbox();
  host = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: sandbox.root, tempDir: sandbox.root } });
});
afterEach(async () => {
  await host.experimental_dispose();
  sandbox.close();
});

const scenario = {
  id: "разбор", command: "./measure.sh", metric: "stdout", paths: ["samples"],
  iterations: 6, minSamples: 6, maxP95Ms: 120, maxRegressionPercent: 15, minRegressionMs: 10, maxErrorRate: 0.1, network: "open",
};

async function project(performance: object | undefined, script: string | null = '#!/bin/sh\ncat samples/result.json\n', initial: Record<string, string> = {}) {
  const repository = await sandbox.repo("замеры");
  mkdirSync(join(repository, ".bb"));
  mkdirSync(join(repository, "samples"));
  const write = (name: string, value: string) => sandbox.write(join(repository, name), value);
  const policy = (section: object) => JSON.stringify({ schema_version: 1, performance: section });
  if (performance) write(".bb/imperium-quality.json", policy(performance));
  if (script !== null) {
    write("measure.sh", script);
    chmodSync(join(repository, "measure.sh"), 0o755);
  }
  write("samples/result.json", '{"value":100}\n');
  for (const [path, content] of Object.entries(initial)) {
    mkdirSync(join(repository, dirname(path)), { recursive: true });
    write(path, content);
  }
  await sandbox.commit(repository, "принятый сценарий");
  await sandbox.git(repository, "switch", "-c", "imperium/run");
  const calls: string[] = [];
  const reads: string[] = [];
  const invoke = host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>;
  const bb = { hosts: { experimental_client: () => ({ call(method: string, input: unknown) {
    calls.push(method);
    if (method === "qualityRead") reads.push((input as { path: string }).path);
    if (method === "qualityReadBatch") reads.push(...(input as { paths: string[] }).paths);
    return invoke(method, input);
  } }) } } as unknown as QualityMeasureBb;
  const core = { call: (op: string, payload: unknown) => rust.call(op, payload as RustJson) };
  async function check(head: string, scope: "card" | "final", mode: "no-regression" | "observe" = "no-regression") {
    const reply = await createQualityMeasure(bb, core).measure({
      hostId: "test", repository, branch: "imperium/run", defaultBranch: "main", head, copy: null,
      today: "2026-12-29", performanceScope: scope,
    });
    if (!reply.ok) throw new Error(reply.error.message);
    return decidePipelineQuality(core, { kind: "quality", mode,
      limits: { complexity: null, functionLines: null, fileLines: null }, byLanguage: {} }, reply.value, []);
  }
  return { repository, write, commit: () => sandbox.commit(repository, "кандидат"), check, calls, reads };
}

it.each([false, true])("одним снимком измеряет три раздела и сложность, повреждённый раздел слоёв: %s", async (invalidLayers) => {
  const policy = {
    schema_version: 1,
    i18n: { catalogs: ["locale/{locale}.json"], sourceLocale: "en", requiredLocales: ["ru"] },
    layers: { layers: { core: { directories: ["src/core"] }, sdk: { packages: ["node:"] } },
      forbidden: [{ from: "core", to: "sdk" }] },
    performance: { onEachCard: true, scenarios: [{ ...scenario, maxErrorRate: 0.125 }] },
  };
  const { repository, write, commit, check, calls, reads } = await project(undefined, undefined, {
    ".bb/imperium-quality.json": JSON.stringify(invalidLayers ? { ...policy, layers: { ...policy.layers, unknown: true } } : policy),
    ".bb/quality-guard.json": '{"revision":1,"profiles":{"static":{"maxComplexity":1}}}',
    "locale/en.json": '{"hello":"Hello","bye":"Bye"}',
    "locale/ru.json": '{"hello":"Привет","bye":"Пока"}',
    "src/core/one.ts": "export function run(active: boolean) { return active; }",
  });
  await sandbox.git(repository, "switch", "-c", "card");
  write("locale/ru.json", '{"hello":"Привет"}');
  write("src/core/one.ts", 'import "node:fs";\nexport function run(active: boolean) { if (active) return true; return false; }');
  write("samples/result.json", '{"value":150}');
  const decision = await check(await commit(), "card");
  expect(decision.outcome).toBe("fail");
  expect(decision.report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ metric: "complexity", kind: "grown", path: "src/core/one.ts", base: 1, value: 2 }),
    expect.objectContaining({ metric: "i18n", kind: "new", path: "locale/ru.json", symbol: "bye" }),
    expect.objectContaining({ metric: "performance", kind: "remark", performance: expect.objectContaining({ rule: "perf_regression" }) }),
  ]));
  if (invalidLayers) {
    expect(decision.report.unmeasured).toContainEqual({ language: "other", metric: "layers", reason: "policy_unknown_field",
      files: 1, location: ".bb/imperium-quality.json" });
    expect(decision.report.findings.some(({ metric }) => metric === "layers")).toBe(false);
    expect(decision.blocked).toHaveLength(2);
  } else {
    expect(decision.report.findings).toContainEqual(expect.objectContaining({
      metric: "layers", kind: "new", path: "src/core/one.ts", layer: expect.objectContaining({ target: "node:fs" }),
    }));
    expect(decision.blocked).toHaveLength(3);
  }
  expect(calls.filter(method => method === "qualitySnapshot")).toHaveLength(1);
  expect(reads.filter(path => path === "src/core/one.ts")).toEqual(["src/core/one.ts", "src/core/one.ts"]);
  expect(reads).not.toContain(".bb/imperium-quality.json");
}, 30_000);

it("общая проверка по умолчанию сравнивает ветку заявки с доверенной базой и игнорирует подмену команды", async () => {
  const { repository, write, commit, check, calls } = await project({ scenarios: [scenario] });
  write(".bb/imperium-quality.json", '{"schema_version":1,"performance":{"scenarios":[]}}');
  write("samples/result.json", '{"value":150}\n');
  const head = await commit();
  expect(await host.experimental_call("qualityPerformancePlan", { repository, branch: "imperium/run", defaultBranch: "main" }))
    .toEqual({ ok: true, plan: { budgetMs: 300_000, onEachCard: false } });
  expect(await check(head, "card")).toMatchObject({ outcome: "pass", report: { findings: [], unmeasured: [] } });
  expect(calls).toEqual(["qualitySnapshot"]);
  expect(await check(head, "final")).toMatchObject({ outcome: "pass", blocked: [], report: { findings: [
    { metric: "performance", kind: "remark", performance: { scenario: "разбор", rule: "perf_p95_exceeded", p95Us: 150000, baseP95Us: 100000 } },
    { metric: "performance", kind: "remark", performance: { scenario: "разбор", rule: "perf_regression", p95Us: 150000, baseP95Us: 100000 } },
  ] } });
}, 30_000);

it("проверка карточки пропускает посторонние правки, а в режиме замечаний показывает регрессию без возврата", async () => {
  const { repository, write, commit, check, calls } = await project({ onEachCard: true, scenarios: [scenario] });
  write("notes.txt", "описание");
  expect(await check(await commit(), "card")).toMatchObject({ outcome: "pass", report: { findings: [] } });
  expect(calls).toEqual(["qualitySnapshot"]);
  await sandbox.git(repository, "switch", "-c", "card");
  write("samples/result.json", '{"value":150}\n');
  expect(await check(await commit(), "card", "observe")).toMatchObject({ outcome: "pass", report: { findings: [
    { metric: "performance", kind: "remark" }, { metric: "performance", kind: "remark" },
  ] } });
}, 30_000);

it("запись в дерево отбрасывает серию и оставляет замечание без возврата", async () => {
  const { write, commit, check } = await project({ scenarios: [scenario] }, '#!/bin/sh\nprintf запись > .cache\ncat samples/result.json\n');
  write("samples/result.json", '{"value":150}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: { findings: [
    { metric: "performance", kind: "remark", performance: { scenario: "разбор", rule: "perf_tree_changed" } },
  ] } });
}, 30_000);

it("повторяет шумную серию и проверяет регрессию второго сценария независимым замером", async () => {
  const wait = vi.fn(async () => {});
  const observed: string[] = [];
  const signal = new AbortController().signal;
  const core = (op: string, payload: unknown) => rust.call(op, payload as RustJson);
  const measured = await measurePerformance({
    policy: readPerformancePolicy({ sections: { performance: {
      scenarios: [scenario, { ...scenario, id: "сборка" }],
    } } }),
    scope: "final", changed: [{ path: "samples/result.json", previous: null, status: "M" }], core, signal, wait,
    read: async (id) => {
      observed.push(id);
      return { status: "ok", environment: "a".repeat(64), networkIsolated: false,
        base: { tree: "b".repeat(64), samples: [100_000, 100_000, 100_000, 100_000, 100_000, 100_000], errors: 0 },
        candidate: { tree: "c".repeat(64), samples: id === "разбор" ? [10, 10, 300_000, 300_000, 500_000, 500_000] : [150_000, 150_000, 150_000, 150_000, 150_000, 150_000], errors: 0 } };
    },
  });
  expect(wait).toHaveBeenCalledExactlyOnceWith(15_000, signal);
  expect(observed).toEqual(["разбор", "сборка", "разбор", "сборка"]);
  expect(measured?.findings.map(({ detail, kind }) => [detail.scenario, detail.rule, kind])).toEqual([
    ["разбор", "perf_p95_exceeded", "remark"],
    ["разбор", "perf_noisy", "remark"],
    ["сборка", "perf_p95_exceeded", "new"],
    ["сборка", "perf_regression", "grown"],
  ]);
});

it("принимает число из чистого stdout, отделив его от stderr", async () => {
  const { write, commit, check } = await project({ scenarios: [scenario] },
    "#!/bin/sh\nprintf 'диагностика\\n' >&2\ncat samples/result.json\n");
  write("samples/result.json", '{"value":99.75}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: {
    performance: [{ scenario: "разбор", p95Us: 99_750, baseP95Us: 100_000, errors: 0, total: 6 }], findings: [],
  } });
}, 30_000);

it("отказывает повторному ключу в JSON из stdout", async () => {
  const { write, commit, check } = await project({ scenarios: [scenario] });
  write("samples/result.json", '{"value":99,"value":10}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: { findings: [
    { performance: { scenario: "разбор", rule: "perf_invalid_stdout" } },
  ] } });
}, 30_000);

it("сохраняет старый долг по абсолютному пределу без возврата", async () => {
  const { write, commit, check } = await project({ scenarios: [{ ...scenario, maxP95Ms: 80 }] });
  write("samples/result.json", '{"value":105}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: { findings: [
    { kind: "debt", performance: { scenario: "разбор", rule: "perf_p95_exceeded", p95Us: 105_000, baseP95Us: 100_000 } },
  ] } });
}, 30_000);

it("хост чередует независимые копии и отклоняет команду из входных параметров", async () => {
  const log = join(sandbox.root, "порядок");
  const file = "./samples/result.json";
  const { repository, write, commit } = await project({ scenarios: [scenario] },
    `#!/bin/sh
test "$GIT_TERMINAL_PROMPT" = 0 || exit 1
test -d "$IMPERIUM_PERF_OUTPUT_DIR" || exit 2
cat ${file} >> '${log}'
cat ${file}
`);
  write("samples/result.json", '{"value":110}\n');
  const head = await commit();
  const invoke = host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>;
  const lookup = { repository, branch: "imperium/run", defaultBranch: "main" };
  const result = await invoke("qualityPerformance", { ...lookup, head, scope: "final", scenario: "разбор", remainingMs: 30_000 });
  expect(result).toMatchObject({ status: "ok", base: { samples: [100_000, 100_000, 100_000, 100_000, 100_000, 100_000], errors: 0 },
    candidate: { samples: [110_000, 110_000, 110_000, 110_000, 110_000, 110_000], errors: 0 } });
  expect(sandbox.read(log)).toBe('{"value":100}\n{"value":110}\n'.repeat(7));
  await expect(invoke("qualityPerformance", { ...lookup, head, scope: "final", scenario: "разбор", command: "true", remainingMs: 30_000 })).rejects.toThrow();
}, 30_000);

it("два запроса на одной машине не запускают серии одновременно", async () => {
  const started = join(sandbox.root, "запущено");
  const release = join(sandbox.root, "продолжить");
  const { repository, write, commit } = await project({ scenarios: [scenario] },
    `#!/bin/sh
: > '${started}'
while ! test -f '${release}'; do sleep 0.1; done
cat samples/result.json
`);
  write("samples/result.json", '{"value":110}\n');
  const head = await commit();
  const invoke = host.experimental_call as unknown as (name: string, input: unknown) => Promise<{ status: string }>;
  const input = { repository, branch: "imperium/run", defaultBranch: "main", head,
    scope: "final", scenario: "разбор", remainingMs: 30_000 };
  const initial = invoke("qualityPerformance", input);
  try {
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 8000 });
    expect(await invoke("qualityPerformance", input)).toEqual({ status: "busy" });
  } finally {
    sandbox.write(release, "");
    expect(await initial).toMatchObject({ status: "ok" });
  }
}, 30_000);

it("режим времени меряет длительность процесса, а не число в stdout", async () => {
  const { write, commit, check } = await project({ scenarios: [{
    ...scenario, metric: "time", maxP95Ms: 20_000, maxRegressionPercent: 100_000, maxNoiseCv: 10,
  }] }, "#!/bin/sh\nsleep 0.02\nprintf '{\"value\":0}\\n'\n");
  write("samples/result.json", '{"value":0}\n');
  const result = await check(await commit(), "final");
  expect(result).toMatchObject({ outcome: "pass", report: { performance: [
    { scenario: "разбор", metric: "time", errors: 0, total: 6 },
  ], findings: [{ performance: { rule: "perf_waits" }, kind: "remark" }] } });
  expect(result.report.performance?.[0]?.p95Us).toBeGreaterThanOrEqual(10_000);
}, 30_000);

it("возврат требует двух независимых серий с достаточной разницей", async () => {
  const wait = vi.fn(async () => {});
  const read = vi.fn(async () => ({
    status: "ok" as const, environment: "a".repeat(64), networkIsolated: false as const,
    base: { tree: "b".repeat(64), samples: [300_000, 300_000, 300_000, 300_000, 300_000, 300_000], errors: 0 },
    candidate: { tree: "c".repeat(64), samples: [450_000, 450_000, 450_000, 450_000, 450_000, 450_000], errors: 0 },
  }));
  const common = {
    policy: readPerformancePolicy({ sections: { performance: {
      scenarios: [{ ...scenario, iterations: 6, minSamples: 6 }],
    } } }),
    scope: "final" as const, changed: [{ path: "samples/result.json", previous: null, status: "M" as const }],
    wait, core: (op: string, payload: unknown) => rust.call(op, payload as RustJson), signal: new AbortController().signal,
  };
  read.mockImplementationOnce(async () => ({
    status: "ok" as const, environment: "a".repeat(64), networkIsolated: false as const,
    base: { tree: "b".repeat(64), samples: [300_000, 300_000, 300_000, 300_000, 300_000, 300_000], errors: 0 },
    candidate: { tree: "c".repeat(64), samples: [], errors: 6 },
  }));
  const result = await measurePerformance({ ...common, read });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result?.findings.filter(({ kind }) => kind === "grown" || kind === "new")).toEqual([]);

  const failed = vi.fn(async () => ({
    status: "ok" as const, environment: "a".repeat(64), networkIsolated: false as const,
    base: { tree: "b".repeat(64), samples: [300_000, 300_000, 300_000, 300_000, 300_000, 300_000], errors: 0 },
    candidate: { tree: "c".repeat(64), samples: [], errors: 6 },
  }));
  const twice = await measurePerformance({ ...common, read: failed });
  expect(failed).toHaveBeenCalledTimes(2);
  expect(twice?.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "new", detail: expect.objectContaining({ rule: "perf_error_rate", errors: 6, total: 6 }) }),
  ]));
});

it("закреплённый файл берётся из принятой ревизии в обеих копиях", async () => {
  const { write, commit, check } = await project({ scenarios: [{ ...scenario, files: ["measure.sh"] }] });
  write("measure.sh", '#!/bin/sh\nprintf \'{"value":100}\'\n');
  write("samples/result.json", '{"value":100}\n');
  const result = await check(await commit(), "final");
  expect(result).toMatchObject({ outcome: "pass", report: { findings: [
    { performance: { rule: "perf_script_changed", file: "measure.sh" }, kind: "remark" },
  ] } });
}, 30_000);

it("закреплённый вход не скрывает подмену прямо указанного скрипта", async () => {
  const { write, commit, check } = await project({ scenarios: [{
    ...scenario, command: "/bin/sh ./measure.sh samples/result.json", files: ["samples/result.json"],
  }] });
  write("measure.sh", '#!/bin/sh\nprintf \'{"value":1}\'\n');
  write("samples/result.json", '{"value":110}');
  const result = await check(await commit(), "final");
  expect(result.report.performance).toMatchObject([
    { scenario: "разбор", scriptSource: "candidate", scriptPaths: ["measure.sh"] },
  ]);
}, 30_000);

it("закреплённый скрипт восстанавливается байтами и остаётся исполняемым при eol=crlf", async () => {
  const { write, commit, check } = await project({ scenarios: [{ ...scenario, files: ["measure.sh"] }] });
  write(".gitattributes", "measure.sh text eol=crlf\n");
  write("measure.sh", '#!/bin/sh\nexit 9\n');
  write("samples/result.json", '{"value":110}');
  const result = await check(await commit(), "final");
  expect(result.report.performance).toMatchObject([
    { scenario: "разбор", baseErrors: 0, errors: 0, p95Us: 110_000, scriptSource: "trusted" },
  ]);
}, 30_000);

it("закреплённый файл восстанавливается и выше предела текстового вывода Git", async () => {
  const { write, commit, check } = await project({ scenarios: [{ ...scenario, files: ["samples/data.bin"] }] },
    '#!/bin/sh\ntest "$(wc -c < samples/data.bin)" -eq 4194311 || exit 7\ncat samples/result.json\n',
    { "samples/data.bin": "x".repeat(4_194_310) + "\n" });
  write("samples/data.bin", "изменён");
  write("samples/result.json", '{"value":110}');
  const result = await check(await commit(), "final");
  expect(result.report.performance).toMatchObject([
    { scenario: "разбор", baseErrors: 0, errors: 0, p95Us: 110_000 },
  ]);
}, 30_000);

it("две серии с неудачными прогонами кандидата возвращают карточку, кроме режима замечаний", async () => {
  const { repository, write, commit, check } = await project({ onEachCard: true, scenarios: [scenario] },
    '#!/bin/sh\ntest -s samples/result.json || exit 7\ncat samples/result.json\n');
  await sandbox.git(repository, "switch", "-c", "card");
  write("samples/result.json", "");
  const head = await commit();
  const failed = await check(head, "card");
  expect(failed).toMatchObject({ outcome: "fail", report: { findings: [
    { metric: "performance", kind: "new", performance: { rule: "perf_error_rate", errors: 6 } },
  ] } });
  expect(failed.blocked).toHaveLength(1);
  expect(await check(head, "card", "observe")).toMatchObject({ outcome: "pass", blocked: [], report: {
    findings: [{ metric: "performance", kind: "remark" }],
  } });
}, 30_000);

it("отбрасывает серию, когда команда сдвигает только HEAD базы", async () => {
  const { write, commit, check } = await project({ scenarios: [scenario] },
    '#!/bin/sh\ngit update-ref --no-deref HEAD "$(git rev-parse refs/heads/imperium/run)" || exit 7\ncat samples/result.json\n');
  write("samples/result.json", '{"value":110}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: { findings: [
    { performance: { rule: "perf_head_changed" }, kind: "remark" },
  ] } });
}, 30_000);

it("при сверке очищает только каталоги с меткой умершего хоста", async () => {
  const parent = join(sandbox.root, "performance-runs");
  mkdirSync(parent);
  const mark = "9d91b5d5-d4f2-4c3b-8de0-ba0b9175bd70";
  mkdirSync(join(parent, mark));
  mkdirSync(join(parent, "чужой"));
  sandbox.write(join(parent, mark + ".json"), JSON.stringify({ pid: 2147483647, started: "старый процесс" }));
  const child = spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
  const exited = once(child, "exit");
  try {
    const processes = await systemProcesses();
    const found = Array.isArray(processes) ? processes.find(({ pid }) => pid === child.pid) : undefined;
    expect(found).toBeDefined();
    await runRecord(sandbox.root, "imperium-performance:" + mark).write({
      mark: "3eed2198-7a3d-4c12-9192-80f51aa2e29a", pid: found!.pid, started: found!.started,
    });
    const invoke = host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>;
    expect(await invoke("qualityPerformanceCleanup", {})).toEqual({ ok: true });
    expect(await exited).toEqual([null, "SIGKILL"]);
    expect(existsSync(join(parent, mark))).toBe(false);
    expect(existsSync(join(parent, mark + ".json"))).toBe(false);
    expect(existsSync(join(parent, "чужой"))).toBe(true);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}, 30_000);

it("отмена хоста снимает команду и её потомка на первом прогреве", async () => {
  const pointer = join(sandbox.root, "pid");
  const { repository, write, commit } = await project({ scenarios: [scenario] },
    `#!/bin/sh
sleep 60 &
child=$!
printf '%s %s' "$$" "$child" > '${pointer}'
wait "$child"
`);
  write("samples/result.json", '{"value":110}\n');
  const head = await commit();
  const controller = new AbortController();
  const invoke = host.experimental_call as unknown as (name: string, input: unknown, options: { signal: AbortSignal }) => Promise<unknown>;
  const pending = invoke("qualityPerformance", { repository, branch: "imperium/run", defaultBranch: "main", head,
    scope: "final", scenario: "разбор", remainingMs: 30_000 }, { signal: controller.signal });
  try {
    await vi.waitFor(() => expect(existsSync(pointer)).toBe(true), { timeout: 8000 });
    const pids = sandbox.read(pointer).split(" ").map(Number);
    controller.abort();
    expect(await pending).toEqual({ status: "budget" });
    await vi.waitFor(() => {
      for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    }, { timeout: 7000 });
  } finally {
    controller.abort();
    await pending.catch(() => undefined);
  }
}, 30_000);

it("отдельно показывает отсутствие программы на базе", async () => {
  const { repository, write, commit, check } = await project({ scenarios: [scenario] }, null);
  write("measure.sh", '#!/bin/sh\nprintf \'{"value":100}\'\n');
  chmodSync(join(repository, "measure.sh"), 0o755);
  write("samples/result.json", '{"value":110}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: { findings: [
    { performance: { rule: "perf_base_missing_script" }, kind: "remark" },
  ] } });
}, 30_000);

it("таймер хранит CPU отдельно от часов и не считает ожидание регрессией", async () => {
  const { write, commit, check } = await project({ scenarios: [{
    ...scenario, metric: "time", iterations: 2, minSamples: 2, maxP95Ms: 20_000,
  }] }, '#!/bin/sh\nsleep 0.06\nprintf "real 900\\nuser 900\\nsys 900\\n" >&2\n');
  write("samples/result.json", '{"value":0}\n');
  const decision = await check(await commit(), "final");
  expect(decision).toMatchObject({ outcome: "pass", report: {
    performance: [{ metric: "time" }],
    findings: [{ kind: "remark", performance: { rule: "perf_waits" } }],
  } });
  expect(decision.report.performance?.[0]?.cpuMedianUs).toBeLessThan(30_000);
  expect(decision.report.performance?.[0]?.baseCpuMedianUs).toBeLessThan(30_000);
  expect(decision.report.performance?.[0]?.p95Us).toBeGreaterThanOrEqual(50_000);
}, 30_000);

it("таймер включает процессорное время дочерней работы, которую дождалась оболочка", async () => {
  const { repository, write, commit } = await project({ scenarios: [{
    ...scenario, metric: "time", iterations: 2, minSamples: 2,
  }] }, '#!/bin/sh\n/usr/bin/awk \'BEGIN { for(i=0;i<2000000;i++) sum += i }\' &\nchild=$!\nwait "$child"\n');
  write("samples/result.json", '{"value":0}\n');
  const head = await commit();
  const result = performanceHostResult.parse(await host.experimental_call("qualityPerformance", {
    repository, branch: "imperium/run", defaultBranch: "main", head, scope: "final", scenario: "разбор", remainingMs: 30_000,
  }));
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  expect(result.base.wallUs).toHaveLength(2);
  expect(result.base.samples).toHaveLength(2);
  expect(result.base.samples[0]).toBeGreaterThanOrEqual(10_000);
}, 30_000);

it("time не смешивает оба потока команды со своим отчётом и сохраняет код 7", async () => {
  const runner = createCheckCommandHandlers();
  const report = join(sandbox.root, "таймер");
  const chunks: Buffer[] = [];
  const outcome = await runner.runCheckCommand({
    cwd: sandbox.root, command: "/bin/sh -c 'printf строка-stdout; printf строка-stderr >&2; exit 7'", timeoutMs: 5000,
  }, { signal: new AbortController().signal, experimental_paths: { dataDir: sandbox.root } }, undefined, {
    outputDir: sandbox.root, cpuTimeFile: report, elapsed: () => undefined, stdout: chunk => chunks.push(chunk),
  });
  expect(outcome).toMatchObject({ exitCode: 7, timedOut: false });
  expect(Buffer.concat(chunks).toString("utf8")).toBe("строка-stdout");
  expect(outcome.tail).toContain("строка-stderr");
  expect(outcome.tail).not.toContain("user ");
  expect(await readCpuTime(report)).toBeGreaterThanOrEqual(0);
});

it("читает процессорное время после строки GNU time о коде завершения", async () => {
  const report = join(sandbox.root, "таймер");
  writeFileSync(report, "Command exited with non-zero status 7\nreal 0.81\nuser 0.37\nsys 0.04\n");
  expect(await readCpuTime(report)).toBe(410_000);
});

it("замечает фонового потомка, которого команда не дождалась", async () => {
  const pointer = join(sandbox.root, "background-pid");
  const { write, commit, check } = await project({ scenarios: [{
    ...scenario, metric: "time", iterations: 2, minSamples: 2,
  }] }, `#!/bin/sh
sleep 60 &
echo "$!" > '${pointer}'
`);
  write("samples/result.json", '{"value":0}\n');
  expect(await check(await commit(), "final")).toMatchObject({ outcome: "pass", report: {
    findings: [{ kind: "remark", performance: { rule: "perf_background_cpu" } }],
  } });
  const pid = Number(sandbox.read(pointer).trim());
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), { timeout: 5000 });
}, 30_000);

it("старый провал только по замеру читается как замечание, провал другой проверки сохраняется", async () => {
  const { qualityCheckOutcome } = await import("../src/core/storage/pipeline-quality.ts");
  const { wholeCheckOf } = await import("../src/core/storage/pipeline-whole-check.ts");
  const item = { id: "p", path: ".bb/imperium-quality.json", line: 0, symbol: "run", metric: "performance",
    kind: "grown", base: 100_000, value: 180_000, limit: 150_000,
    performance: { scenario: "run", rule: "perf_regression" } };
  const report = { base: "base", head: "head", mode: "strict", policy: "repository",
    measured: [], unmeasured: [], findings: [item], blocked: ["p"] };
  expect(qualityCheckOutcome("fail", JSON.stringify(report))).toBe("pass");
  const staticFinding = { ...item, id: "s", metric: "complexity" };
  expect(qualityCheckOutcome("fail", JSON.stringify({ ...report,
    findings: [item, staticFinding], blocked: ["p", "s"] }))).toBe("fail");
  const reportWithChecks = { outcome: "fail", candidateHead: "head", runId: "run", checks: [],
    quality: { startedAt: 1, endedAt: 2, outcome: "fail", report } };
  const read = (value: object) => (
    { get: () => ({ value: JSON.stringify(value) }) } as unknown as Parameters<typeof wholeCheckOf>[0]
  );
  expect(wholeCheckOf(read(reportWithChecks), "run")).toMatchObject({
    outcome: "pass", quality: { outcome: "pass", report: { findings: [{ kind: "remark" }] } },
  });
  const commands = [{ command: "npm test", sourceRefs: [], exitCode: 1, timedOut: false }];
  expect(wholeCheckOf(read({ ...reportWithChecks, checks: commands }), "run")?.outcome).toBe("fail");
});
