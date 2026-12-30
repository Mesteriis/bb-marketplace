// S-05 (ревью T509): параллельные процессы тестов собирают wasm в один каталог — гонка (ENOENT при чтении артефакта).
// Проверка: четыре процесса одновременно и по 12 раз подряд строят и читают один и тот же вариант; все обязаны получить один и тот же
// артефакт без ошибок. Размер стека — случайный для прогона, поэтому каталог сборки каждый раз новый.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRawHost } from "../support/rust-artifact.ts";

const run = promisify(execFile);
const child = join(dirname(fileURLToPath(import.meta.url)), "../support/rust-artifact-child.ts");

describe("сборка артефакта для тестов: параллельные процессы", () => {
  it("4 процесса одновременно: одна сборка, один sha256, ни одного сбоя чтения", async () => {
    const stackSize = 65_536 + 16 * Math.floor(Math.random() * 100_000);
    const journal = join(tmpdir(), `imperium-core-builds-${process.pid}-${stackSize}.log`);
    const env = { ...process.env, IMPERIUM_CORE_BUILD_LOG: journal };
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => run(process.execPath, [child, String(stackSize), "12"], { env, maxBuffer: 1 << 20 })));
    const failures = results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason).slice(0, 400));
    expect(failures).toEqual([]);
    const outputs = results.map((r) => JSON.parse((r as PromiseFulfilledResult<{ stdout: string }>).value.stdout) as { sha256: string; size: number; same: boolean });
    expect(new Set(outputs.map((o) => o.sha256)).size).toBe(1);
    expect(outputs.every((o) => o.same && o.size > 1000)).toBe(true);
    const builds = readFileSync(journal, "utf8").trim().split("\n");
    rmSync(journal, { force: true });
    expect(builds).toHaveLength(1);
    // Предел — с запасом: одна сборка с нуля измерена в 42–158 с при load до 100, остальные процессы её ждут.
  }, 900_000);
});

// T1227: настоящий вложенный Vitest этого плагина на пустом кэше, cargo — подставной (сборка мгновенная), журнал считает сборки.
const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPILER = "error[E0308]: подставная ошибка компиляции";
const FAILING = `#!/bin/sh\necho '${COMPILER}' >&2\nexit 101\n`;
const WORKING = `#!/bin/sh
out="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release"
mkdir -p "$out"
printf '\\000asm\\001\\000\\000\\000' > "$out/imperium_bridge.wasm"
`;
/** Падает только на сборке с возможностью `test-ops`, остальное собирает. */
const BROKEN_TEST_OPS = WORKING.replace("#!/bin/sh\n", `#!/bin/sh\ncase "$*" in *test-ops*) echo '${COMPILER}' >&2; exit 101;; esac\n`);
const ALL_KEYS = ["{}", '{"testOps":true}', '{"stackSize":262144}'];
const NO_RUST = "src/core/i18n/i18n.test.ts";
const TEN_FILES = ["embed-smoke", "codec-parity", "codec-corpus", "exec-parity", "forecast-task", "quality-parity",
  "quality-remark", "quality-i18n", "quality-performance-parity", "task-graph-concurrency"].map((name) => `tests/rust/${name}.test.ts`);

