import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import entry from "../host.ts";
import { layerTree } from "../src/adapters/bb/quality-layer-paths.ts";
import { createQualityMeasure, type QualityMeasureBb } from "../src/adapters/bb/quality-measure.ts";
import { createRustCore, type RustJson } from "../src/adapters/bb/rust-core.ts";
import { decidePipelineQuality } from "../src/core/quality/pipeline-quality.ts";
import { createSandbox } from "./support/p3c-repo-facts.ts";

const policy = {
  schema_version: 1,
  layers: {
    layers: { core: { directories: ["src/core"] }, ui: { directories: ["src/ui"] },
      sdk: { packages: ["@get-bb"] }, system: { packages: ["node:"] } },
    forbidden: [{ from: "core", to: "ui" }, { from: "core", to: "sdk" }, { from: "core", to: "system" }, { from: "ui", to: "system" }],
  },
};

it("сравнивает прямые импорты изменённого файла с базой Git и сохраняет находки при пробелах", async () => {
  const box = createSandbox();
  const host = experimental_createHostEntryHarness(entry);
  const wasm = createRustCore();
  try {
    await wasm.start();
    const repository = await box.repo("слои");
    for (const dir of [".bb", "src", "src/core", "src/ui", "src/ui/button"]) mkdirSync(join(repository, dir), { recursive: true });
    const write = (path: string, value: string) => box.write(join(repository, path), value);
    write(".bb/imperium-quality.json", JSON.stringify(policy));
    write("src/core/a.ts", 'import "node:fs";\n');
    write("src/core/untouched.ts", 'import "node:path";\n');
    write("src/ui/button/index.tsx", 'export default 0;');
    await box.commit(repository, "доверенная база");
    await box.git(repository, "branch", "imperium/run");
    await box.git(repository, "switch", "-c", "candidate");
    write(".bb/imperium-quality.json", '{"schema_version":1}');
    write("src/core/a.ts", [
      '// import "node:path";', 'import "node:fs";', 'import type { X } from "@get-bb/plugin-sdk";',
      'export { default } from "../ui/button";', 'const s = "require(\\"node:path\\")";',
      'export const load = (name: string) => import(name);',
    ].join("\n"));
    write("src/ui/view.tsx", 'export const open = () => require("node:fs");');
    const head = await box.commit(repository, "сдача");
    const calls: unknown[] = [];
    const bb = { hosts: { experimental_client: () => ({ call(method: string, body: unknown) {
      if (method === "qualityReadBatch") calls.push(...(body as { paths: string[] }).paths);
      if (method === "qualityRead") calls.push((body as { path: string }).path);
      return (host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>)(method, body);
    } }) } } as unknown as QualityMeasureBb;
    const core = { call: (op: string, payload: unknown) => wasm.call(op, payload as RustJson) };
    const result = await createQualityMeasure(bb, core).measure({
      repository, head, branch: "imperium/run", defaultBranch: "main", hostId: "test", copy: null, today: "2026-12-29",
    });
    if (!result.ok) throw new Error(result.error.message);
    const settings = { kind: "quality" as const, limits: { complexity: null, functionLines: null, fileLines: null }, byLanguage: {} };
    for (const [mode, fresh, outcome, blockers] of [["no-regression", "new", "fail", 3], ["observe", "remark", "pass", 0], ["strict", "new", "fail", 4]] as const) {
      const report = decidePipelineQuality(core, { ...settings, mode }, result.value, []);
      expect(report.report.findings.filter(({ metric }) => metric === "layers").map(({ path, line, kind, layer }) =>
        [path, line, kind, layer?.target, layer?.typeOnly])).toEqual([
        ["src/core/a.ts", 2, "debt", "node:fs", false],
        ["src/core/a.ts", 3, fresh, "@get-bb/plugin-sdk", true],
        ["src/core/a.ts", 4, fresh, "src/ui/button/index.tsx", false],
        ["src/ui/view.tsx", 1, fresh, "node:fs", false],
      ]);
      expect(report.outcome).toBe(outcome);
      expect(report.blocked).toHaveLength(blockers);
      expect(report.report.unmeasured).toEqual(expect.arrayContaining([
        expect.objectContaining({ metric: "layers", reason: "import_not_literal" }),
        expect.objectContaining({ metric: "layers", reason: "architecture_transitive_not_checked" }),
        expect.objectContaining({ metric: "layers", reason: "architecture_aliases_not_checked" }),
      ]));
    }
    expect(calls).toEqual(["src/core/a.ts", "src/ui/view.tsx", "src/core/a.ts"]);
    const faulty = { call: (op: string, payload: unknown) => {
      if (op === "quality_measure_file") throw new Error("статический замер недоступен");
      return core.call(op, payload);
    } };
    const partial = await createQualityMeasure(bb, faulty).measure({
      repository, head, branch: "imperium/run", defaultBranch: "main", hostId: "test", copy: null, today: "2026-12-29",
    });
    if (!partial.ok) throw new Error(partial.error.message);
    const decision = decidePipelineQuality(core, { ...settings, mode: "no-regression" }, partial.value, []);
    expect(decision.outcome).toBe("fail");
    expect(decision.report.findings.filter(({ metric }) => metric === "layers")).toHaveLength(4);
    expect(decision.report.unmeasured).toContainEqual({ metric: "complexity", language: "typescript", files: 2, reason: "tool_error" });
  } finally {
    wasm.dispose();
    await host.experimental_dispose();
    box.close();
  }
});

