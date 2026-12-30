// Сборка Rust-ядра в WebAssembly для тестов (PR-01). Артефакт кладётся во ВРЕМЕННЫЙ каталог, не в `native/`:
// поставляемый артефакт собирает и коммитит только интегратор (PR-04). Без сети: `--locked --offline`.
// Нет цели `wasm32-unknown-unknown` или cargo — тест падает с понятным текстом (не пропускается).
//
// Параллельные процессы тестов (S-05, ревью T509): у каждого процесса СВОЙ каталог сборки (`CARGO_TARGET_DIR`), а готовый
// артефакт публикуется в общий каталог, адресуемый содержимым (хэш исходников Rust, версия rustc, флаги), одной атомарной
// операцией `rename` целого каталога. Читатели видят только завершённый неизменяемый каталог; два процесса, собравших
// одно и то же, дают одинаковые байты — проигравший в гонке `rename` использует каталог победителя и убирает свой.
//
// Сборка с нуля с зависимостями занимает минуты (QA T1207), поэтому на один ключ идёт не больше одной сборки: остальные
// процессы ждут готовый артефакт (`build-lock.ts`), а постоянные варианты собираются до рабочих процессов
// (`rust-artifact-setup.ts`). Ошибка сборки помнится в пределах запуска на ключ варианта: код только под `test-ops` не
// должен красить варианты, которые из тех же исходников собираются.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOnce, scratchDirs, sleepSync } from "./build-lock.ts";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RUST_ROOT = join(PLUGIN_ROOT, "rust");

export interface BuiltCore {
  /** Каталог в виде `native/`: `imperium-core.wasm`, `.sha256`, `BUILD-INFO.json`. Неизменяемый после публикации. */
  readonly dir: string;
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly coreVersion: string;
}

export interface BuildOptions {
  /** Добавляет операции `test_panic`, `test_big`, `test_bad_int` (только для тестов границы; в поставку не входят). */
  testOps?: boolean;
  /** Размер стека wasm, байт (`-zstack-size`). */
  stackSize?: number;
  /** Не использовать кэш процесса (проверка гонок). */
  fresh?: boolean;
}

const cache = new Map<string, BuiltCore>();

// Одна сборка с нуля измерена в 42–158 с при load до 100: предел ожидания — с шестикратным запасом.
const BUILD_WAIT_MS = 15 * 60_000;
const BUILD_POLL_MS = 500;
/** Запуск задаёт предсборка Vitest (`rust-artifact-setup.ts`); вне Vitest запуск — сам процесс. */
const OWN_RUN = `${process.pid}-${Date.now()}`;

/** Файлы, влияющие на результат сборки cdylib: манифесты, lock и исходники `src/`. */
function buildInputs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name === "target" || name === "fixtures" || name === "tests" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) buildInputs(full, out);
    else if (/^(Cargo\.toml|Cargo\.lock|rust-toolchain\.toml)$/.test(name) || (full.includes(`${sep}src${sep}`) && name.endsWith(".rs"))) out.push(full);
  }
  return out;
}

function sourceDigest(): string {
  const hash = createHash("sha256");
  for (const file of buildInputs(RUST_ROOT)) hash.update(relative(RUST_ROOT, file)).update("\0").update(readFileSync(file)).update("\0");
  return hash.digest("hex");
}

const run = (command: string, args: string[], env?: NodeJS.ProcessEnv, cwd?: string): string =>
  execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function workspaceVersion(): string {
  const cargoToml = readFileSync(join(RUST_ROOT, "Cargo.toml"), "utf8");
  const version = /\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/s.exec(cargoToml)?.[1];
  if (version === undefined) throw new Error("В rust/Cargo.toml не найден workspace.package.version");
  return version;
}

function readPublished(dir: string, coreVersion: string): BuiltCore {
  const path = join(dir, "imperium-core.wasm");
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (readFileSync(`${path}.sha256`, "utf8") !== `${sha256}  imperium-core.wasm\n`) {
    throw new Error(`Опубликованный артефакт не совпадает с сохранённой суммой, удалите каталог ${dir}`);
  }
  return { dir, path, bytes: new Uint8Array(bytes), sha256, coreVersion };
}

