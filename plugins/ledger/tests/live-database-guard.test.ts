// The plugin's live data.db belongs to BB's connection (bb.storage.database(), better-sqlite3, WAL). A second SQLite
// library or a raw file call on it inside the BB process breaks the host's locks: closing such a handle drops every
// POSIX lock the process holds on the file, and the next connection to close may delete the live WAL. Only the places
// listed here may open, copy, write or delete files at all, each on a file that is provably not the live database.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fileModules = new Set(["node:fs", "node:fs/promises", "node:sqlite", "fs", "fs/promises", "sqlite", "better-sqlite3"]);
const openers = new Set(["DatabaseSync", "backup", "open", "openSync", "readFile", "readFileSync", "createReadStream",
  "createWriteStream", "copyFile", "copyFileSync", "cp", "cpSync", "rename", "renameSync", "link", "linkSync", "symlink",
  "symlinkSync", "truncate", "truncateSync", "writeFile", "writeFileSync", "appendFile", "appendFileSync", "rm", "rmSync",
  "unlink", "unlinkSync"]);

/** Every allowed place, with the file it touches. */
const allowed: Record<string, string[]> = {
  // restored/<uuid>.db: a separate profile, its id is a v4 UUID other than the primary one.
  "src/adapters/bb/backup/host.ts": ["DatabaseSync"],
  // ":memory:": the scratch database of a restore preview.
  "src/adapters/bb/backup/snapshot.ts": ["DatabaseSync"],
  // LEDGER_AUTONAME_CONFIG: the closed config file.
  "src/adapters/bb/composition/config.ts": ["openSync"],
  // github-backup/run-*/data.sqlite: the copy made by the host's backup, and the run folders around it.
  "src/adapters/bb/github-backup/jobs.ts": ["DatabaseSync", "rm"],
  // The same copy (hash, release name) and release.json beside it.
  "src/adapters/bb/github-backup/publish.ts": ["copyFile", "createReadStream", "writeFile"],
  // mactower-import/{work,invoices}.sqlite and mapping.json: MacTower's own snapshots, opened immutable.
  "src/adapters/bb/mactower-snapshot.ts": ["DatabaseSync", "readFileSync"],
  // /proc/<pid>/status of the PDF child.
  "src/adapters/bb/payroll/pdf-text.ts": ["readFile"],
};

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = [...sources(join(pluginRoot, "src")), join(pluginRoot, "server.ts")]
  .map(path => ({ name: relative(pluginRoot, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));

test("only the listed places take file and SQLite openers, by name, and each touches a file that is not the live database", () => {
  const found: Record<string, string[]> = {};
  const opaque: string[] = [];
  for (const { name, text } of files) {
    for (const match of text.matchAll(/\bimport\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
      if (match[1] || !fileModules.has(match[3]!)) continue;
      const named = /^\{([^}]*)\}$/.exec(match[2]!.trim());
      if (!named) { opaque.push(`${name}: ${match[2]}`); continue; }
      for (const part of named[1]!.split(",")) {
        const imported = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!;
        if (openers.has(imported)) (found[name] ??= []).push(imported);
      }
    }
    for (const match of text.matchAll(/\b(?:require|import)\(\s*["']([^"']+)["']\s*\)/g)) {
      if (fileModules.has(match[1]!)) opaque.push(`${name}: ${match[0]}`);
    }
  }
  assert.deepEqual(opaque, []);
  assert.deepEqual(Object.fromEntries(Object.entries(found).map(([name, names]) => [name, names.sort()])), allowed);
});

test("no source names the live database file or asks BB's connection for its path", () => {
  const offenders = files.filter(({ text }) => /data\.db\b|\.storage\.database\(\)\.name\b/.test(text)).map(file => file.name);
  assert.deepEqual(offenders, []);
});
