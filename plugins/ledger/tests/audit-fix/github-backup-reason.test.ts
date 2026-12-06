// Audit (installed version, tech № 20–21), now with the copy as a GitHub release: a nightly copy that fails keeps its
// reason (no secrets) for the screen; a partly sent copy is not a success; the next run tries again; folders of
// interrupted runs do not pile up; the clean-up never makes a run failed; records of earlier versions read as before.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerGithubBackups } from "../../src/adapters/bb/github-backup/jobs.ts";
import { reasonText } from "../../src/adapters/bb/github-backup/failure.ts";
import { BackupFailure, publishGithubRelease } from "../../src/adapters/bb/github-backup/publish.ts";

const abort = new AbortController().signal;
const id = "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01";
async function root(t: { after(fn: () => unknown): void }) {
  const dir = await mkdtemp(join(tmpdir(), "ledger-github-reason-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}
const ok = (login = "Mesteriis", visibility = "private") => async (args: string[]) => {
  if (args[0] === "auth") return "";
  if (args.includes("user")) return JSON.stringify({ login });
  if (args.includes("repos/Mesteriis/ledger-backups")) return JSON.stringify({ full_name: "Mesteriis/ledger-backups", private: visibility === "private", visibility });
  throw Object.assign(new Error("gh: secret-token-ghp_xxx HTTP 422"), { code: 1, stderr: "gh: Invalid request (HTTP 422)" });
};

test("gh не найден, чужой аккаунт, публичное хранилище, HTTP 422 при создании выпуска — свои коды; текст gh не сохраняется", async t => {
  const dir = await root(t);
  const file = join(dir, "s.sqlite");
  await writeFile(file, "fixture");
  const missing = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
  await assert.rejects(publishGithubRelease(file, "2026-12-06T03:00:00Z", id, abort, async () => { throw missing; }), { name: "BackupFailure", code: "gh_missing" });
  await assert.rejects(publishGithubRelease(file, "2026-12-06T03:00:00Z", id, abort, ok("other")), { code: "gh_account" });
  await assert.rejects(publishGithubRelease(file, "2026-12-06T03:00:00Z", id, abort, ok("Mesteriis", "public")), { code: "gh_repository" });
  await assert.rejects(publishGithubRelease(file, "2026-12-06T03:00:00Z", id, abort, ok()),
    (error: unknown) => error instanceof BackupFailure && error.code === "upload" && error.httpStatus === 422 && !error.message.includes("secret"));
});

test("причина словами: предел файла выпуска 2 ГиБ; прежние записи без предела — 64 МиБ, как раньше", () => {
  assert.equal(reasonText({ code: "too_large", sizeBytes: 2_147_483_648, limitBytes: 2_147_483_647 }), "снимок 2048,0 МиБ больше предела 2 ГиБ для загрузки в GitHub");
  assert.equal(reasonText({ code: "too_large", sizeBytes: 67_108_864 }), "снимок 64,0 МиБ больше предела 64 МиБ для загрузки в GitHub");
  assert.equal(reasonText({ code: "verify" }), "загруженный в GitHub файл не совпал с локальным снимком по размеру или хешу SHA-256 — копия не принята");
});

async function stand(t: Parameters<typeof root>[0]) {
  const dir = await root(t);
  const dbPath = join(dir, "data.db");
  const source = new DatabaseSync(dbPath);
  source.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);");
  t.after(() => source.close());
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger", dataDir: dir });
  t.after(() => harness.lifecycle.dispose());
  return { dir, dbPath, bb, harness };
}
const copy = { tag: `ledger-auto-20261206T030000Z-${id}`, releaseId: 7, sizeBytes: 8192, sha256: "a".repeat(64), hashChecked: true };
type History = { records: { status: string; reason?: unknown; release?: unknown; cleanup?: unknown; commit?: string }[] };

test("ночная копия: причина в журнале запусков и в ошибке расписания; при сбое ничего не удаляется; повтор; брошенные каталоги удалены", async t => {
  const { dir, dbPath, bb, harness } = await stand(t);
  // What an interrupted run leaves: its folder with the snapshot and the prepared request.
  await mkdir(join(dir, "run-old"), { recursive: true });
  await writeFile(join(dir, "run-old", "release.json"), "{}");
  let fail = true;
  let pruned = 0;
  registerGithubBackups(bb, bb, { enabled: true, dbPath, workDir: dir,
    async publish() {
      if (fail) throw new BackupFailure("upload", { httpStatus: 502 });
      return copy;
    },
    async prune() { pruned++; return { deleted: 2, failed: 0 }; } });
  await assert.rejects(() => harness.behavior.runSchedule("github-backup"), /Не удалось отправить резервную копию Ledger: GitHub не принял загрузку \(HTTP 502\)/u);
  const history = await harness.behavior.callRpc("backup.githubHistory", {}) as History;
  assert.deepEqual(history.records.map(row => [row.status, row.reason]), [["upload_failed", { code: "upload", httpStatus: 502 }]]);
  assert.equal(pruned, 0);
  assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("run-")), []);
  fail = false;
  await harness.behavior.runSchedule("github-backup");
  const after = await harness.behavior.callRpc("backup.githubHistory", {}) as History;
  assert.deepEqual(after.records.map(row => [row.status, row.release ?? null, row.cleanup ?? null]), [
    ["uploaded", { tag: copy.tag, sizeBytes: 8192 }, { code: "done", deleted: 2, failed: 0 }], ["upload_failed", null, null]]);
  assert.equal(pruned, 1);
});

