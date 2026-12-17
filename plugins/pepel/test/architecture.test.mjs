import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const IMPORT = /\bfrom\s+["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g;
/** What each host-free layer may import: packages, and which `src` layers. */
const LAYERS = {
  core: { packages: ["zod"], layers: ["core"] },
  ui: { packages: ["react", "react/jsx-runtime"], layers: ["core", "ui"] },
};

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
}

/** Imports in `source`, written in `file`, that the layer does not allow. */
export function violations(layer, file, source) {
  const rule = LAYERS[layer];
  const found = [];
  for (const match of source.matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    const target = resolve(file, "..", specifier);
    const local = specifier.startsWith(".") && rule.layers.some((dir) => target.startsWith(join(root, "src", dir) + sep));
    if (!local && !rule.packages.includes(specifier)) found.push(specifier);
  }
  return found;
}

for (const layer of Object.keys(LAYERS)) {
  test(`src/${layer} stays independent of the host`, () => {
    const found = files(join(root, "src", layer)).flatMap((file) =>
      violations(layer, file, readFileSync(file, "utf8")).map((specifier) => `${relative(root, file)}: ${specifier}`),
    );
    assert.deepEqual(found, []);
  });
}

test("the import check catches host, node and cross-layer imports", () => {
  const file = join(root, "src", "core", "x.ts");
  assert.deepEqual(
    violations("core", file, 'import os from "node:os";\nimport { z } from "zod";\nimport a from "./a";\nimport b from "../adapters/bb/b";\nimport type { X } from "@get-bb/plugin-sdk";'),
    ["node:os", "../adapters/bb/b", "@get-bb/plugin-sdk"],
  );
  assert.deepEqual(violations("ui", join(root, "src", "ui", "y.tsx"), 'import { useState } from "react";\nimport c from "../core/c";\nimport d from "../../lib/d";'), ["../../lib/d"]);
});
