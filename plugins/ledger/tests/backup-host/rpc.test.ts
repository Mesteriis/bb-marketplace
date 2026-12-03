import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLedgerAccess, type LedgerScope } from "../../src/adapters/bb/access/index.ts";
import { registerBackupRoutes, type BackupTarget } from "../../src/adapters/bb/backup-host/index.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { addProject, setup } from "../server/fixture.ts";

const credential = "A".repeat(43);

async function fixture(t: TestContext, scopes: LedgerScope[] = ["git-backup"]) {
  const root = mkdtempSync(join(tmpdir(), "ledger-backup-host-"));
  const key = randomBytes(32);
  t.after(() => {
    key.fill(0);
    rmSync(root, { force: true, recursive: true });
  });
  const gitDir = join(root, "backup.git");
  const remote = join(root, "private.git");
  for (const dir of [gitDir, remote]) execFileSync("git", ["init", "-q", "--bare", dir]);
  const source = await setup(t);
  const target = await setup(t);
  const db = (profile: typeof source): ImportDatabase => {
    const storage = profile.bb.storage.database();
    return {
      exec: sql => storage.exec(sql),
      prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
    };
  };
  const mainDb = db(source);
  const targetDb = db(target);
  const primaryId = randomUUID();
  const targetId = randomUUID();
  const secondary: BackupTarget = { id: targetId, label: "Отдельный профиль", db: targetDb, occupied: false };
  let selected: BackupTarget | null = secondary;
  let keyAvailable = false;
  let shouldSend = false;
  let syncFails = false;
  let readCount = 0;
  let onKeyRead: (() => Promise<void>) | undefined;

  const { bb, harness } = createFakePluginHost({ pluginId: "ledger-backup-rpc-test" });
  t.after(() => harness.lifecycle.dispose());
  const access = registerLedgerAccess(bb, {
    sha256: createHash("sha256").update(credential).digest("hex"), scopes,
  });
  registerBackupRoutes({
    owner: createOwnerRpc(bb, access),
    access,
    actor: { role: "owner", id: "ledger-owner" },
    primaryId,
    db: mainDb,
    gitDir,
    async readKey() {
      readCount++;
      await onKeyRead?.();
      return keyAvailable ? key : null;
    },
    privateDestination: async () => shouldSend ? {
      async send(snapshotId, commit) {
        if (syncFails) throw new Error(remote);
        execFileSync("git", ["--git-dir", gitDir, "push", "-q", remote, `${commit}:refs/ledger-backups/${snapshotId}`]);
      },
    } : null,
    targets: {
      selected: async () => selected,
      find: async id => id === targetId ? secondary : null,
    },
  });
  const unlocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}` },
  });
  assert.equal(unlocked.status, 200);
  const { token } = await unlocked.json() as { token: string };
  const rpc = (method: string, input = {}) => harness.behavior.callRpc(`backup.${method}`, { token, ...input });
  const expense = { projectId: "fixture", id: "expense", supplier: "Учебный поставщик",
    category: "other", date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебный чек" };
  const sourceToken = await source.unlock();
  await addProject(source.rpc, sourceToken, expense.projectId);
  await source.rpc("expense_save", { token: sourceToken, ...expense });
  return {
    rpc, mainDb, targetDb, primaryId, targetId, remote, gitDir,
    reads: () => readCount,
    useKey: () => { keyAvailable = true; },
    setSelection: (value: BackupTarget | null) => { selected = value; },
    enableSync: () => { shouldSend = true; },
    failSync: (value: boolean) => { syncFails = value; },
    beforeKeyRead: (hook: () => Promise<void>) => { onKeyRead = hook; },
    revoke: () => access.revokeAll(),
    occupy: async () => {
      const targetToken = await target.unlock();
      await addProject(target.rpc, targetToken, expense.projectId);
      return target.rpc("expense_save", { token: targetToken, ...expense, id: "target-expense" });
    },
  };
}

test("RPC сохраняет, повторяет, отправляет и восстанавливает снимок без серверных данных в ответе", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.rpc("list"), []);
  assert.deepEqual(await f.rpc("activity"), []);
  assert.deepEqual(await f.rpc("status"), {
    status: { state: "idle" }, git: { state: "unavailable" },
    target: { state: "empty", id: f.targetId, label: "Отдельный профиль" },
  });
  await assert.rejects(f.rpc("save", { gitDir: f.gitDir, key: "external" }), { code: "invalid" });
  assert.equal(f.reads(), 0);
  const failed = await f.rpc("save") as { snapshotId: string };
  assert.deepEqual(failed, { state: "failed", snapshotId: failed.snapshotId, code: "key", retry: true });
  f.useKey();
  const { snapshotId } = failed;
  assert.deepEqual(await f.rpc("retry"), { state: "saved", snapshotId });
  const preview = await f.rpc("preview", { snapshotId }) as { capturedAt: string; counts: Record<string, number> };
  assert.equal(preview.counts.ledger_expenses, 1);
  assert.deepEqual(await f.rpc("list"), [{ snapshotId, capturedAt: preview.capturedAt }]);
  assert.deepEqual(await f.rpc("sync", { snapshotId }), { state: "unavailable" });
  f.enableSync();
  assert.equal((await f.rpc("status") as { git: { state: string } }).git.state, "ready");
  f.failSync(true);
  assert.deepEqual(await f.rpc("sync", { snapshotId }), { state: "failed", snapshotId });
  assert.equal((await f.rpc("status") as { git: { state: string } }).git.state, "failed");
  f.failSync(false);
  assert.deepEqual(await f.rpc("sync", { snapshotId }), { state: "synced", snapshotId });
  assert.match(execFileSync("git", ["--git-dir", f.remote, "show-ref"], { encoding: "utf8" }), new RegExp(snapshotId));
  const request = { snapshotId, targetId: f.targetId, confirmedSnapshotId: snapshotId };
  await assert.rejects(f.rpc("openRestored", { targetId: f.targetId }), { code: "not_found" });
  await assert.rejects(f.rpc("restore", { ...request, confirmedSnapshotId: randomUUID() }), { code: "invalid" });
  f.setSelection({ id: f.primaryId, label: "Основной", db: f.mainDb, occupied: false });
  await assert.rejects(f.rpc("restore", { ...request, targetId: f.primaryId }), { code: "conflict" });
  f.setSelection({ id: f.targetId, label: "Подмена", db: f.mainDb, occupied: false });
  await assert.rejects(f.rpc("restore", request), { code: "conflict" });
  f.setSelection({ id: f.targetId, label: "Отдельный", db: f.targetDb, occupied: false });
  assert.deepEqual(await f.rpc("restore", request), { targetId: f.targetId });
  assert.deepEqual(await f.rpc("restore", request), { targetId: f.targetId });
  const second = await f.rpc("save") as { snapshotId: string };
  await assert.rejects(f.rpc("restore", {
    ...request, snapshotId: second.snapshotId, confirmedSnapshotId: second.snapshotId,
  }), { code: "conflict" });
  f.setSelection(null);
  assert.deepEqual(await f.rpc("restore", request), { targetId: f.targetId });
  assert.deepEqual(await f.rpc("openRestored", { targetId: f.targetId }), { targetId: f.targetId });
  const activity = await f.rpc("activity") as { title: string; detail: string }[];
  assert.deepEqual(activity.map(({ title, detail }) => ({ title, detail })), [
    { title: "Резервная копия проверена", detail: snapshotId },
    { title: "Отдельная копия восстановлена", detail: snapshotId },
  ]);
  for (const db of [f.mainDb, f.targetDb]) {
    assert.equal(db.prepare("SELECT count(*) AS total FROM ledger_expenses").get()?.total, 1);
  }
});

test("действующая сессия без git-backup не читает ключ и не вызывает ни одного RPC", async t => {
  const f = await fixture(t, ["registry"]);
  for (const method of ["activity", "status", "list", "save", "retry", "preview", "sync", "restore", "openRestored"]) {
    await assert.rejects(f.rpc(method), { code: "forbidden" });
  }
  assert.equal(f.reads(), 0);
});

test("отзыв во время чтения ключа блокирует запись восстановленного профиля", async t => {
  const f = await fixture(t);
  f.useKey();
  const { snapshotId } = await f.rpc("save") as { snapshotId: string };
  f.beforeKeyRead(async () => f.revoke());
  await assert.rejects(f.rpc("restore", { snapshotId, targetId: f.targetId, confirmedSnapshotId: snapshotId }),
    { code: "forbidden" });
  assert.equal(f.targetDb.prepare("SELECT count(*) AS total FROM ledger_expenses").get()?.total, 0);
});

test("восстановление повторно проверяет пустоту SQLite после чтения ключа", async t => {
  const f = await fixture(t);
  f.useKey();
  const { snapshotId } = await f.rpc("save") as { snapshotId: string };
  f.beforeKeyRead(async () => { await f.occupy(); });
  await assert.rejects(f.rpc("restore", { snapshotId, targetId: f.targetId, confirmedSnapshotId: snapshotId }),
    { code: "conflict" });
  assert.deepEqual(f.targetDb.prepare("SELECT id FROM ledger_expenses").all().map(row => row.id), ["target-expense"]);
  await assert.rejects(f.rpc("openRestored", { targetId: f.targetId }), { code: "not_found" });
});
