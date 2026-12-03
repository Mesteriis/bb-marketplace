import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerGithubBackups } from "../../src/adapters/bb/github-backup/jobs.ts";
import { publishGithubSnapshot } from "../../src/adapters/bb/github-backup/publish.ts";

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
      return "a".repeat(40);
    },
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

test("plaintext upload requires the intended account and a private repo, then sends one SQLite attachment", async t => {
  const root = await mkdtemp(join(tmpdir(), "ledger-github-send-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const snapshot = join(root, "snapshot.sqlite");
  await writeFile(snapshot, "fixture");
  let visibility = "public";
  let login = "Mesteriis";
  let puts = 0;
  const run = async (args: string[]) => {
    if (args[0] === "auth") return "";
    if (args.includes("user")) return JSON.stringify({ login });
    if (args.includes("repos/Mesteriis/ledger-backups")) {
      return JSON.stringify({ full_name: "Mesteriis/ledger-backups", private: visibility === "private", visibility });
    }
    puts++;
    assert.ok(args.includes("repos/Mesteriis/ledger-backups/contents/snapshots/automatic/ledger-test.sqlite"));
    const body = JSON.parse(await readFile(args[args.indexOf("--input") + 1], "utf8"));
    assert.deepEqual(body, { message: "Back up Ledger", branch: "main", content: "Zml4dHVyZQ==" });
    return JSON.stringify({ commit: { sha: "b".repeat(40) } });
  };
  const publish = () => publishGithubSnapshot(snapshot, "ledger-test.sqlite", new AbortController().signal, run);
  await assert.rejects(publish);
  visibility = "private";
  login = "other";
  await assert.rejects(publish);
  assert.equal(puts, 0);
  login = "Mesteriis";
  assert.equal(await publish(), "b".repeat(40));
  assert.equal(puts, 1);
});

test("upload signs in as the intended account even when another gh account is active", async t => {
  const root = await mkdtemp(join(tmpdir(), "ledger-github-account-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const snapshot = join(root, "snapshot.sqlite");
  await writeFile(snapshot, "fixture");
  const calls: string[] = [];
  const run = async (args: string[], token?: string) => {
    if (args[0] === "auth") {
      assert.deepEqual(args, ["auth", "token", "--hostname", "github.com", "--user", "Mesteriis"]);
      assert.equal(token, undefined);
      return "fixture-token\n";
    }
    calls.push(`${args.includes("PUT") ? "put" : args.at(-1)}:${token ?? "active"}`);
    if (args.includes("user")) return JSON.stringify({ login: token === "fixture-token" ? "Mesteriis" : "someone-else" });
    if (args.includes("repos/Mesteriis/ledger-backups")) {
      return JSON.stringify({ full_name: "Mesteriis/ledger-backups", private: true, visibility: "private" });
    }
    return JSON.stringify({ commit: { sha: "c".repeat(40) } });
  };
  assert.equal(
    await publishGithubSnapshot(snapshot, "ledger-test.sqlite", new AbortController().signal, run), "c".repeat(40));
  assert.deepEqual(calls, [
    "user:fixture-token", "repos/Mesteriis/ledger-backups:fixture-token", "put:fixture-token",
  ]);
});
