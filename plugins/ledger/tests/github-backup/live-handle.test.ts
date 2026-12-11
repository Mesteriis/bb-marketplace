import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerGithubBackups } from "../../src/adapters/bb/github-backup/jobs.ts";

const release = { tag: "ledger-auto-20261211T030000Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", releaseId: 1, sizeBytes: 8192, sha256: "a".repeat(64), hashChecked: true };

async function stand(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ledger-live-handle-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger", dataDir: root });
  t.after(() => harness.lifecycle.dispose());
  const db = bb.storage.database();
  db.pragma("journal_mode = WAL");
  return { root, bb, harness, db };
}

test("the nightly copy is taken through the host's own connection: it holds the row the host wrote just before and passes integrity_check", async t => {
  const { root, bb, harness, db } = await stand(t);
  db.exec("CREATE TABLE notes (body TEXT NOT NULL)");
  db.prepare("INSERT INTO notes VALUES (?)").run("строка перед копией");
  const seen: { body: unknown; integrity: unknown; journal: unknown; sidecars: boolean }[] = [];
  registerGithubBackups(bb, bb, { enabled: true, workDir: join(root, "github-backup"),
    async publish(path: string) {
      const copy = new DatabaseSync(path, { readOnly: true });
      try {
        seen.push({
          body: copy.prepare("SELECT body FROM notes").get()?.body,
          integrity: copy.prepare("PRAGMA integrity_check").get()?.integrity_check,
          journal: copy.prepare("PRAGMA journal_mode").get()?.journal_mode,
          sidecars: existsSync(`${path}-wal`) || existsSync(`${path}-shm`),
        });
      } finally { copy.close(); }
      return release;
    },
    async prune() { return { deleted: 0, failed: 0 }; },
  });
  await harness.behavior.runSchedule("github-backup");
  assert.deepEqual(seen, [{ body: "строка перед копией", integrity: "ok", journal: "delete", sidecars: false }]);
});

test("after the nightly copy the host's live WAL survives another process opening and closing the database", async t => {
  const { root, bb, harness, db } = await stand(t);
  db.exec("CREATE TABLE notes (body TEXT NOT NULL)");
  db.prepare("INSERT INTO notes VALUES (?)").run("до копии");
  registerGithubBackups(bb, bb, { enabled: true, workDir: join(root, "github-backup"),
    async publish() { return release; }, async prune() { return { deleted: 0, failed: 0 }; } });
  await harness.behavior.runSchedule("github-backup");
  const live = String(db.name);
  assert.equal(existsSync(`${live}-wal`), true);
  // A second process: it may delete the WAL on close only if no one else holds the database's locks.
  execFileSync(process.execPath, ["-e",
    "const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(process.argv[1], { timeout: 5000 }); d.prepare('SELECT count(*) AS n FROM notes').get(); d.close();",
    live], { stdio: "pipe" });
  assert.equal(existsSync(`${live}-wal`), true);
  db.prepare("INSERT INTO notes VALUES (?)").run("после копии");
  assert.deepEqual(db.prepare("SELECT body FROM notes ORDER BY rowid").all(), [{ body: "до копии" }, { body: "после копии" }]);
});
