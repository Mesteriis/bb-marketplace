#!/usr/bin/env node
// Сборка поставляемого ядра (PR-04; ADR-0013 §2): release под wasm32 на закреплённой версии Rust с тремя ремапами путей,
// без сети. Пишет `native/imperium-core.wasm`, `.sha256` и `BUILD-INFO.json`. Запускает и коммитит только интегратор.
// Код выхода: 0 — собрано; 1 — отказ проверки; 3 — `blocked_toolchain` (TC): нет Rust или цели wasm32.
//
//   node scripts/build-native.mjs [--plugin <каталог плагина>]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkLicenses } from "./check-licenses.mjs";

export const TARGET = "wasm32-unknown-unknown";
export const ARTIFACT = "imperium-core.wasm";
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Одна и та же команда в сценариях, `rust/README.md` и тестах. Размер стека не меняется: 1 МиБ по умолчанию (D314). */
const CARGO_ARGS = ["build", "--locked", "--offline", "--release", "--target", TARGET, "-p", "imperium-bridge"];

export class Refusal extends Error {
  constructor(reason, detail, code = 1) {
    super(`${reason}: ${detail}`);
    this.exitCode = code;
  }
}

const blocked = (detail) => new Refusal("blocked_toolchain (TC)", detail, 3);

export const pluginRootFrom = (argv) => {
  const at = argv.indexOf("--plugin");
  return at === -1 ? PLUGIN_ROOT : resolve(argv[at + 1]);
};

/** Всё, чем окружение может изменить собранный модуль: настройки Cargo (кроме `CARGO_HOME`), rustc и выбор версии. */
const INHERITED = /^(CARGO_(?!HOME$)|__CARGO|RUSTC|RUSTFLAGS$|RUSTUP_TOOLCHAIN$)/;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !INHERITED.test(name)));

const output = (command, args, cwd) => execFileSync(command, args, { cwd, env: cleanEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** sysroot закреплённой версии; отсутствие компилятора или цели — TC. */
export function requireToolchain(rustRoot) {
  let sysroot;
  try {
    sysroot = output("rustc", ["--print", "sysroot"], rustRoot);
  } catch (error) {
    throw blocked(`rustc не запускается (${error.code ?? error.status})`);
  }
  if (!existsSync(join(sysroot, "lib", "rustlib", TARGET))) throw blocked(`цель ${TARGET} не установлена (${sysroot})`);
  return sysroot;
}

/** Идентификатор дерева исходников ядра; правка рабочей копии по нему не видна, поэтому она — отдельный отказ. */
export function sourceTree(root) {
  const dirty = output("git", ["status", "--porcelain", "--", "rust"], root);
  if (dirty !== "") throw new Refusal("source_tree_stale", `изменённое рабочее дерево rust/:\n${dirty}`);
  return output("git", ["rev-parse", "HEAD:./rust"], root);
}

/** Закрытый перечень входов сборки модуля (пути от `rust/`): манифесты, замок, версия Rust, настройки Cargo, `build.rs`, `src/`. */
const INPUT = /^(Cargo\.(toml|lock)|rust-toolchain\.toml|\.cargo\/config(\.toml)?|crates\/[^/]+\/(Cargo\.toml|build\.rs|src\/.+))$/;

/** Отпечаток входов сборки по содержимому, без git: работает и в копии `git archive`. `target/` в перечень не входит. */
export function sourceDigest(rustRoot) {
  const files = readdirSync(rustRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(rustRoot, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => INPUT.test(path))
    .sort();
  const hash = createHash("sha256");
  for (const path of files) hash.update(path).update("\0").update(readFileSync(join(rustRoot, path))).update("\0");
  return hash.digest("hex");
}

/** Сборка в собственном пустом каталоге. Возвращает байты модуля. */
export function buildWasm(rustRoot) {
  const sysroot = requireToolchain(rustRoot);
  const registry = join(resolve(rustRoot, process.env.CARGO_HOME ?? join(homedir(), ".cargo")), "registry", "src");
  const target = mkdtempSync(join(tmpdir(), "imperium-native-build-"));
  // Унаследованные настройки не должны менять результат сборки: из окружения убраны все, свои заданы заново.
  const env = { ...cleanEnv(), CARGO_TARGET_DIR: target, CARGO_INCREMENTAL: "0",
    RUSTFLAGS: `--remap-path-prefix=${rustRoot}=/src --remap-path-prefix=${sysroot}=/rustc-sysroot --remap-path-prefix=${registry}=/cargo-registry` };
  try {
    execFileSync("cargo", CARGO_ARGS, { cwd: rustRoot, env, stdio: ["ignore", "inherit", "inherit"] });
    return readFileSync(join(target, TARGET, "release", "imperium_bridge.wasm"));
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function build(root) {
  const rustRoot = join(root, "rust");
  requireToolchain(rustRoot);
  // Дерево, источники, версии и лицензии — до исполнения сборочного кода зависимостей (D305).
  const { problems } = checkLicenses({ root });
  if (problems.length > 0) throw new Refusal("check:licenses", `\n${problems.join("\n")}`);
  const tree = sourceTree(root);
  const bytes = buildWasm(rustRoot);
  const digest = sha256(bytes);
  const version = /\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/s.exec(readFileSync(join(rustRoot, "Cargo.toml"), "utf8"))[1];
  const info = { core_version: version, abi: 1, schema: 1, source_tree: tree, source_digest: sourceDigest(rustRoot), sha256: digest,
    rustc: output("rustc", ["-V"], rustRoot), cargo: output("cargo", ["-V"], rustRoot), command: `cargo ${CARGO_ARGS.join(" ")}`,
    built_at: new Date().toISOString().slice(0, 10) };
  const native = join(root, "native");
  mkdirSync(native, { recursive: true });
  writeFileSync(join(native, ARTIFACT), bytes);
  writeFileSync(join(native, `${ARTIFACT}.sha256`), `${digest}  ${ARTIFACT}\n`);
  writeFileSync(join(native, "BUILD-INFO.json"), JSON.stringify(info));
  console.log(`build:native: ${ARTIFACT} ${bytes.length} байт, sha256 ${digest}, дерево ${tree}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    build(pluginRootFrom(process.argv));
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(error.message);
    process.exit(error.exitCode);
  }
}
