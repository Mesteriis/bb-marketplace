#!/usr/bin/env node
// Проверка поставки ядра (PR-04; ADR-0013 §2). Порядок: состав `native/` → формат BUILD-INFO.json → свежесть дерева
// исходников → суммы → отсутствие путей машины сборки → состав пакета npm → двукратная пересборка с тем же sha256.
// Код выхода: 0 — принято; 1 — отказ с причиной; 3 — `blocked_toolchain` (TC): пересобрать нечем, это не успех.
// `--fast` — шаг обычного `npm run check`: только состав, формат, отпечаток исходников и суммы, без git, cargo, npm и
// пересборки (работает в копии `git archive`). Правка входов сборки без пересборки краснеет по `BUILD-INFO.source_digest`.
//
//   node scripts/verify-native.mjs [--fast] [--plugin <каталог плагина>]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT, Refusal, buildWasm, pluginRootFrom, sha256, sourceDigest, sourceTree } from "./build-native.mjs";

const FILES = ["BUILD-INFO.json", ARTIFACT, `${ARTIFACT}.sha256`];
const SHIPPED = [ARTIFACT, `${ARTIFACT}.sha256`, "BUILD-INFO.json"].map((name) => `native/${name}`);
const MACHINE_PATHS = ["/Users/", "/home/", "C:\\", "/.rustup/", "/.cargo/"];
const FORMAT = {
  core_version: (v) => typeof v === "string" && v !== "",
  abi: (v) => v === 1,
  schema: (v) => v === 1,
  source_tree: (v) => /^[0-9a-f]{40}$/.test(v),
  source_digest: (v) => /^[0-9a-f]{64}$/.test(v),
  sha256: (v) => /^[0-9a-f]{64}$/.test(v),
};

function checkFiles(native) {
  let have;
  try {
    have = readdirSync(native);
  } catch {
    throw new Refusal("missing_file", "нет каталога native/");
  }
  const extra = have.find((name) => !FILES.includes(name));
  if (extra !== undefined) throw new Refusal("unexpected_file", extra);
  const missing = FILES.find((name) => !have.includes(name));
  if (missing !== undefined) throw new Refusal("missing_file", missing);
}

function readInfo(native) {
  let info;
  try {
    info = JSON.parse(readFileSync(join(native, "BUILD-INFO.json"), "utf8"));
  } catch {
    throw new Refusal("build_info_invalid", "не JSON");
  }
  for (const [field, valid] of Object.entries(FORMAT)) {
    if (!valid(info?.[field])) throw new Refusal("build_info_invalid", field);
  }
  return info;
}

function checkContent(root, native, info, fast) {
  const sources = sourceDigest(join(root, "rust"));
  if (info.source_digest !== sources) throw new Refusal("source_tree_stale", `артефакт собран из исходников ${info.source_digest}, в rust/ ${sources}`);
  if (!fast) {
    const tree = sourceTree(root);
    if (info.source_tree !== tree) throw new Refusal("source_tree_stale", `артефакт собран из ${info.source_tree}, в HEAD ${tree}`);
  }
  const bytes = readFileSync(join(native, ARTIFACT));
  const digest = sha256(bytes);
  const recorded = readFileSync(join(native, `${ARTIFACT}.sha256`), "utf8").trim().split(/\s+/)[0];
  if (digest !== recorded || digest !== info.sha256) throw new Refusal("sha256_mismatch", `файл ${digest}, .sha256 ${recorded}, BUILD-INFO ${info.sha256}`);
  const found = MACHINE_PATHS.find((needle) => bytes.includes(needle));
  if (found !== undefined) throw new Refusal("absolute_path_in_artifact", found);
  return digest;
}

function checkPackage(root) {
  // Без сети: `--offline` и без уведомителя об обновлениях, который сам ходит в реестр. Кэш — свой временный: проверка не зависит от кэша машины.
  const cache = mkdtempSync(join(tmpdir(), "verify-native-npm-"));
  let listed;
  try {
    listed = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--no-update-notifier", "--cache", cache],
      { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
  const paths = JSON.parse(listed)[0].files.map((file) => file.path);
  const absent = SHIPPED.find((path) => !paths.includes(path));
  if (absent !== undefined) throw new Refusal("package_content", `нет ${absent}`);
  const target = paths.find((path) => path.startsWith("rust/target/"));
  if (target !== undefined) throw new Refusal("package_content", `лишний ${target}`);
}

function checkReproducible(root, digest) {
  for (const attempt of [1, 2]) {
    const rebuilt = sha256(buildWasm(join(root, "rust")));
    if (rebuilt !== digest) throw new Refusal("NOT_REPRODUCIBLE", `пересборка ${attempt}: ${rebuilt} вместо ${digest}`);
  }
}

const root = pluginRootFrom(process.argv);
const native = join(root, "native");
const fast = process.argv.includes("--fast");
try {
  checkFiles(native);
  const digest = checkContent(root, native, readInfo(native), fast);
  if (fast) {
    console.log(`verify:native (быстрая): принято, sha256 ${digest}`);
  } else {
    checkPackage(root);
    checkReproducible(root, digest);
    console.log(`verify:native: принято, sha256 ${digest}`);
  }
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.error(error.message);
  process.exit(error.exitCode);
}