it.each([
  ["без раздела", { schema_version: 1 }, "README.md", undefined],
  ["вне слоёв", policy, "README.md", undefined],
  ["шаблон вместо каталога", { schema_version: 1, layers: {
    ...policy.layers, layers: { ...policy.layers.layers, core: { directories: ["src/**"] } },
  } }, "README.md", "policy_invalid"],
] as const)("%s: проверка не запрашивает исходники и дерево", async (_name, file, path, reason) => {
  const calls: string[] = [];
  const bb = { hosts: { experimental_client: () => ({ call(method: string) {
    calls.push(method);
    return {
      ok: true, base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", policy: { kind: "missing" },
      changed: [{ path, previous: null, status: "M" }], imperiumPolicy: { kind: "text", text: JSON.stringify(file) },
    };
  } }) } } as unknown as QualityMeasureBb;
  const measured = await createQualityMeasure(bb, { call: () => { throw new Error("не вызывать ядро"); } }).measure({
    repository: "/проект", head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", branch: "imperium/run", defaultBranch: "main",
    hostId: "test", copy: null, today: "2026-12-29",
  });
  expect(measured).toMatchObject({ ok: true, value: { unmeasured: reason ? [
    { path: ".bb/imperium-quality.json", metric: "layers", language: "other", reason: "policy_invalid" },
  ] : [] } });
  expect(calls).toEqual(["qualitySnapshot"]);
});

type LayerFiles = Record<string, string>;

