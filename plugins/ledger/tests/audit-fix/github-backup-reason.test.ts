// Audit (installed version, tech № 20–21): a nightly copy that fails keeps its reason (no secrets) for the screen; a partly
// sent copy is not a success; the next run tries again; folders of interrupted runs do not pile up.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerGithubBackups } from "../../src/adapters/bb/github-backup/jobs.ts";
import { BackupFailure, publishGithubSnapshot } from "../../src/adapters/bb/github-backup/publish.ts";

const abort = new AbortController().signal;
async function root(t: { after(fn: () => unknown): void }) {
  const dir = await mkdtemp(join(tmpdir(), "ledger-github-reason-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}
const ok = async (args: string[]) => args[0] === "auth" ? "" : args.includes("user") ? JSON.stringify({ login: "Mesteriis" })
  : JSON.stringify({ full_name: "Mesteriis/ledger-backups", private: true, visibility: "private" });

test("снимок больше 64 МиБ: код too_large и размер до первого вызова gh", async t => {
  const dir = await root(t);
  const file = join(dir, "big.sqlite");
  await writeFile(file, "");
  await truncate(file, 67_108_865);
  let calls = 0;
  await assert.rejects(publishGithubSnapshot(file, "ledger-1.sqlite", abort, async () => { calls++; return ""; }),
    (error: unknown) => error instanceof BackupFailure && error.code === "too_large" && error.sizeBytes === 67_108_865);
  assert.equal(calls, 0);
});

test("gh не найден, чужой аккаунт, HTTP 422 при отправке — свои коды; текст ошибки gh не сохраняется", async t => {
  const dir = await root(t);
  const file = join(dir, "s.sqlite");
  await writeFile(file, "fixture");
  const missing = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
  await assert.rejects(publishGithubSnapshot(file, "ledger-1.sqlite", abort, async () => { throw missing; }),
    { name: "BackupFailure", code: "gh_missing" });
  await assert.rejects(publishGithubSnapshot(file, "ledger-2.sqlite", abort, async args => args.includes("user") ? JSON.stringify({ login: "other" }) : ok(args)),
    { code: "gh_account" });
  const rejected = Object.assign(new Error("gh: secret-token-ghp_xxx HTTP 422"), { code: 1, stderr: "gh: Invalid request (HTTP 422)" });
  await assert.rejects(publishGithubSnapshot(file, "ledger-3.sqlite", abort, async args => args.includes("PUT") ? Promise.reject(rejected) : ok(args)),
    (error: unknown) => error instanceof BackupFailure && error.code === "upload" && error.httpStatus === 422 && !error.message.includes("secret"));
});

test("ночная копия: причина в журнале запусков и в ошибке расписания; повтор на следующем запуске; брошенные каталоги удалены", async t => {
  const dir = await root(t);
  const dbPath = join(dir, "data.db");
  const source = new DatabaseSync(dbPath);
  source.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);");
  t.after(() => source.close());
  // What an interrupted run leaves: its folder with the snapshot and the prepared request.
  await mkdir(join(dir, "run-old"), { recursive: true });
  await writeFile(join(dir, "run-old", "upload.json"), "{}");
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger", dataDir: dir });
  t.after(() => harness.lifecycle.dispose());
  let fail = true;
  registerGithubBackups(bb, bb, { enabled: true, dbPath, workDir: dir, async publish() {
    if (fail) throw new BackupFailure("upload", { httpStatus: 502 });
    return "b".repeat(40);
  } });
  await assert.rejects(() => harness.behavior.runSchedule("github-backup"), /Не удалось отправить резервную копию Ledger: GitHub не принял загрузку \(HTTP 502\)/u);
  const history = await harness.behavior.callRpc("backup.githubHistory", {}) as { records: { status: string; reason?: unknown }[] };
  assert.deepEqual(history.records.map(row => [row.status, row.reason]), [["upload_failed", { code: "upload", httpStatus: 502 }]]);
  assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("run-")), []);
  fail = false;
  await harness.behavior.runSchedule("github-backup");
  const after = await harness.behavior.callRpc("backup.githubHistory", {}) as { records: { status: string }[] };
  assert.deepEqual(after.records.map(row => row.status), ["uploaded", "upload_failed"]);
});
