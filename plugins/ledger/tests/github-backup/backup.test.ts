import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerGithubBackups } from "../../src/adapters/bb/github-backup/jobs.ts";

test("the BB schedule writes a verified database snapshot and stores results in durable plugin history", async t => {
  const root = await mkdtemp(join(tmpdir(), "ledger-github-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dbPath = join(root, "data.db");
  const source = new DatabaseSync(dbPath);
  source.exec("PRAGMA journal_mode=WAL; CREATE TABLE documents (pdf BLOB NOT NULL); INSERT INTO documents VALUES (x'255044462D');");
  t.after(() => source.close());
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger", dataDir: root });
  t.after(() => harness.lifecycle.dispose());
  let published = 0;
  let fail = false;
  const config = {
    enabled: true, dbPath, workDir: root,
    async publish(path: string) {
      published++;
      const copy = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(copy.prepare("SELECT hex(pdf) AS bytes FROM documents").get()?.bytes, "255044462D");
      } finally { copy.close(); }
      if (fail) throw new Error("private diagnostic");
      return { tag: "ledger-auto-20261206T030000Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", releaseId: 1, sizeBytes: 8192, sha256: "a".repeat(64), hashChecked: true };
    },
    async prune() { return { deleted: 0, failed: 0 }; },
  };
  registerGithubBackups(bb, bb, config);
  await harness.behavior.runSchedule("github-backup");
  assert.equal(published, 1);
  assert.match(JSON.stringify(await harness.behavior.callRpc("backup.githubHistory", {})), /uploaded/);
  fail = true;
  await assert.rejects(() => harness.behavior.runSchedule("github-backup"), /Не удалось/);
  const history = await harness.behavior.callRpc("backup.githubHistory", {}) as { records: { status: string }[] };
  assert.deepEqual(history.records.map(row => row.status), ["upload_failed", "uploaded"]);
  assert.doesNotMatch(JSON.stringify(history), /private diagnostic/);
  assert.equal((await bb.storage.kv.get<typeof history.records>("github-backup-history"))?.length, 2);
});