async function checkLayerRevision(
  initial: LayerFiles,
  edit: (write: (path: string, value: string) => void, move: (before: string, after: string) => Promise<unknown>) => Promise<void>,
) {
  const box = createSandbox();
  const host = experimental_createHostEntryHarness(entry);
  const wasm = createRustCore();
  try {
    await wasm.start();
    const repository = await box.repo("ревью слоёв");
    const write = (path: string, value: string) => {
      mkdirSync(dirname(join(repository, path)), { recursive: true });
      box.write(join(repository, path), value);
    };
    write(".bb/imperium-quality.json", JSON.stringify(policy));
    for (const [path, value] of Object.entries(initial)) write(path, value);
    await box.commit(repository, "доверенная база");
    await box.git(repository, "branch", "imperium/run");
    await box.git(repository, "switch", "-c", "candidate");
    await edit(write, (before, after) => box.git(repository, "mv", before, after));
    const head = await box.commit(repository, "сдача");
    const bb = { hosts: { experimental_client: () => ({ call(method: string, body: unknown) {
      return (host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>)(method, body);
    } }) } } as unknown as QualityMeasureBb;
    const core = { call: (op: string, payload: unknown) => wasm.call(op, payload as RustJson) };
    const result = await createQualityMeasure(bb, core).measure({
      repository, head, branch: "imperium/run", defaultBranch: "main", hostId: "test", copy: null, today: "2026-12-29",
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  } finally {
    wasm.dispose();
    await host.experimental_dispose();
    box.close();
  }
}

it("находит имена с другим регистром или нормализацией в дереве Git", async () => {
  const result = await checkLayerRevision({ "src/ui/apple.ts": "export const x = 1;", "src/ui/café.ts": "export const y = 2;" }, async (write) => {
    write("src/core/one.ts", 'import "../UI/apple";\nimport "../ui/cafe\u0301";\nimport "../UI";');
  });
  expect(result.layers?.head.map(({ line, target }) => [line, target])).toEqual([
    [1, "src/ui/apple.ts"], [2, "src/ui/café.ts"], [3, "src/ui"],
  ]);
});

it("подменяет расширения JavaScript только по правилам TypeScript", async () => {
  const result = await checkLayerRevision({
    "src/ui/item.ts": "export const x = 1;",
    "src/ui/item.mts": "export const y = 2;",
    "src/ui/apple.ts": "export const z = 3;",
    "src/ui/legacy.cts": "export const legacy = 4;",
    "src/ui/types.d.ts": "export const types: number;",
    "src/ui/route.config.ts": "export const route = 5;",
  }, async (write) => {
    write("src/core/one.ts", [
      'import "../ui/item.mjs";', 'import "../ui/apple.mjs";', 'import "../ui/legacy.cjs";',
      'import "../ui/types.js";', 'import "../ui/route.config";',
    ].join("\n"));
  });
  expect(result.layers?.head.map(({ line, target }) => [line, target])).toEqual([
    [1, "src/ui/item.mts"], [3, "src/ui/legacy.cts"], [4, "src/ui/types.d.ts"], [5, "src/ui/route.config.ts"],
  ]);
  expect(result.unmeasured).toContainEqual({ path: "src/core/one.ts", reason: "import_unresolved", metric: "layers", language: "other" });
});

it("точное имя имеет приоритет, а неоднозначное совпадение не выбирается", () => {
  const lookup = layerTree({ paths: ["src/ui/App.ts", "src/ui/app.ts"], directories: ["src", "src/ui"] });
  expect(lookup("src/core/one.ts", "../ui/app")).toBe("src/ui/app.ts");
  expect(lookup("src/core/one.ts", "../ui/APP")).toBeUndefined();
});

it("переименование цели импорта сохраняет прежний долг", async () => {
  const result = await checkLayerRevision({
    "src/ui/b.ts": "export const b = 1;", "src/core/a.ts": 'import "../ui/b";',
  }, async (write, move) => {
    await move("src/ui/b.ts", "src/ui/b2.ts");
    write("src/core/a.ts", 'import "../ui/b2";');
  });
  expect(result.layers?.head.map(({ target }) => target)).toEqual(["src/ui/b2.ts"]);
  expect(result.layers?.base.map(({ target }) => target)).toEqual(["src/ui/b2.ts"]);
});

it("измеряет 200 изменённых файлов и их базу настоящим Git", async () => {
  const files = Array.from({ length: 200 }, (_, i) => `src/core/card-${String(i).padStart(3, "0")}.ts`);
  const initial = Object.fromEntries(files.map((file) => [file, 'import "../ui/view";\nexport const value = 0;']));
  const result = await checkLayerRevision({ ...initial, "src/ui/view.ts": "export const y = 1;" }, async (write) => {
    for (const file of files) write(file, 'import "../ui/view";\nexport const value = 1;');
  });
  expect(result.files).toHaveLength(200);
  expect(result.layers?.files).toBe(200);
  expect(result.layers?.base).toHaveLength(200);
  expect(result.layers?.head).toHaveLength(200);
  expect(result.unmeasured.filter(({ reason }) => !reason.startsWith("architecture_"))).toEqual([]);
}, 60_000);

it.each([
  ["разрешает цели импортов в Git-дереве из 40 000 файлов", false, 1, [[1, "src/ui/exact.ts"], [2, "src/ui/Folder/apple.ts"]], []],
  ["сохраняет точную цель и объясняет предел при просмотре большого каталога", true, 0, [[1, "src/ui/exact.ts"]], ["import_targets_limit"]],
] as const)("%s", async (_name, inside, measured, findings, reasons) => {
  const box = createSandbox();
  const host = experimental_createHostEntryHarness(entry);
  const wasm = createRustCore();
  try {
    await wasm.start();
    const repository = await box.repo("большое дерево");
    const stored = async (args: string[], input: string) => {
      const result = await box.run(repository, args, {}, input);
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const blob = (text: string) => stored(["hash-object", "-w", "--stdin"], text);
    const tree = (entries: string[]) => stored(["mktree"], entries.join("\n") + "\n");
    const file = (id: string, name: string) => `100644 blob ${id}\t${name}`;
    const folder = (id: string, name: string) => `040000 tree ${id}\t${name}`;
    const filler = await blob("x");
    const junk = Array.from({ length: 39_996 }, (_, i) => file(filler, `${"long-name-".repeat(10)}${i}.txt`));
    const bulk = inside ? [] : [folder(await tree(junk), "bulk")];
    const settings = await tree([file(await blob(JSON.stringify(policy)), "imperium-quality.json")]);
    const nested = await tree([file(await blob("export const apple = 1;"), "apple.ts"), ...(inside ? junk : [])]);
    const ui = await tree([folder(nested, "Folder"), file(await blob("export const exact = 1;"), "exact.ts")]);
    const rootWith = async (text: string) => {
      const core = await tree([file(await blob(text), "card.ts")]);
      const src = await tree([folder(core, "core"), folder(ui, "ui")]);
      return tree([folder(src, "src"), ...bulk, folder(settings, ".bb")]);
    };
    const base = await box.git(repository, "commit-tree", await rootWith("export const value = 0;"), "-m", "база");
    await box.git(repository, "update-ref", "refs/heads/main", base);
    await box.git(repository, "branch", "imperium/run", "main");
    const snapshot = await rootWith('import "../ui/exact";\nimport "../UI/folder/APPLE";');
    const head = await box.git(repository, "commit-tree", snapshot, "-p", base, "-m", "сдача");
    const bb = { hosts: { experimental_client: () => ({ call(method: string, body: unknown) {
      return (host.experimental_call as unknown as (name: string, input: unknown) => Promise<unknown>)(method, body);
    } }) } } as unknown as QualityMeasureBb;
    const core = { call: (op: string, payload: unknown) => wasm.call(op, payload as RustJson) };
    const result = await createQualityMeasure(bb, core).measure({
      repository, head, branch: "imperium/run", defaultBranch: "main", hostId: "test", copy: null, today: "2026-12-29",
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.layers?.files).toBe(measured);
    expect(result.value.layers?.head.map(({ line, target }) => [line, target])).toEqual(findings);
    expect(result.value.unmeasured.map(({ reason }) => reason).filter((reason) => !reason.startsWith("architecture_"))).toEqual(reasons);
  } finally {
    wasm.dispose();
    await host.experimental_dispose();
    box.close();
  }
});

it("у файлов объявления доступны слои, размер и замер сложности", async () => {
  const result = await checkLayerRevision({}, async (write) => {
    write("src/core/api.d.ts", 'import type { X } from "node:fs";\nexport const x: X;\n');
  });
  expect(result.files[0]?.head).toEqual({ lines: 2, symbols: [] });
  expect(result.layers?.head.map(({ line, target, typeOnly }) => [line, target, typeOnly])).toEqual([[1, "node:fs", true]]);
});
