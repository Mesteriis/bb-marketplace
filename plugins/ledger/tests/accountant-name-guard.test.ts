// The owner changed accountants (11.12.2026): the former firm's name has no place in the code of a public repository —
// the screens say «ждёт бухгалтера». The owner's own data (who confirmed a profile, the archive's records) is not code.
// The fonts' base64 may hold the three letters by chance: their files are left out.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fonts = new Set(["src/adapters/bb/billing/dejavu-sans.ts", "src/adapters/bb/billing/inter.ts"]);
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sources(path) : /\.(tsx?|md|css)$/.test(entry.name) ? [path] : [];
  });
}

test("имени прежнего бухгалтера нет в коде, текстах экранов и описании плагина", () => {
  const files = [...sources(join(pluginRoot, "src")), join(pluginRoot, "server.ts"), join(pluginRoot, "PLUGIN_OVERVIEW.md")]
    .map(path => relative(pluginRoot, path).split(sep).join("/")).filter(name => !fonts.has(name));
  assert.deepEqual(files.filter(name => /\bPBA\b/u.test(readFileSync(join(pluginRoot, name), "utf8"))), []);
});
