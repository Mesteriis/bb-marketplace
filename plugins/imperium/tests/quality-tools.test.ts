import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { createQualityMeasure, type QualityMeasureBb } from "../src/adapters/bb/quality-measure.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";

let s: Sandbox;
let host: ReturnType<typeof experimental_createHostEntryHarness>;
let programs: string;

beforeEach(() => {
  s = createSandbox();
  programs = process.env.PATH ?? "";
  mkdirSync(s.path("data"));
  host = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: s.path("data"), tempDir: s.path() } });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await host.experimental_dispose();
  s.close();
});

const call = (name: string, input: unknown): Promise<unknown> =>
  (host.experimental_call as unknown as (name: string, body: unknown) => Promise<unknown>)(name, input);
const source = (repository: string, path: string, text: string) => call("qualitySource", { repository, copy: null, path, text });

async function found(repository: string, base: string, head: string, copy: string | null) {
  const bb = { hosts: { experimental_client: () => ({ call }) } } as unknown as QualityMeasureBb;
  const core = { call: () => { throw Error("неожиданный вызов oxc"); } };
  const result = await createQualityMeasure(bb, core).measure({
    hostId: "test", repository, branch: "request", defaultBranch: "main", head, copy, today: "2026-12-27",
  });
  if (!result.ok) throw Error(JSON.stringify(result.error));
  expect(result.value.base).toBe(base);
  return result.value;
}

it("считает десять if, ветви switch и литерал функции без модуля и вне go.work и vendor", async () => {
  const repository = await s.repo("project");
  s.write(join(repository, "go.work"), "непрочитываемый workspace\n");
  mkdirSync(join(repository, "vendor"));
  const text = "package project\nfunc errors(err error) {\n" + "\tif err != nil {}\n".repeat(10) +
    "}\nfunc choices(x int) {\n\tswitch x {\n\tcase 1:\n\tcase 2:\n\tcase 3:\n\tdefault:\n\t}\n}\n" +
    "func nested() {\n\t_ = func() { if true {} }\n}\n";
  expect(await source(repository, "main.go", text)).toMatchObject({
    ok: true, complexity: { symbols: [
      { name: "errors", line: 2, endLine: 13, complexity: 11 },
      { name: "choices", line: 14, endLine: 21, complexity: 4 },
      { name: "nested", line: 22, endLine: 24, complexity: 2 },
    ] }, format: { formatted: false },
  });
  expect(readdirSync(repository).sort()).toEqual([".git", "go.work", "vendor"]);
}, 45_000);

it("считает узлы Python через ast и отказывает синтаксической ошибке целиком", async () => {
  const repository = await s.repo("python");
  const text = "class C:\n    async def work(self, xs):\n        if a and b and c:\n            pass\n" +
    "        elif d or e:\n            pass\n        match xs:\n            case [n]:\n                pass\n            case _:\n                pass\n" +
    "        return [v if v else 0 for v in xs if v]\n";
  expect(await source(repository, "impl.py", text)).toMatchObject({
    ok: true, complexity: { symbols: [{ name: "C.work", line: 2, endLine: 12, complexity: 10 }] },
  });
  expect(await source(repository, "impl.py", "def valid(): pass\n\0")).toMatchObject({
    ok: true, complexity: { reason: "parse_error" },
  });
});

it("пропускает относительный PATH и абсолютную программу из проекта", async () => {
  const repository = await s.repo("project");
  const witness = s.witness("fake-go");
  s.link(witness.script, join(repository, "go"));
  vi.stubEnv("PATH", [".", repository, "./bin"].join(delimiter));
  expect(await source(repository, "main.go", "package project\n")).toMatchObject({
    ok: true, complexity: { reason: "tool_missing" }, format: { reason: "tool_missing" },
  });
  expect(witness.ran()).toBe(false);
  vi.stubEnv("PATH", programs);
});