/** Сборка в собственном каталоге процесса и атомарная публикация. Возвращает каталог (свой или победителя гонки). */
function buildAndPublish(published: string, options: BuildOptions, sysroot: string, coreVersion: string): void {
  const { work, staging } = scratchDirs(published);
  const target = join(work, "target");
  mkdirSync(staging, { recursive: true });
  // Второй ремап — sysroot: иначе в модуль попадают пути /Users/…/.rustup/… и sha256 зависит от машины (S-01).
  // Третий — исходники реестра: то же для путей из сообщений внешних зависимостей (ADR-0013 §2).
  // Относительный CARGO_HOME Cargo разрешает от рабочего каталога сборки, то есть от rust/.
  const registry = join(resolve(RUST_ROOT, process.env.CARGO_HOME ?? join(homedir(), ".cargo")), "registry", "src");
  const rustflags = [`--remap-path-prefix=${RUST_ROOT}=/src`, `--remap-path-prefix=${sysroot}=/rustc-sysroot`, `--remap-path-prefix=${registry}=/cargo-registry`, ...(options.stackSize === undefined ? [] : ["-C", `link-arg=-zstack-size=${options.stackSize}`])].join(" ");
  const args = ["build", "--locked", "--offline", "--release", "--target", "wasm32-unknown-unknown", "-p", "imperium-bridge", ...(options.testOps === true ? ["--features", "test-ops"] : [])];
  // Журнал запусков: по нему проверяется «не больше одной сборки на ключ».
  if (process.env.IMPERIUM_CORE_BUILD_LOG !== undefined) appendFileSync(process.env.IMPERIUM_CORE_BUILD_LOG, `${basename(published)} ${JSON.stringify(options)} ${process.pid}\n`);
  try {
    try {
      run("cargo", args, { ...process.env, CARGO_TARGET_DIR: target, CARGO_INCREMENTAL: "0", RUSTFLAGS: rustflags }, RUST_ROOT);
    } catch (error) {
      const out = error instanceof Error && "stderr" in error ? String((error as { stderr: unknown }).stderr) : String(error);
      throw new Error(`Не собрался imperium-bridge (вариант ${JSON.stringify(options)}) для wasm32-unknown-unknown (нужны rustup target wasm32-unknown-unknown и cargo): ${out.slice(-1500)}`);
    }
    // Только для проверки срыва синхронизации (T758-04): задержка между завершением cargo и чтением модуля.
    sleepSync(Number(process.env.IMPERIUM_CORE_READ_DELAY_MS ?? 0));
    const bytes = readFileSync(join(target, "wasm32-unknown-unknown", "release", "imperium_bridge.wasm"));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(staging, "imperium-core.wasm"), bytes);
    writeFileSync(join(staging, "imperium-core.wasm.sha256"), `${sha256}  imperium-core.wasm\n`);
    writeFileSync(join(staging, "BUILD-INFO.json"), `${JSON.stringify({ core_version: coreVersion, abi: 1, schema: 1 })}\n`);
    try {
      renameSync(staging, published); // атомарно: каталог появляется целиком
    } catch (error) {
      // Каталог уже опубликован другим процессом (одинаковый ключ — одинаковые байты): используем его.
      if (!existsSync(join(published, "imperium-core.wasm"))) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

/** `testOps` добавляет операции `test_panic`, `test_big` и `test_bad_int` (только для тестов границы; в поставку не входят). */
export function buildCoreWasm(options: BuildOptions = {}): BuiltCore {
  const key = JSON.stringify({ testOps: options.testOps, stackSize: options.stackSize });
  const hit = options.fresh === true ? undefined : cache.get(key);
  if (hit !== undefined) return hit;
  // Оба запроса из rust/: там действует rust-toolchain.toml, и ответ описывает ту же версию, которой собирает cargo.
  const rustc = (args: string[]): string => run("rustc", args, undefined, RUST_ROOT);
  const sysroot = rustc(["--print", "sysroot"]);
  const identity = JSON.stringify({ source: sourceDigest(), rustc: rustc(["-V"]), sysroot, key });
  const published = join(tmpdir(), `imperium-core-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`);
  const coreVersion = workspaceVersion();
  buildOnce({
    lockDir: `${published}.lock`,
    isDone: () => existsSync(join(published, "imperium-core.wasm.sha256")),
    build: () => buildAndPublish(published, options, sysroot, coreVersion),
    timeoutMs: BUILD_WAIT_MS,
    pollMs: BUILD_POLL_MS,
    failure: { file: `${published}.failed`, run: process.env.IMPERIUM_CORE_BUILD_RUN ?? OWN_RUN },
  });
  const built = readPublished(published, coreVersion);
  cache.set(key, built);
  return built;
}

/** Минимальный «сырой» хост без проверок адаптера: для тестов, которым нужно отправить произвольные байты. */
export async function loadRawHost(bytes: Uint8Array): Promise<{
  call: (input: Uint8Array) => { status: number; output: Uint8Array };
  exports: Record<string, unknown> & { memory: WebAssembly.Memory };
}> {
  const { instance } = await WebAssembly.instantiate(bytes as Uint8Array<ArrayBuffer>, {});
  const e = instance.exports as unknown as {
    memory: WebAssembly.Memory;
    imperium_alloc: (n: number) => number;
    imperium_free: (p: number, n: number) => void;
    imperium_call: (a: number, b: number, c: number, d: number) => number;
  };
  return {
    exports: e as never,
    call(input) {
      const slots = e.imperium_alloc(16);
      const inPtr = input.length === 0 ? 0 : e.imperium_alloc(input.length);
      try {
        if (input.length > 0) new Uint8Array(e.memory.buffer, inPtr, input.length).set(input);
        const status = e.imperium_call(inPtr, input.length, slots, slots + 8);
        const dv = new DataView(e.memory.buffer);
        const ptr = dv.getUint32(slots, true);
        const len = dv.getUint32(slots + 8, true);
        const output = ptr === 0 ? new Uint8Array(0) : new Uint8Array(e.memory.buffer, ptr, len).slice();
        if (ptr !== 0) e.imperium_free(ptr, len);
        return { status, output };
      } finally {
        if (inPtr !== 0) e.imperium_free(inPtr, input.length);
        e.imperium_free(slots, 16);
      }
    },
  };
}
