import { join } from "node:path";
import { readdirSync, statSync } from "node:fs";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { host, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";
import { makeTempDir, removeTempDirs } from "./support/backup-files.ts";

import { startImperium } from "../src/adapters/bb/imperium-start.ts";
import { startStorage } from "../src/adapters/bb/storage-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { computeEventHash, GENESIS_HASH } from "../src/core/storage/hash-chain.ts";
import { initIdentity } from "../src/core/storage/instance-identity.ts";
import { KNOWN_SCHEMA_VERSION, MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";

// Системное окно подставлено, команды и миграции идут через настоящий корень.
afterEach(async () => { await unloadAll(); vi.restoreAllMocks(); removeTempDirs(); });
afterAll(disposeStorageHosts);

it("панель делает копию и восстанавливает её только после одного подтверждения", async () => {
  const path = makeTempDir();
  const h = host(createStorageHost({ settings: { backupPath: path } }));
  const confirm = vi.fn(async () => "confirmed" as const);
  await start(h, { presence: { available: async () => ({ available: true }), confirm } });
  const port = sql(h);
  port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('backup-p', 'Раньше', 1, 1, 'seed')");
  const clock = vi.spyOn(Date, "now").mockReturnValue(1767225600000);
  expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
  const list = await h.callRpc("backup.list", {});
  expect(list).toMatchObject({ ok: true, value: { path, copies: [{ at: 1767225600000, compatible: true }] } });
  const cli = await h.callCli(["backups", "--json"]);
  expect(cli).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(cli.stdout)).toEqual(list);
  expect(list.value.sizes).toMatchObject({
    databaseBytes: expect.any(Number), backups: { totalBytes: expect.any(Number), oldest: { at: 1767225600000, bytes: expect.any(Number) } },
  });
  const archived = statSync(join(path, list.value.copies[0].name)).size;
  expect(list.value.sizes.backups).toEqual({ totalBytes: archived, oldest: { at: 1767225600000, bytes: archived } });
  const diagnostics = await h.callRpc("view.diagnostics", {});
  expect(diagnostics).toMatchObject({ ok: true, value: { sizes: list.value.sizes } });
  expect(JSON.parse((await h.callCli(["diagnostics", "--json"])).stdout)).toEqual(diagnostics);
  expect((await h.callCli(["diagnostics"])).stdout).toContain("Самая старая копия:");

  port.run("UPDATE project SET name = 'Теперь' WHERE id = 'backup-p'");
  const input = { name: list.value.copies[0].name };
  port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('backup-c', 'backup-p', 'Работа', 'active', 1, 1, 'seed')");
  expect(await h.callRpc("backup.restore", input)).toMatchObject({ ok: false, error: { code: "restore_active" } });
  expect(confirm).toHaveBeenCalledTimes(0);
  port.run("UPDATE campaign SET state = 'completed' WHERE id = 'backup-c'");
  clock.mockReturnValue(1767225601000);
  expect(await h.callRpc("backup.restore", input)).toEqual({ ok: true });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(port.get("SELECT name FROM project WHERE id = 'backup-p'")).toEqual({ name: "Раньше" });
  expect((await h.callRpc("backup.list", {})).value.copies.map((copy: { at: number }) => copy.at)).toEqual([1767225601000, 1767225600000]);
});

it("обрыв записи новой копии оставляет предыдущую проверенную копию доступной после перезапуска", async () => {
  const path = makeTempDir();
  let armed = false;
  let interrupted = false;
  const storage = createStorageHost({ settings: { backupPath: path }, beforeWrite(sql, args) {
    if (!armed || !sql.includes("'backup'") || !args.flat().includes("backup_last_sha256")) return;
    armed = false;
    interrupted = true;
    throw new Error("Сбой внутри записи резервной копии");
  } });
  const h = host(storage);
  const confirm = vi.fn(async () => "confirmed" as const);
  const parts = { presence: { available: async () => ({ available: true as const }), confirm } };
  await start(h, parts);
  sql(h).run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('backup-p', 'Раньше', 1, 1, 'seed')");
  const clock = vi.spyOn(Date, "now").mockReturnValue(1767225600000);
  expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
  const first = (await h.callRpc("backup.list", {})).value.copies[0].name;
  const recorded = sql(h).all("SELECT key,value FROM meta WHERE key LIKE 'backup_last_%' ORDER BY key");
  expect(recorded).toHaveLength(3);
  clock.mockReturnValue(1767225601000);
  armed = true;
  expect(await h.callRpc("backup.make", {})).toMatchObject({ ok: false, error: { code: "record_failed" } });
  expect(interrupted).toBe(true);
  expect(sql(h).all("SELECT key,value FROM meta WHERE key LIKE 'backup_last_%' ORDER BY key")).toEqual(recorded);
  await h.unload();
  const restarted = host(storage);
  await start(restarted, parts);
  const { copies } = (await restarted.callRpc("backup.list", {})).value;
  expect(copies).toMatchObject([{ name: first, at: 1767225600000, compatible: true }]);
  sql(restarted).run("UPDATE project SET name = 'Теперь' WHERE id = 'backup-p'");
  clock.mockReturnValue(1767225602000);
  expect(await restarted.callRpc("backup.restore", { name: copies[0].name })).toEqual({ ok: true });
  expect(sql(restarted).get("SELECT name FROM project WHERE id = 'backup-p'")).toEqual({ name: "Раньше" });
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("суточное расписание включается на сервере и учитывает выключатель", async () => {
  const path = makeTempDir();
  const storage = createStorageHost({ settings: { backupPath: path, backupDaily: false } });
  const h = host(storage);
  const schedule = vi.fn<(name: string, cron: string, run: () => Promise<void>) => void>();
  Object.assign(h.bb, { background: { schedule } });
  await start(h);
  expect(schedule).toHaveBeenCalledWith("imperium-backup", "0 * * * *", expect.any(Function));
  const daily = schedule.mock.calls[0]![2];
  await daily();
  expect((await h.callRpc("backup.list", {})).value.copies).toEqual([]);
  await storage.settings.experimental_set({ backupDaily: true });
  const clock = vi.spyOn(Date, "now").mockReturnValue(1767225600000);
  await daily();
  clock.mockReturnValue(1767229199999);
  await daily();
  expect((await h.callRpc("backup.list", {})).value.copies.map((copy: { at: number }) => copy.at)).toEqual([1767225600000]);
});

it("при отказе копии RPC показывает причину и путь, повтор после исправления завершает обновление", async () => {
  const storage = createStorageHost({ settings: { backupPath: "копии" } });
  const sql = createHostSql(storage.storage);
  const old = startStorage({ ...sql, defs: MIGRATION_DEFS.filter(({ version }) => version <= 8), now: () => 1, backup: null, quarantine: null, register: () => undefined });
  if (!old.ok) throw new Error(old.error.message);
  expect(initIdentity(old.value.uow, { newId: () => "node-backup", now: () => 1, createdBy: "system" }).ok).toBe(true);
  const legacyHash = computeEventHash({
    prevHash: GENESIS_HASH, id: "legacy-event", originNodeId: "node-backup", originSeq: 1, action: "test", entityRefs: [], payload: null,
  });
  sql.port.run("INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,prev_hash,hash,action,result,created_at,updated_at,created_by) VALUES ('legacy-event','node-backup',1,1,1,'observed',?,?,'test','ok',1,1,'t')", [GENESIS_HASH, legacyHash]);
  const h = host(storage);
  const boot = await startImperium(h.bb, { ...imperiumParts, presence: { available: async () => ({ available: true }), confirm: async () => "confirmed" } });
  expect(boot.status()).toMatchObject({ outcome: "safe_mode", reason: "backup_required" });
  expect(await h.callRpc("backup.startup", {})).toEqual({
    ok: true, value: { path: "копии", issue: "Для копии перед обновлением схемы укажите абсолютный путь." },
  });
  await expect(h.callRpc("backup.startup", {}, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
  expect(await h.callRpc("backup.retry_startup", {})).toMatchObject({ ok: true, value: { path: "копии" } });
  const good = makeTempDir();
  await storage.settings.experimental_set({ backupPath: good });
  expect(await h.callRpc("backup.retry_startup", {})).toEqual({ ok: true, value: null });
  expect(boot.status()).toMatchObject({ outcome: "ready", journal: "ok" });
  expect(await h.callRpc("backup.list", {})).toMatchObject({ ok: true, value: { path: good, copies: [{ compatible: false }] } });
});

it("исправную копию можно вернуть с повреждённым журналом в текущей базе", async () => {
  const path = makeTempDir();
  const storage = createStorageHost({ settings: { backupPath: path, backupKeep: 1 } });
  const h = host(storage);
  const confirm = vi.fn(async () => "confirmed" as const);
  const parts = { presence: { available: async () => ({ available: true as const }), confirm } };
  await start(h, parts);
  const port = sql(h);
  const clock = vi.spyOn(Date, "now").mockReturnValue(1767225600000);
  expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
  const first = (await h.callRpc("backup.list", {})).value.copies[0].name;
  port.run("INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,hash,action,result,created_at,updated_at,created_by) VALUES ('broken-backup','n-test',1,1,1,'observed','broken','test','ok',1,1,'t')");
  clock.mockReturnValue(1767225601000);
  await h.unload();
  const recovery = host(storage);
  const started = await start(recovery, parts);
  expect(started.status().journal).toBe("down");
  expect(await recovery.callRpc("backup.restore", { name: first })).toEqual({ ok: true });
  expect(started.status().journal).toBe("ok");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(port.get("SELECT id FROM event WHERE id = 'broken-backup'")).toBeUndefined();
  const { copies } = (await recovery.callRpc("backup.list", {})).value;
  expect(copies).toMatchObject([{ at: 1767225601000, damaged: true, compatible: false }, { at: 1767225600000, compatible: true }]);
  expect(await recovery.callRpc("backup.restore", { name: copies[0].name })).toMatchObject({ ok: false, error: { code: "journal_invalid" } });
  expect(confirm).toHaveBeenCalledTimes(1);
  sql(recovery).run("ATTACH DATABASE ? AS held_copy", [`${path}/${copies[0].name}`]);
  try {
    expect(sql(recovery).get("SELECT hash FROM held_copy.event WHERE id = 'broken-backup'")).toEqual({ hash: "broken" });
  } finally {
    sql(recovery).run("DETACH DATABASE held_copy");
  }
});

it("после отказа сверки транспорт закрыт, повтор сверяет заново и завершает запуск", async () => {
  const storage = createStorageHost({ settings: { backupPath: "копии" } });
  const sql = createHostSql(storage.storage);
  const old = startStorage({ ...sql, defs: MIGRATION_DEFS.slice(0, -1), now: () => 1, backup: null, quarantine: null, register: () => undefined });
  if (!old.ok) throw new Error(old.error.message);
  expect(initIdentity(old.value.uow, { newId: () => "node-backup", now: () => 1, createdBy: "system" }).ok).toBe(true);
  const h = host(storage);
  const attempts = vi.fn(async () => {
    expect(h.rpcNames()).toEqual(["backup.retry_startup", "backup.startup"]);
    expect(h.toolNames()).toEqual([]);
  });
  const artifacts = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("сверка артефактов")).mockResolvedValue(undefined);
  const boot = await startImperium(h.bb, { ...imperiumParts, reconcile: { attempts, artifacts } });
  expect(boot.status()).toMatchObject({ outcome: "safe_mode", reason: "backup_required" });
  await storage.settings.experimental_set({ backupPath: makeTempDir() });

  expect(await h.callRpc("backup.retry_startup", {})).toMatchObject({ ok: true, value: { issue: "Не удалось завершить сверку при запуске Империума. Подробности в журнале плагина." } });
  expect(boot.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
  expect({ rpc: h.rpcNames(), tools: h.toolNames() }).toEqual({ rpc: ["backup.retry_startup", "backup.startup"], tools: [] });
  expect([attempts.mock.calls.length, artifacts.mock.calls.length]).toEqual([1, 1]);

  expect(await h.callRpc("backup.retry_startup", {})).toEqual({ ok: true, value: null });
  expect([attempts.mock.calls.length, artifacts.mock.calls.length]).toEqual([2, 2]);
  expect(boot.status()).toMatchObject({ outcome: "ready" });
  expect(h.rpcNames()).toContain("backup.list");
  expect(h.toolNames()).toEqual(["imperium_architecture", "imperium_change_classify", "imperium_idea_add", "imperium_live", "imperium_result_report", "imperium_review_verify", "imperium_task_transition"]);
});

it("выгрузка во время проверки перед повтором не создаёт копию и не применяет миграции", async () => {
  const storage = createStorageHost({ settings: { backupPath: "копии" } });
  const sql = createHostSql(storage.storage);
  const old = startStorage({ ...sql, defs: MIGRATION_DEFS.filter(({ version }) => version <= 8), now: () => 1, backup: null, quarantine: null, register: () => undefined });
  if (!old.ok) throw new Error(old.error.message);
  expect(initIdentity(old.value.uow, { newId: () => "node-backup", now: () => 1, createdBy: "system" }).ok).toBe(true);
  const h = host(storage);
  await startImperium(h.bb, imperiumParts);
  const path = makeTempDir();
  await storage.settings.experimental_set({ backupPath: path });
  const storageCalls = vi.spyOn(storage.storage, "database");
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const readSettings = storage.settings.get;
  vi.spyOn(storage.settings, "get").mockImplementation(async () => {
    entered();
    await waiting;
    return readSettings();
  });
  const retry = h.callRpc("backup.retry_startup", {});
  await reading;
  const unloading = h.unload();
  release();
  await Promise.all([unloading, retry]);
  expect(storageCalls).not.toHaveBeenCalled();
  expect(sql.port.get("SELECT value FROM meta WHERE key = 'schema_version'")).toEqual({ value: "8" });
  expect(readdirSync(path)).toEqual([]);
});

it.each([{ from: 19, snapshot: "19" }, { from: 23, snapshot: "23" }])(
  "перед переходом с $from на текущую схему сохраняет резервную копию, прежний код входит в безопасный режим",
  async ({ from, snapshot }) => {
  const path = makeTempDir();
  const storage = createStorageHost({ settings: { backupPath: path, backupDaily: false } });
  const sql = createHostSql(storage.storage);
  const old = MIGRATION_DEFS.filter(({ version }) => version <= from);
  const begun = startStorage({ ...sql, defs: old, now: () => 1, backup: null, quarantine: null, register: () => undefined });
  if (!begun.ok) throw new Error(begun.error.message);
  expect(initIdentity(begun.value.uow, { newId: () => "node-backup", now: () => 1, createdBy: "system" }).ok).toBe(true);
  sql.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('before-0410','Проект',1,1,'seed')");
  const h = host(storage);
  await start(h);
  expect(sql.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: String(KNOWN_SCHEMA_VERSION) });
  const { copies } = (await h.callRpc("backup.list", {})).value;
  expect(copies).toHaveLength(1);
  expect(copies[0]).toMatchObject({ compatible: false });
  sql.port.run("ATTACH DATABASE ? AS held_copy", [join(path, copies[0].name)]);
  try {
    expect(sql.port.get("SELECT value FROM held_copy.meta WHERE key='schema_version'")).toEqual({ value: snapshot });
    expect(sql.port.get("SELECT name FROM held_copy.project WHERE id='before-0410'")).toEqual({ name: "Проект" });
  } finally { sql.port.run("DETACH DATABASE held_copy"); }
  await h.unload();
  const back = startStorage({ ...sql, defs: old, now: () => 2, backup: null, quarantine: null, register: () => undefined });
  expect(back.ok && back.value.outcome).toEqual({ status: "safe_mode", schemaVersion: KNOWN_SCHEMA_VERSION, reason: "schema_too_new" });
  expect(back.ok && back.value.uow.run(tx => tx.run("DELETE FROM project"))).toMatchObject({ ok: false, error: { code: "safe_mode", reason: "schema_too_new" } });
  expect(sql.port.get("SELECT name FROM project WHERE id='before-0410'")).toEqual({ name: "Проект" });
  expect(sql.port.get("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });
});


it("режим переживает повторную загрузку и попадает в резервную копию", async () => {
  const path = makeTempDir();
  const storage = createStorageHost({ settings: { backupPath: path } });
  const h = host(storage);
  const parts = { presence: { available: async () => ({ available: true as const }), confirm: async () => "confirmed" as const } };
  await start(h, parts);
  const port = sql(h);
  port.run("INSERT INTO campaign (id,title,state,created_at,updated_at,created_by) VALUES ('invoice','История счетов','active',1,1,'seed')");
  port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,finish_started,created_at,updated_at,created_by)
    VALUES ('invoice','fixture',1,'imperium/invoice','running',1,1,1,'seed')`);
  expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
  const copy = (await h.callRpc("backup.list", {})).value.copies[0].name;
  await h.unload();
  const restarted = host(storage);
  await start(restarted, parts);
  const reopened = sql(restarted);
  expect(reopened.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='invoice'")).toEqual({ state: "running", finish_started: 1 });
  reopened.run("UPDATE pipeline_run SET state='stopped',finish_started=0 WHERE campaign_id='invoice'");
  expect(await restarted.callRpc("backup.restore", { name: copy })).toEqual({ ok: true });
  expect(reopened.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='invoice'")).toEqual({ state: "paused", finish_started: 0 });
});
