// The shell's top bar is pinned to the pane's top, so anything a screen pins must sit below it: every sticky rule of a
// screen takes its offset from `--ledger-sticky-top`, which the shell sets to the bar's height.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../../src/", import.meta.url).pathname;
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? cssFiles(join(dir, entry.name)) : entry.name.endsWith(".css") ? [join(dir, entry.name)] : []);
/** The shell's own files pin the shell itself (the top bar, the standalone navigation). */
const shellFiles = ["ui/shell/area-shell.css", "ui/shell/ledger-shell.css"];

test("a screen's sticky element is offset by the shell's top bar", () => {
  const wrong: string[] = [];
  let found = 0;
  for (const file of cssFiles(root)) {
    const name = file.slice(root.length);
    if (shellFiles.includes(name)) continue;
    for (const rule of readFileSync(file, "utf8").split("}")) {
      if (!/position:\s*sticky/u.test(rule)) continue;
      found++;
      if (!/(?:top|inset-block-start):\s*var\(--ledger-sticky-top, 0px\)/u.test(rule)) wrong.push(`${name}: ${rule.trim().split("{")[0].trim()}`);
    }
  }
  assert.ok(found >= 1, "нет ни одного липкого элемента экрана — проверка ничего не проверяет");
  assert.deepEqual(wrong, []);
});

test("the shell sets the offset to the top bar's height, the compact one on a narrow pane", () => {
  const css = readFileSync(join(root, "adapters/bb/app-shell/app-shell.css"), "utf8");
  assert.match(css, /--ledger-sticky-top:\s*calc\(var\(--ledger-topbar-height\) \+ 1px\)/u);
  assert.match(css, /--ledger-sticky-top:\s*calc\(var\(--ledger-topbar-height-compact\) \+ 1px\)/u);
});