it("порт выдаёт факты форматирования обеих сторон и no_copy для go vet", async () => {
  const repository = await s.repo("project");
  s.write(join(repository, "legacy.go"), "package project\nfunc Old(){}\n");
  const base = await s.commit(repository, "база");
  await s.git(repository, "branch", "request");
  s.write(join(repository, "legacy.go"), "package project\nfunc Old(){println(1)}\n");
  s.write(join(repository, "new.go"), "package project\nfunc Now(){println(2)}\n");
  const head = await s.commit(repository, "кандидат");
  const measure = await found(repository, base, head, null);
  expect(measure.govet).toBeUndefined();
  expect(measure.files).toMatchObject([
    { path: "legacy.go", base: { gofmt: false }, head: { gofmt: false, symbols: [{ name: "Old", line: 2, endLine: 2, complexity: 1 }] } },
    { path: "new.go", base: null, head: { gofmt: false, symbols: [{ name: "Now", line: 2, endLine: 2, complexity: 1 }] } },
  ]);
  expect(measure.unmeasured).toEqual([
    { path: "legacy.go", language: "go", metric: "govet", reason: "no_copy" },
    { path: "new.go", language: "go", metric: "govet", reason: "no_copy" },
  ]);
}, 65_000);

it("go vet отмечает только добавленные строки в связанной копии и не меняет модуль", async () => {
  const repository = await s.repo("project");
  s.write(join(repository, "go.mod"), "module example.invalid/fixture\n\ngo 1.18\n");
  const baseline = 'package project\n\nimport "fmt"\n\nfunc old() { fmt.Printf("%d", "old") }\n';
  s.write(join(repository, "main.go"), baseline);
  const base = await s.commit(repository, "база");
  await s.git(repository, "branch", "request");
  s.write(join(repository, "main.go"), baseline + '\nfunc fresh() { fmt.Printf("%d", "new") }\n');
  const head = await s.commit(repository, "кандидат");
  const copy = s.path("candidate-copy");
  await s.git(repository, "worktree", "add", "--detach", copy, head);
  for (const folder of [".serena", ".zed"]) mkdirSync(join(copy, folder));
  s.write(join(copy, ".serena/project.yml"), "project_name: fixture\n");
  s.write(join(copy, ".zed/debug.json"), "[]\n");
  const measure = await found(repository, base, head, copy);
  expect(measure.govet).toMatchObject([{ path: "main.go", line: 7, message: expect.stringContaining("%d") }]);
  expect(measure.unmeasured.filter(({ metric }) => metric === "govet")).toEqual([]);
  expect(s.read(join(copy, "go.mod"))).toBe("module example.invalid/fixture\n\ngo 1.18\n");
  expect(s.exists(join(copy, "go.sum"))).toBe(false);
  expect(s.exists(join(copy, "go-cache"))).toBe(false);
  expect((await s.git(copy, "status", "--porcelain")).trim().split("\n")).toEqual(["?? .serena/", "?? .zed/"]);
  s.write(join(copy, "main.go"), baseline);
  const dirty = await found(repository, base, head, copy);
  expect(dirty.govet).toBeUndefined();
  expect(dirty.unmeasured).toContainEqual({ path: "main.go", language: "go", metric: "govet", reason: "no_copy" });
}, 90_000);

it("без зависимости в кэше go vet выдаёт пробел, а парсер сохраняет символы", async () => {
  const repository = await s.repo("project");
  s.write(join(repository, "go.mod"), "module example.invalid/fixture\n\ngo 1.18\n\nrequire example.invalid/missing v0.0.1\n");
  const base = await s.commit(repository, "база");
  await s.git(repository, "branch", "request");
  s.write(join(repository, "main.go"), 'package project\n\nimport _ "example.invalid/missing"\n\nfunc f() {}\n');
  const head = await s.commit(repository, "кандидат");
  const copy = s.path("candidate-copy");
  await s.git(repository, "worktree", "add", "--detach", copy, head);
  const cache = s.path("empty-mod-cache");
  mkdirSync(cache);
  vi.stubEnv("GOMODCACHE", cache);
  const result = await found(repository, base, head, copy);
  expect(result.govet).toBeUndefined();
  expect(result.files).toMatchObject([{ path: "main.go", head: { symbols: [{ name: "f", line: 5, endLine: 5, complexity: 1 }] } }]);
  expect(result.unmeasured).toContainEqual({ path: "main.go", language: "go", metric: "govet", reason: "deps_missing" });
  expect(s.exists(join(copy, "go.sum"))).toBe(false);
}, 65_000);

