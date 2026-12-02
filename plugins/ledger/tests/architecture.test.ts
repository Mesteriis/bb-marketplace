// Keeps the host-agnostic layers free of host code, so a move from BB to
// another host (Tauri is the planned one) replaces adapters instead of the
// plugin. docs/architecture.md at the repository root states the rule.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const IMPORT_SPECIFIER =
  /\bfrom\s+["']([^"']+)["']|\bimport\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g;

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? match[4] ?? "",
  );
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

function isInside(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory + sep);
}

interface Layer {
  /** Directory of the layer, relative to the plugin root. */
  directory: string;
  /** Bare specifiers and alias prefixes the layer may import. */
  packages: string[];
  /** Directories a relative import may resolve into. */
  reachable: string[];
}

function violations(layer: Layer): string[] {
  const reachable = layer.reachable.map((dir) => resolve(pluginRoot, dir));
  return sourceFiles(resolve(pluginRoot, layer.directory)).flatMap((file) =>
    importSpecifiers(readFileSync(file, "utf8"))
      .filter((specifier) => {
        if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          return !reachable.some((dir) => isInside(dir, target));
        }
        return !layer.packages.some(
          (allowed) => specifier === allowed || specifier.startsWith(allowed + "/"),
        );
      })
      .map((specifier) => `${relative(pluginRoot, file)} imports "${specifier}"`),
  );
}

const core: Layer = {
  directory: "src/core",
  packages: ["zod"],
  reachable: ["src/core"],
};

test("src/core imports only zod and itself", () => {
  assert.ok(sourceFiles(resolve(pluginRoot, core.directory)).length > 0);
  assert.deepEqual(violations(core), []);
});
