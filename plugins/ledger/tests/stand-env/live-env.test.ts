// The test stands do not depend on the live plugin's environment (the parent's report after 4e9d8002: with the live
// LEDGER_TRUST_LOCAL_BB, LEDGER_GITHUB_BACKUP and LEDGER_BACKUP_GH in the shell `npm run check` gave 1 710 failures, unlock
// → 403). Two guards: every variable the plugin reads is one the stands isolate; and stands run with a hostile shell
// environment pass, never calling a GitHub CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pluginEnvNames } from "../support/plugin-env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx)$/u.test(name) ? [path] : [];
  });
}

test("каждая переменная LEDGER_*, которую читает плагин, изолируется стендами", () => {
  // Direct reads (process.env.LEDGER_X) and names written as a string, read through a constant (process.env[childFlag] —
  // review after 4e9d8002, finding 2).
  const read = new Set([join(root, "server.ts"), ...sources(join(root, "src"))]
    .flatMap(path => [...readFileSync(path, "utf8").matchAll(/process\.env\.(LEDGER_[A-Z0-9_]+)|["'`](LEDGER_[A-Z0-9_]+)["'`]/gu)].map(match => match[1] ?? match[2])));
  assert.deepEqual([...read].sort(), [...pluginEnvNames].sort());
});

// The config file of the live plugin as the shell may point to it: missing, someone else's JSON, not JSON at all
// (review of small slice 3: the guard named only the missing one).
const configs: [string, string | null][] = [["несуществующий", null], ["посторонний JSON", '{"unrelated":true,"items":[1,2,3]}'], ["битый", "{ это не JSON"]];

for (const [label, content] of configs) test(`стенды с переменными живого плагина в окружении проходят и не вызывают gh — файл конфигурации ${label}`, { timeout: 600_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-live-env-"));
  try {
    const marker = join(dir, "gh-called");
    const gh = join(dir, "gh");
    writeFileSync(gh, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(gh, 0o700);
    const config = join(dir, "config.json");
    if (content !== null) writeFileSync(config, content);
    const hostile = { LEDGER_TRUST_LOCAL_BB: "1", LEDGER_GITHUB_BACKUP: "1", LEDGER_BACKUP_GH: gh, LEDGER_OWNER_VERIFIER_SHA256: "0".repeat(64),
      LEDGER_AUTONAME_CONFIG: config, LEDGER_BACKUP_KEY: "x", LEDGER_BACKUP_GIT_DIR: join(dir, "git"),
      LEDGER_BACKUP_PRIVATE_GIT_DIR: join(dir, "private"), LEDGER_RESTORE_PROFILE: "x", LEDGER_PDF_TEXT_CHILD: "1" };
    assert.deepEqual(Object.keys(hostile).sort(), [...pluginEnvNames].sort());
    // Every kind of stand: the fixture, a restart, the backup with its own host (and its config file), a migration, the load, the GitHub copy.
    const files = ["tests/review-tax3/duplicate-id.test.ts", "tests/review-tax1/received-after-filing.test.ts", "tests/settlements/restart.test.ts",
      "tests/goals/backup.test.ts", "tests/accounts/migration.test.ts", "tests/invoices/legacy-receipts.test.ts", "tests/part1-load/load.test.ts",
      "tests/github-backup/backup.test.ts", "tests/github-backup/release.test.ts", "tests/audit-fix/github-backup-reason.test.ts",
      "tests/backup-host/rpc.test.ts", "tests/review-tax4/personal-repeat.test.ts", "tests/review-tax2/move-after-filing.test.ts",
      // A stand of its own fake host that reads the config file (small slice 3: a missing LEDGER_AUTONAME_CONFIG failed it).
      "tests/backup/backup.test.ts"];
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", ...files], { cwd: root, encoding: "utf8",
      // Not as a subtest of this run (node:test passes its context down through NODE_TEST_CONTEXT).
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT")), ...hostile }, maxBuffer: 64 * 1024 * 1024 });
    assert.match(run.stdout, /^ℹ tests [1-9]/mu, "прогон не состоялся");
    assert.equal(run.status, 0, run.stdout.split("\n").filter(line => /^(✖|not ok)/u.test(line)).slice(0, 10).join("\n"));
    assert.equal(existsSync(marker), false, "стенд вызвал GitHub CLI");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