it("игнорирует настройки Go пользователя и запускает только пакетный разборщик с изолированным кэшем", async () => {
  const repository = await s.repo("project");
  const bin = s.path("safe-bin");
  const marker = s.path("go-env-ok");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin);
  vi.stubEnv("GOFLAGS", "-toolexec=из-проекта");
  vi.stubEnv("GOENV", join(repository, "go.env"));
  vi.stubEnv("GOPROXY", "https://example.invalid/");
  vi.stubEnv("GOTOOLCHAIN", "go9.99.99");
  s.write(join(bin, "go"), `#!/bin/sh
[ "$GOTOOLCHAIN" = local ] && [ "$GOPROXY" = off ] && [ "$GOENV" = off ] && [ "$GOWORK" = off ] || exit 1
[ "$GOSUMDB" = off ] && [ "$GOVCS" = "*:off" ] && [ "$CGO_ENABLED" = 0 ] || exit 1
[ "$GOFLAGS" = "-mod=readonly" ] && [ "$GOCACHE" = "${s.path("data", "quality-ast-cache")}" ] || exit 1
[ "$PWD" != "${repository}" ] && [ "$1" = run ] || exit 1
printf OK > "${marker}"
printf '[]'
`, 0o755);
  expect(await source(repository, "main.go", "package project\n")).toMatchObject({
    ok: true, complexity: { symbols: [] }, format: { reason: "tool_missing" },
  });
  expect(s.read(marker)).toBe("OK");
});

it("go vet использует vendor и не исполняет init проекта", async () => {
  const repository = await s.repo("vendor-project");
  mkdirSync(join(repository, "vendor/example.invalid/helper"), { recursive: true });
  s.write(join(repository, "go.mod"), "module example.invalid/fixture\n\ngo 1.18\n\nrequire example.invalid/helper v0.0.1\n");
  s.write(join(repository, "go.work"), "непрочитываемый workspace\n");
  s.write(join(repository, "vendor/modules.txt"), "# example.invalid/helper v0.0.1\n## explicit; go 1.18\nexample.invalid/helper\n");
  s.write(join(repository, "vendor/example.invalid/helper/answer.go"), "package helper\nfunc Value() int { return 7 }\n");
  const base = await s.commit(repository, "база");
  await s.git(repository, "branch", "request");
  s.write(join(repository, "main.go"), 'package project\n\nimport "example.invalid/helper"\n\nfunc init() { panic("проект запущен") }\n\nfunc answer() int { return helper.Value() }\n');
  const head = await s.commit(repository, "кандидат");
  const copy = s.path("candidate-copy");
  await s.git(repository, "worktree", "add", "--detach", copy, head);
  const measure = await found(repository, base, head, copy);
  expect(measure.govet).toEqual([]);
  expect(measure.unmeasured).toEqual([]);
  expect(s.exists(join(copy, "go.sum"))).toBe(false);
  expect(await s.git(copy, "status", "--porcelain")).toBe("");
}, 65_000);

