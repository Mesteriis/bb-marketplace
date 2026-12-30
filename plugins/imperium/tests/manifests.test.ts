import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Проверка реального scripts/check-manifests.mjs на копии: в ней только
// Империум, так что отказы относятся только к нему.
const pluginRoot = new URL("../", import.meta.url).pathname;
const repoRoot = join(pluginRoot, "../..");
const IMPERIUM = "plugins/imperium";

let copy: string;

const readJson = (path: string) => JSON.parse(readFileSync(join(copy, path), "utf8"));
const writeJson = (path: string, value: unknown) => writeFileSync(join(copy, path), JSON.stringify(value, null, 2));

function runCheck() {
  const result = spawnSync(process.execPath, [join(repoRoot, "scripts/check-manifests.mjs"), copy], { encoding: "utf8" });
  return { code: result.status, text: `${result.stdout}${result.stderr}` };
}

function mutatePackage(change: (manifest: any) => void) {
  const manifest = readJson(`${IMPERIUM}/package.json`);
  change(manifest);
  writeJson(`${IMPERIUM}/package.json`, manifest);
}

function mutateCatalog(change: (entry: any) => void) {
  const catalog = readJson("marketplace.json");
  change(catalog.plugins[0]);
  writeJson("marketplace.json", catalog);
}

beforeEach(() => {
  copy = mkdtempSync(join(tmpdir(), "imperium-manifests-"));
  mkdirSync(join(copy, ".bb"), { recursive: true });
  mkdirSync(join(copy, "plugins"), { recursive: true });
  cpSync(join(pluginRoot, "package.json"), join(copy, IMPERIUM, "package.json"), { recursive: true });
  for (const file of ["PLUGIN_OVERVIEW.md", "server.ts", "app.tsx", "host.ts", "assets"]) {
    cpSync(join(pluginRoot, file), join(copy, IMPERIUM, file), { recursive: true });
  }
  writeJson("subtrees.json", { plugins: [] });
  writeJson(".bb/plugins.json", { plugins: [{ name: "imperium", source: "./plugins/imperium" }] });
  const real = JSON.parse(readFileSync(join(repoRoot, "marketplace.json"), "utf8"));
  const entry = real.plugins.find((p: { id: string }) => p.id === "imperium");
  expect(entry).toBeDefined();
  writeJson("marketplace.json", { ...real, plugins: [entry] });
});

afterEach(() => rmSync(copy, { recursive: true, force: true }));

describe("scripts/check-manifests.mjs на копии с одним Империумом", () => {
  it("принимает исходное состояние", () => {
    const { code, text } = runCheck();
    expect(text).toContain("manifests ok: 1 plugin(s), 1 catalog entry(ies)");
    expect(code).toBe(0);
  });

  const negatives: Array<[string, () => void, string]> = [
    ["bb.description длиннее 140 символов", () => mutatePackage((m) => { m.bb.description = "я".repeat(141); m.description = m.bb.description; }), "keep it within 140"],
    ["description пакета ≠ bb.description", () => mutatePackage((m) => { m.description = "Другое описание"; }), "description must equal bb.description"],
    ["displayName в marketplace.json ≠ bb.name", () => mutateCatalog((e) => { e.displayName = "Иное"; }), "displayName must equal the plugin's bb.name"],
    ["description в marketplace.json ≠ bb.description", () => mutateCatalog((e) => { e.description = "Иное"; }), "description must equal the plugin's bb.description"],
    ["license ≠ MIT", () => mutatePackage((m) => { m.license = "Apache-2.0"; }), 'license must be "MIT"'],
    ["repository.directory ≠ plugins/imperium", () => mutatePackage((m) => { m.repository.directory = "plugins/other"; }), 'repository.directory must be "plugins/imperium"'],
    ["нет engines.bb", () => mutatePackage((m) => { delete m.engines.bb; }), "engines.bb is missing"],
    ["нет engines.bbPluginSdk", () => mutatePackage((m) => { delete m.engines.bbPluginSdk; }), "engines.bbPluginSdk is missing"],
    ["bb.server указывает на отсутствующий файл", () => mutatePackage((m) => { m.bb.server = "./missing.ts"; }), "bb.server points at a missing file (./missing.ts)"],
    ["bb.host указывает на отсутствующий файл", () => mutatePackage((m) => { m.bb.host = "./missing.ts"; }), "bb.host points at a missing file (./missing.ts)"],
    ["PLUGIN_OVERVIEW.md: таблица", () => appendOverview("\n| a | b |\n|---|---|\n"), "must not contain tables"],
    ["PLUGIN_OVERVIEW.md: заголовок #", () => appendOverview("\n# Заголовок\n"), "must not use a `#` title"],
    ["PLUGIN_OVERVIEW.md: изображение", () => appendOverview("\n![alt](https://example.com/a.png)\n"), "must not contain images"],
    ["PLUGIN_OVERVIEW.md: не-https ссылка", () => appendOverview("\n[x](http://example.com)\n"), 'link "http://example.com" must be an absolute https URL'],
  ];

  it.each(negatives)("отказывает: %s", (_name, mutate, message) => {
    mutate();
    const { code, text } = runCheck();
    expect(code).not.toBe(0);
    expect(text).toContain(message);
  });
});

function appendOverview(extra: string) {
  const path = join(copy, IMPERIUM, "PLUGIN_OVERVIEW.md");
  writeFileSync(path, readFileSync(path, "utf8") + extra);
}
