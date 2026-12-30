#!/usr/bin/env node
// Проверка дерева зависимостей Rust-ядра до исполнения их сборочного кода (PR-04; ADR-0013 §7, D305): состав и версии
// равны закрытому перечню `docs/architecture/rust-dependencies.md`, источник — только crates.io, прямые зависимости без
// возможностей по умолчанию, лицензия — точная строка перечня. Сеть не нужна: `cargo metadata --locked --offline`.
//
//   node scripts/check-licenses.mjs [--metadata <json>] [--lock <Cargo.lock>]   # файлы подменяются только в тестах
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY = "registry+https://github.com/rust-lang/crates.io-index";
const LOCAL = ["imperium-bridge", "imperium-core"];
const DIRECT = ["oxc_allocator", "oxc_ast", "oxc_ast_visit", "oxc_parser", "oxc_span", "oxc_syntax"];
/** ADR-0013 §7: допустимые лицензии и четыре составные строки принятого дерева. */
const ALLOWED = new Set([
  "MIT", "Apache-2.0", "MIT OR Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "0BSD",
  "Unicode-3.0", "CC0-1.0", "Apache-2.0 OR MIT", "Apache-2.0/MIT", "Unlicense OR MIT", "(MIT OR Apache-2.0) AND Unicode-3.0",
]);

/** Строки таблицы перечня: имя и версия → лицензия. */
function readList(root) {
  const text = readFileSync(join(root, "docs", "architecture", "rust-dependencies.md"), "utf8");
  const rows = [...text.matchAll(/^\| `([^`]+)` \| (\d[\w.+-]*) \| `([^`]+)` \|/gm)];
  return new Map(rows.map(([, name, version, license]) => [`${name} ${version}`, license]));
}

function lockPackages(text) {
  return text.split("\n[[package]]").slice(1).map((block) => {
    const field = (name) => new RegExp(`^${name} = "([^"]*)"`, "m").exec(block)?.[1];
    return { id: `${field("name")} ${field("version")}`, source: field("source") };
  });
}

function compareSets(where, external, list) {
  const have = new Set(external.map((p) => p.id));
  return [
    ...external.filter((p) => !list.has(p.id)).map((p) => `unexpected_package: ${p.id} (${where})`),
    ...[...list.keys()].filter((id) => !have.has(id)).map((id) => `missing_package: ${id} (${where})`),
    ...external.filter((p) => p.source !== REGISTRY).map((p) => `foreign_source: ${p.id} (${where}: ${p.source})`),
  ];
}

function licenseProblems(external, list) {
  return external
    .filter((p) => list.has(p.id) && (!ALLOWED.has(p.license) || p.license !== list.get(p.id)))
    .map((p) => `license_rejected: ${p.id}: ${p.license || "нет поля license"}`);
}

/** Прямые внешние зависимости — только у ядра и только принятые, без возможностей; `links` запрещён. */
function featureProblems(packages) {
  const external = (name) => (packages.find((p) => p.name === name)?.dependencies ?? []).filter((d) => d.source);
  const core = external("imperium-core");
  return [
    ...(core.map((d) => d.name).sort().join() === DIRECT.join() ? [] : [`direct_dependencies: imperium-core: ${core.map((d) => d.name).join(", ")}`]),
    ...core.filter((d) => d.uses_default_features || d.features.length > 0).map((d) => `features_not_allowed: ${d.name}`),
    ...external("imperium-bridge").map((d) => `direct_dependencies: imperium-bridge: ${d.name}`),
    ...packages.filter((p) => p.links).map((p) => `links_not_allowed: ${p.name} ${p.version}`),
  ];
}

export function checkLicenses({ root = PLUGIN_ROOT, metadataPath, lockPath } = {}) {
  const metadata = JSON.parse(metadataPath
    ? readFileSync(metadataPath, "utf8")
    : execFileSync("cargo", ["metadata", "--locked", "--offline", "--format-version", "1"], { cwd: join(root, "rust"), encoding: "utf8", maxBuffer: 1 << 26 }));
  const list = readList(PLUGIN_ROOT);
  const external = metadata.packages.filter((p) => p.source).map((p) => ({ id: `${p.name} ${p.version}`, source: p.source, license: p.license }));
  const locked = lockPackages(readFileSync(lockPath ?? join(root, "rust", "Cargo.lock"), "utf8"));
  const local = metadata.packages.filter((p) => !p.source).map((p) => p.name).sort();
  const problems = [
    ...(list.size === 80 ? [] : [`list_invalid: в перечне ${list.size} строк вместо 80`]),
    ...(local.join() === LOCAL.join() ? [] : [`local_packages: ${local.join(", ")}`]),
    ...compareSets("Cargo.lock", locked.filter((p) => p.source), list),
    ...compareSets("metadata", external, list),
    ...licenseProblems(external, list),
    ...featureProblems(metadata.packages),
  ];
  return { problems, count: external.length };
}

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { problems, count } = checkLicenses({ metadataPath: option("--metadata"), lockPath: option("--lock") });
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`check:licenses: ${count} внешних пакетов равны перечню, лицензии приняты`);
}