async function namespaceAvailable(): Promise<boolean> {
  if (process.platform === "darwin") return true;
  if (process.platform !== "linux") return false;
  try {
    await experimental_execHostFile("/usr/bin/unshare", ["--user", "--map-current-user", "--net", "--", "/bin/true"], {
      cwd: s.path(), env: {}, timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

it("находит Go и gofmt через shim вне проекта, помнит разрешение и проверяет файл заново", async () => {
  const repository = await s.repo("shim-project");
  const shims = s.path("mise", "shims");
  const home = s.path("go-runtime");
  mkdirSync(shims, { recursive: true });
  mkdirSync(join(home, "bin"), { recursive: true });
  s.write(join(repository, ".tool-versions"), "go 9.99.99\n");
  s.write(join(repository, "mise.toml"), "[tools]\ngo = '9.99.99'\n");
  s.write(join(shims, "go"), `#!/bin/sh
[ "$#" = 2 ] && [ "$1" = env ] && [ "$2" = GOROOT ] || exit 1
[ "$PWD" != "${repository}" ] && [ ! -e .tool-versions ] && [ ! -e mise.toml ] || exit 1
[ "$GOPROXY" = off ] && [ "$GOTOOLCHAIN" = local ] && [ "$MISE_AUTO_INSTALL" = 0 ] || exit 1
printf '%s\\n' "${home}"
`, 0o755);
  s.write(join(home, "bin", "go"), `#!/bin/sh
[ "$1" = run ] || exit 1
printf '[{"name":"fromGo","line":2,"endLine":2,"complexity":1}]'
`, 0o755);
  s.write(join(home, "bin", "gofmt"), "#!/bin/sh\n[ \"$1\" = -l ]\n", 0o755);
  vi.stubEnv("PATH", shims);
  if (!(await namespaceAvailable())) {
    expect(await source(repository, "main.go", "package project\n")).toMatchObject({
      ok: true, complexity: { reason: "tool_missing" }, format: { reason: "tool_missing" },
    });
    return;
  }
  const measured = {
    ok: true, complexity: { symbols: [{ name: "fromGo", line: 2, endLine: 2, complexity: 1 }] },
    format: { formatted: true },
  };
  expect(await source(repository, "main.go", "package project\nfunc fromGo(){}\n")).toEqual(measured);
  s.remove(join(shims, "go"));
  expect(await source(repository, "main.go", "package project\nfunc fromGo(){}\n")).toEqual(measured);
  s.remove(join(home, "bin", "go"));
  expect(await source(repository, "main.go", "package project\n")).toMatchObject({
    ok: true, complexity: { reason: "tool_missing" }, format: { reason: "tool_missing" },
  });
});

it("выбирает прямой Python раньше shim, а из shim принимает только настоящий интерпретатор", async () => {
  const repository = await s.repo("python-shim-project");
  const shims = s.path("pyenv", "shims");
  const bin = s.path("python-runtime", "bin");
  mkdirSync(shims, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const probed = s.path("resolved-python");
  s.write(join(repository, ".python-version"), "9.99\n");
  const placed = (name: string) => `#!/bin/sh
[ "$1" = -I ] && [ "$2" = -B ] || exit 1
printf '[{"name":"${name}","line":1,"endLine":1,"complexity":1}]'
`;
  s.write(join(bin, "python3"), placed("direct"), 0o755);
  s.write(probed, placed("measured"), 0o755);
  s.write(join(shims, "python3"), `#!/bin/sh
[ "$1" = -I ] && [ "$2" = -c ] && [ ! -e .python-version ] || exit 1
printf '%s\\n' "${probed}"
`, 0o755);
  vi.stubEnv("PATH", [shims, bin].join(delimiter));
  expect(await source(repository, "x.py", "def f(): pass\n")).toMatchObject({
    ok: true, complexity: { symbols: [{ name: "direct" }] },
  });
  vi.stubEnv("PATH", shims);
  if (!(await namespaceAvailable())) {
    expect(await source(repository, "x.py", "def f(): pass\n")).toEqual({ ok: true, complexity: { reason: "tool_missing" } });
    return;
  }
  expect(await source(repository, "x.py", "def f(): pass\n")).toMatchObject({
    ok: true, complexity: { symbols: [{ name: "measured" }] },
  });
  s.remove(probed);
  const witness = s.witness("project-python");
  s.link(witness.script, join(repository, "python3"));
  s.write(join(shims, "python3"), `#!/bin/sh\nprintf '%s\\n' "${join(repository, "python3")}"\n`, 0o755);
  expect(await source(repository, "x.py", "def f(): pass\n")).toEqual({ ok: true, complexity: { reason: "tool_missing" } });
  expect(witness.ran()).toBe(false);
});

it("передаёт отказ Python по версии отдельно от ошибки разбора", async () => {
  const repository = await s.repo("legacy-python");
  const bin = s.path("safe-bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin);
  s.write(join(bin, "python3"), '#!/bin/sh\n[ "$1" = -I ] || exit 1\nexit 3\n', 0o755);
  expect(await source(repository, "main.py", "match x:\n    case _:\n        pass\n")).toEqual({
    ok: true, complexity: { reason: "tool_version" },
  });
});

async function vetFixture(goMod: string, files: Readonly<Record<string, string>>, worktreeConfig = false) {
  const repository = await s.repo("vet-review");
  s.write(join(repository, "go.mod"), goMod);
  const base = await s.commit(repository, "база");
  for (const [path, text] of Object.entries(files)) s.write(join(repository, path), text);
  const head = await s.commit(repository, "кандидат");
  if (worktreeConfig) await s.git(repository, "config", "extensions.worktreeConfig", "true");
  const copy = s.path("candidate-copy");
  await s.git(repository, "worktree", "add", "--detach", copy, head);
  return { repository, base, head, copy, files: Object.keys(files).map((path) => ({ path, previous: null, added: true })) };
}

const reviewGoMod = "module example.invalid/fixture\n\ngo 1.18\n";

it("ревью: связанные настройки Git проверяются до замера", async () => {
  const input = await vetFixture(reviewGoMod, { "main.go": "package fixture\n\nfunc f() {}\n" }, true);
  await s.git(input.copy, "config", "--worktree", "alias.review", "status");
  expect(await call("qualityVet", input)).toEqual({ ok: true, gaps: [{ path: "main.go", reason: "no_copy" }] });
}, 45_000);

it("ревью: Go vet в смешанном пакете считает только файлы текущей сборки", async () => {
  const input = await vetFixture(reviewGoMod, {
    "main.go": "package fixture\n\nfunc f() {}\n",
    "window.go": "//go:build windows\n\npackage fixture\n\nfunc w() {}\n",
  });
  expect(await call("qualityVet", input)).toEqual({ ok: true, findings: [], gaps: [{ path: "window.go", reason: "excluded" }] });
}, 45_000);

it("файлы, которые Go не видит по имени, не выдаются за измеренные", async () => {
  const input = await vetFixture(reviewGoMod, {
    "main.go": "package fixture\n\nfunc f() {}\n", "_y.go": "package fixture\n", ".y.go": "package fixture\n",
  });
  const answer = await call("qualityVet", input) as { gaps: { path: string }[] };
  expect({ ...answer, gaps: answer.gaps.map(({ path }) => path).sort() }).toEqual({ ok: true, findings: [], gaps: [".y.go", "_y.go"] });
}, 45_000);

it("ревью: исключённый из сборки единственный файл не выдаётся за успех", async () => {
  const input = await vetFixture(reviewGoMod, { "window.go": "//go:build windows\n\npackage fixture\n" });
  expect(await call("qualityVet", input)).toEqual({ ok: true, gaps: [{ path: "window.go", reason: "excluded" }] });
}, 45_000);

it("ревью: предупреждение Go перед кодом помощника не скрывает ошибку разбора", async () => {
  const repository = await s.repo("parser-review");
  const bin = s.path("safe-bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin);
  s.write(join(bin, "go"), '#!/bin/sh\nprintf "go: warning: ignoring go.mod in system temp root\\nexit status 2\\n" >&2\nexit 1\n', 0o755);
  s.write(join(bin, "gofmt"), "#!/bin/sh\n[ \"$1\" = -l ]\n", 0o755);
  expect(await source(repository, "main.go", "package fixture\nfunc broken(")).toEqual({
    ok: true, complexity: { reason: "parse_error" }, format: { formatted: true },
  });
});

it("ревью: истечение срока shim отдельно от отсутствия инструмента", async () => {
  const repository = await s.repo("shim-timeout");
  const shims = s.path("manager", "shims");
  mkdirSync(shims, { recursive: true });
  vi.stubEnv("PATH", shims);
  s.write(join(shims, "go"), "#!/bin/sh\nexec /bin/sleep 8\n", 0o755);
  const reason = await namespaceAvailable() ? "timeout" : "tool_missing";
  expect(await source(repository, "main.go", "package fixture\n")).toEqual({
    ok: true, complexity: { reason }, format: { reason },
  });
}, 15_000);

it.each([
  ["module example.invalid/fixture\n\ngo 1.99.0\n", "package fixture\n\nfunc f() {}\n", "tool_version"],
  ["module example.invalid/fixture\n\ngo bad\n", "package fixture\n\nfunc f() {}\n", "parse_error"],
  [reviewGoMod, "package fixture\n\nfunc f(\n", "parse_error"],
])("ревью: отличает отказ Go vet от недостающих зависимостей — %s %s", async (goMod, text, reason) => {
  const input = await vetFixture(goMod, { "main.go": text });
  expect(await call("qualityVet", input)).toEqual({ ok: true, gaps: [{ path: "main.go", reason }] });
}, 45_000);

it("ревью: отдельно скопированный host.js измеряет Go, gofmt и Python без каталога assets", async () => {
  const repository = await s.repo("bundled");
  const staged = s.path("bundle", "host.js");
  const isolated = s.path("installed");
  mkdirSync(isolated);
  const deployed = join(isolated, "host.js");
  const require = createRequire(import.meta.url);
  await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)), entryPoints: ["host.ts"],
    bundle: true, outfile: staged, platform: "node", format: "esm",
    plugins: [{ name: "test-host-sdk", setup(plugin) {
      plugin.onResolve({ filter: /^@get-bb\/plugin-sdk\// }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    } }],
  });
  copyFileSync(staged, deployed);
  expect(readdirSync(isolated)).toEqual(["host.js"]);
  const bundle = await import(/* @vite-ignore */ pathToFileURL(deployed).href);
  const installed = experimental_createHostEntryHarness(bundle.default, { experimental_paths: { dataDir: s.path("data"), tempDir: s.path() } });
  try {
    expect(await installed.experimental_call("qualitySource", {
      repository, copy: null, path: "a.go", text: "package p\n\nfunc Go(x bool) bool {\n\tif x {\n\t\treturn x\n\t}\n\treturn false\n}\n",
    })).toEqual({ ok: true, complexity: { symbols: [{ name: "Go", line: 3, endLine: 8, complexity: 2 }] }, format: { formatted: true } });
    expect(await installed.experimental_call("qualitySource", {
      repository, copy: null, path: "a.py", text: "def f(x):\n    return 1 if x else 0\n",
    })).toEqual({ ok: true, complexity: { symbols: [{ name: "f", line: 1, endLine: 2, complexity: 2 }] } });
  } finally {
    await installed.experimental_dispose();
  }
}, 45_000);

it("ревью: отсутствие Go не отменяет доступное форматирование gofmt", async () => {
  const repository = await s.repo("formatter-only");
  const bin = s.path("safe-bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin);
  s.write(join(bin, "gofmt"), "#!/bin/sh\n[ \"$1\" = -l ] && printf '<standard input>\\n'\n", 0o755);
  expect(await source(repository, "main.go", "package fixture\nfunc f(){}\n")).toEqual({
    ok: true, complexity: { reason: "tool_missing" }, format: { formatted: false },
  });
});