test("сбой очистки не делает запуск сбойным: delete_failed и list_failed видны в записи; прежние записи с коммитом читаются как раньше", async t => {
  const { dir, dbPath, bb, harness } = await stand(t);
  const earlier = { id: "8d3f1c2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f", startedAt: "2026-12-01T03:00:00.000Z", status: "uploaded", commit: "b".repeat(40) };
  await bb.storage.kv.set("github-backup-history", [earlier]);
  let mode: "delete" | "list" = "delete";
  registerGithubBackups(bb, bb, { enabled: true, dbPath, workDir: dir, async publish() { return copy; },
    async prune() {
      if (mode === "list") throw new BackupFailure("bad_response");
      return { deleted: 1, failed: 2 };
    } });
  await harness.behavior.runSchedule("github-backup");
  mode = "list";
  await harness.behavior.runSchedule("github-backup");
  const history = await harness.behavior.callRpc("backup.githubHistory", {}) as History;
  assert.deepEqual(history.records.map(row => [row.status, row.cleanup ?? null, row.commit ?? null]), [
    ["uploaded", { code: "list_failed", deleted: 0, failed: 0 }, null],
    ["uploaded", { code: "delete_failed", deleted: 1, failed: 2 }, null],
    ["uploaded", null, "b".repeat(40)],
  ]);
});

// Review 1 of the second queue, finding 5: a copy checked by its size only (GitHub gave no SHA-256) is kept with a mark,
// and nothing old is deleted on it.
test("хеш не сверён: запись запуска с пометкой, очистка не выполняется", async t => {
  const { dir, dbPath, bb, harness } = await stand(t);
  let pruned = 0;
  registerGithubBackups(bb, bb, { enabled: true, dbPath, workDir: dir, async publish() { return { ...copy, hashChecked: false }; },
    async prune() { pruned++; return { deleted: 1, failed: 0 }; } });
  await harness.behavior.runSchedule("github-backup");
  const history = await harness.behavior.callRpc("backup.githubHistory", {}) as History;
  assert.deepEqual(history.records.map(row => [row.status, row.release, row.cleanup]), [
    ["uploaded", { tag: copy.tag, sizeBytes: 8192, hash: "unchecked" }, { code: "hash_unchecked", deleted: 0, failed: 0 }]]);
  assert.equal(pruned, 0);
});
