import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { expect, test } from "vitest";

// A better-sqlite3 compiled from source against this Node's headers aborts the whole process when
// the collector frees a statement, which takes a random test worker down with it. The released
// binary does not. A separate process, so the failure is a message instead of a dead worker.
const collectStatements = `
const Database = require(process.argv[1]);
const db = new Database(":memory:");
(() => { for (let i = 0; i < 3000; i++) db.prepare("select " + i); })();
// Ordinary allocation, not global.gc(): a forced collection does not reach the abort every time.
let garbage;
for (let i = 0; i < 3e6; i++) garbage = { i, b: [i] };
console.log("ok");
`;

test("better-sqlite3 is the released binary, not one compiled from source", () => {
  const module = dirname(createRequire(import.meta.url).resolve("better-sqlite3/package.json"));
  const child = spawnSync(process.execPath, ["-e", collectStatements, module], { encoding: "utf8" });
  expect(child.stdout.trim(), "better-sqlite3 aborts while its statements are garbage-collected: it was compiled from "
    + "source, which happens when npm ci cannot download the release from github.com (prebuild-install falls back to "
    + "node-gyp). Delete node_modules and run npm ci with access to github.com.\n" + child.stderr.slice(0, 600)).toBe("ok");
});