describe("предсборка в запуске Vitest", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "prebuild-"));
    mkdirSync(join(dir, "tmp"));
    mkdirSync(join(dir, "bin"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const builds = (): string[] => (existsSync(join(dir, "journal")) ? readFileSync(join(dir, "journal"), "utf8").trim().split("\n") : []);
  const keys = (): string[] => builds().map((line) => line.split(" ")[1]!);

  /** Опубликованные артефакты во временном каталоге вложенного запуска. */
  const published = (): string[] => readdirSync(join(dir, "tmp")).filter((name) => /^imperium-core-[0-9a-f]{16}$/.test(name));

  async function vitest(cargo: string, files: string[], temp = join(dir, "tmp")): Promise<{ code: number; out: string }> {
    writeFileSync(join(dir, "bin", "cargo"), cargo);
    chmodSync(join(dir, "bin", "cargo"), 0o755);
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: temp, PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      IMPERIUM_CORE_BUILD_LOG: join(dir, "journal"), NO_COLOR: "1" };
    for (const name of Object.keys(env)) if (name.startsWith("VITEST") || name === "IMPERIUM_CORE_BUILD_RUN") delete env[name];
    try {
      const done = await run(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=3", ...files], { cwd: pluginRoot, env, maxBuffer: 1 << 26 });
      return { code: 0, out: done.stdout + done.stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, out: failed.stdout + failed.stderr };
    }
  }

  it("файл без артефакта на пустом кэше: ни одной сборки", async () => {
    expect((await vitest(WORKING, [NO_RUST])).code).toBe(0);
    expect(builds()).toEqual([]);
  }, 300_000);

  it("файл берёт артефакт через другой модуль (rules.test → rust-graph): до тестов по одной сборке на вариант", async () => {
    await vitest(WORKING, ["src/core/domain/rules.test.ts"]);
    expect(keys()).toEqual(ALL_KEYS);
  }, 300_000);

  it("ошибка компиляции: десять файлов — по одной сборке на ключ с текстом и вариантом; следующий запуск собирает снова", async () => {
    const red = await vitest(FAILING, TEN_FILES);
    expect(red.code).toBe(1);
    expect(red.out).toContain(COMPILER);
    for (const key of ALL_KEYS) expect(red.out).toContain(`(вариант ${key})`);
    expect(keys()).toEqual(ALL_KEYS);
    await vitest(WORKING, ["tests/rust/exec-parity.test.ts"]);
    expect(keys().slice(3)).toEqual(ALL_KEYS);
  }, 600_000);

  it("ошибка только под test-ops: поставляемый и стековый варианты собраны, по одной сборке на ключ", async () => {
    const red = await vitest(BROKEN_TEST_OPS, ["tests/rust/embed-smoke.test.ts", "tests/rust/codec-parity.test.ts"]);
    expect(red.out).toContain('(вариант {"testOps":true})');
    expect(red.out).not.toContain('(вариант {"stackSize":262144})');
    expect(keys()).toEqual(ALL_KEYS);
    expect(published()).toHaveLength(2);
  }, 600_000);

  it("несуществующий TMPDIR не роняет запуск без Rust: каталог создаётся", async () => {
    const missing = join(dir, "нет", "tmp");
    const result = await vitest(WORKING, [NO_RUST], missing);
    expect(result.code).toBe(0);
    expect(existsSync(missing)).toBe(true);
  }, 300_000);

  it("следующий запуск убирает каталог убитой сборки, даже если сам артефакт не нужен", async () => {
    const gone = execFile(process.execPath, ["-e", ""]);
    await new Promise((resolve) => gone.on("close", resolve));
    const orphan = join(dir, "tmp", `imperium-core-0123456789abcdef.build-${gone.pid}-0a1b2c3d`);
    mkdirSync(join(orphan, "target"), { recursive: true });
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(orphan, old, old);
    expect((await vitest(WORKING, [NO_RUST])).code).toBe(0);
    expect(existsSync(orphan)).toBe(false);
  }, 300_000);
});

// T758-04 (PR-04): холодная серия на отдельном пустом корне публикации, общий чужой target, сбой и задержка до публикации.
interface ChildOutput { sha256: string; size: number; same: boolean; reads: number; path: string }
const PUBLISHED = /^imperium-core-[0-9a-f]{16}$/;

/** Окружение независимого запуска: свой корень публикации, свой журнал, без памяти неудач родительского запуска. */
function isolated(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root, IMPERIUM_CORE_BUILD_LOG: join(root, "journal"), ...extra };
  delete env.IMPERIUM_CORE_BUILD_RUN;
  return env;
}

async function read(env: NodeJS.ProcessEnv, variant: string, rounds = 1): Promise<ChildOutput> {
  const done = await run(process.execPath, [child, variant, String(rounds)], { env, maxBuffer: 1 << 20 });
  return JSON.parse(done.stdout) as ChildOutput;
}

