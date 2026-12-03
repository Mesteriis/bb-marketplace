import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

async function stylesheets(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => entry.isDirectory()
    ? stylesheets(join(directory, entry.name)) : Promise.resolve(entry.name.endsWith(".css") ? [join(directory, entry.name)] : [])));
  return nested.flat();
}

test("нет стилей для убранной разметки и пунктирных пустых состояний", async () => {
  const files = await stylesheets(new URL("../../src", import.meta.url).pathname);
  assert.ok(files.length > 10);
  const found: string[] = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const dead of [/\.ledger-context-card\b/, /\.ledger-context-field(?![-\w])/]) if (dead.test(text)) found.push(`${file}: ${dead.source}`);
    for (const rule of text.split("}")) {
      if (/\.(lw-empty|lo-empty|ledger-empty)\b/.test(rule) && rule.includes("dashed")) found.push(`${file}: пунктир у пустого состояния`);
    }
  }
  assert.deepEqual(found, []);
});