/** Настоящие сборки — только в `check:rust`; в обычном наборе протокол публикации идёт на подставном cargo. */
const REAL = process.env.IMPERIUM_REAL_COLD === "1";

/** Окружение независимого запуска с подставным cargo в собственном каталоге корня. */
function fakeCargo(root: string, script: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "cargo"), script);
  chmodSync(join(root, "bin", "cargo"), 0o755);
  return isolated(root, { PATH: `${join(root, "bin")}:${process.env.PATH}`, ...extra });
}

const series = (root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => (REAL ? isolated(root, extra) : fakeCargo(root, WORKING, extra));

const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
const sha256Of = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

describe("холодная серия поставляемого варианта (T758-04)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cold-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("серия %i: 4 процесса × 12 чтений, одна сборка, один sha256", async () => {
    const outputs = await Promise.all(Array.from({ length: 4 }, () => read(series(root), "default", 12)));
    expect(outputs.map((o) => o.reads)).toEqual([12, 12, 12, 12]);
    expect(outputs.every((o) => o.same)).toBe(true);
    expect(new Set(outputs.map((o) => o.sha256)).size).toBe(1);
    expect(sha256Of(outputs[0]!.path)).toBe(outputs[0]!.sha256);
    expect(readdirSync(root).filter((name) => PUBLISHED.test(name))).toHaveLength(1);
    expect(lines(join(root, "journal"))).toHaveLength(1);
  }, 900_000);

  it("общий CARGO_TARGET_DIR и разные ключи разом: тестовой операции в обычном модуле нет, общий каталог не тронут", async () => {
    const shared = join(root, "shared-target");
    const env = series(root, { CARGO_TARGET_DIR: shared });
    const [plain, ops] = await Promise.all([read(env, "default"), read(env, "testops")]);
    const ask = async (built: ChildOutput): Promise<string> => {
      const host = await loadRawHost(readFileSync(built.path));
      return new TextDecoder().decode(host.call(new TextEncoder().encode('{"abi":1,"schema":1,"op":"test_big","payload":{"bytes":1}}')).output);
    };
    if (REAL) {
      expect(await ask(plain!)).toContain('"code":"unsupported_op"');
      expect(await ask(ops!)).toContain('"ok":true');
    }
    expect(plain!.path).not.toBe(ops!.path);
    expect(existsSync(shared)).toBe(false);
  }, 900_000);
});

describe("публикация артефакта: сбой, задержка и подмена (T758-04)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "publish-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const withCargo = (script: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => fakeCargo(root, script, extra);
  const artifacts = (): string[] => readdirSync(root).filter((name) => name.startsWith("imperium-core-") && !/\.(lock|failed)$/.test(name));

  it("cargo записал модуль и упал: частичных публикаций 0, следующий независимый запуск успешен", async () => {
    await expect(read(withCargo(`${WORKING}exit 101\n`), "default")).rejects.toThrow(/Не собрался imperium-bridge/);
    expect(artifacts()).toEqual([]);
    expect((await read(withCargo(WORKING), "default")).size).toBe(8);
    expect(artifacts()).toHaveLength(1);
  }, 300_000);

  it("задержка между завершением cargo и чтением: соседняя сборка другого ключа не мешает, ждущие получают то же", async () => {
    const env = withCargo(WORKING, { IMPERIUM_CORE_READ_DELAY_MS: "4000", CARGO_TARGET_DIR: join(root, "shared-target") });
    const started = Date.now();
    const outputs = await Promise.all([read(env, "default"), read(env, "default"), read(env, "testops")]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4000);
    expect(outputs.map((o) => o.size)).toEqual([8, 8, 8]);
    expect(lines(join(root, "journal"))).toHaveLength(2);
  }, 300_000);

  it("опубликованный модуль не совпал с сохранённой суммой: чтение отказывает", async () => {
    const env = withCargo(WORKING);
    const built = await read(env, "default");
    writeFileSync(built.path, "подмена");
    await expect(read(env, "default")).rejects.toThrow(/не совпадает с сохранённой суммой/);
  }, 300_000);
});
