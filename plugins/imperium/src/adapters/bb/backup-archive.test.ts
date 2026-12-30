import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "../../core/storage/migrations/0001-initial.ts";
import { createBackupArchive } from "./backup-archive.ts";
import * as hostBackup from "./backup.ts";

afterEach(() => { vi.restoreAllMocks(); removeTempDirs(); });

it("суточная копия, очередь проверенных копий и права сохраняются между запусками", () => {
  const { port } = createTestStorage();
  const dir = makeTempDir();
  const pluginDir = makeTempDir();
  let now = 1_767_225_600_000;
  const open = () => createBackupArchive({ port, path: dir, pluginDirs: [pluginDir], now: () => now, keep: 2, safeMode: () => null });
  port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
  port.run("INSERT INTO meta VALUES ('schema_version','1',1,1,'t'),('instance_uuid','backup-test-node',1,1,'t')");
  writeFileSync(`${dir}/не-копия.db`, "сохранить");
  open().daily();
  expect(open().list()).toMatchObject([{ at: 1767225600000 }]);
  expect(statSync(`${dir}/imperium-backupte-20260101T000000000Z-v1.db`).mode & 0o777).toBe(0o600);
  now = 1_767_311_999_999;
  open().daily();
  expect(open().list()).toHaveLength(1);
  now = 1_767_312_000_000;
  open().daily();
  now = 1_767_398_400_000;
  open().daily();
  expect(open().list().map(({ at }) => at)).toEqual([1767398400000, 1767312000000]);
  expect(() => statSync(`${dir}/imperium-backupte-20260101T000000000Z-v1.db`)).toThrow();
  expect(statSync(`${dir}/не-копия.db`).isFile()).toBe(true);
});

it("восстанавливает снимок на открытом подключении и сохраняет состояние перед заменой", () => {
  const { port } = createTestStorage();
  const dir = makeTempDir();
  const pluginDir = makeTempDir();
  let now = 1_767_225_600_000;
  const archive = createBackupArchive({ port, path: dir, pluginDirs: [pluginDir], now: () => now, keep: 2, safeMode: () => null });
  port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
  port.run("INSERT INTO meta VALUES ('schema_version','1',1,1,'t'),('instance_uuid','backup-test-node',1,1,'t'),('persist_gen','3',1,1,'t')");
  port.run("CREATE TABLE event (origin_node_id TEXT)");
  port.run("CREATE TABLE specimen (value TEXT)");
  port.run("INSERT INTO specimen VALUES ('до')");
  port.run("CREATE TRIGGER specimen_guard BEFORE DELETE ON specimen BEGIN SELECT RAISE(ABORT, 'guard'); END");
  expect(archive.make()).toMatchObject({ ok: true });
  port.run("UPDATE specimen SET value = 'после'");
  port.run("UPDATE meta SET value = '8' WHERE key = 'persist_gen'");
  now += 1_000;
  expect(archive.restore("imperium-backupte-20260101T000000000Z-v1.db")).toMatchObject({ ok: true });
  expect(port.get("SELECT value FROM specimen")).toEqual({ value: "до" });
  expect(port.get("SELECT value FROM meta WHERE key = 'persist_gen'")).toEqual({ value: "8" });
  expect(() => port.run("DELETE FROM specimen")).toThrow();
  expect(archive.list().map(({ at }) => at)).toEqual([1767225601000, 1767225600000]);
});

function fixture(keep = 1, log = vi.fn<(line: string) => void>()) {
  const { port } = createTestStorage();
  const dir = makeTempDir();
  const pluginDir = makeTempDir();
  for (const sql of INITIAL_MIGRATION.statements) port.run(sql);
  port.run("INSERT INTO meta VALUES ('instance_uuid','backup-test-node',1,1,'t')");
  let now = 1767225600000;
  const open = () => createBackupArchive({ port, path: dir, pluginDirs: [pluginDir], now: () => now, keep, safeMode: () => null, log });
  return { port, dir, open, log, time: (value: number) => { now = value; } };
}

it("при отказе восстановления сохраняет выбранную и страховочную копии при лимите 1", () => {
  const { port, dir, open, time } = fixture();
  const archive = open();
  expect(archive.make()).toMatchObject({ ok: true });
  const selected = archive.list()[0]!.name;
  port.run("CREATE TABLE newer_shape (value TEXT)");
  time(1767225601000);
  expect(archive.restore(selected)).toMatchObject({ ok: false, error: { code: "restore_failed" } });
  expect(existsSync(`${dir}/${selected}`)).toBe(true);
  expect(open().list().map(({ at }) => at)).toEqual([1767225601000, 1767225600000]);
});

it("копия с нарушенной цепочкой журнала не вытесняет прежнюю", () => {
  const { port, open, time } = fixture();
  expect(open().make()).toMatchObject({ ok: true });
  port.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, hash, action, result, created_at, updated_at, created_by) VALUES ('ev','n1',1,1,1,'observed','broken','test','ok',1,1,'t')");
  time(1767225601000);
  expect(open().make()).toMatchObject({ ok: false, error: { code: "journal_invalid" } });
  expect(open().list().map(({ at }) => at)).toEqual([1767225600000]);
});

it("после перевода часов назад суточная копия остаётся последней даже при лимите 1", () => {
  const { port, open, time } = fixture();
  expect(open().daily()).toMatchObject({ ok: true });
  time(1767225599000);
  expect(open().daily()).toMatchObject({ ok: true });
  expect(open().list().map(({ at }) => at)).toEqual([1767225599000]);
  time(1767225600000);
  expect(open().daily()).toBeUndefined();
  // Ручная копия с теми же часами после перезапуска не сталкивается с уже созданной.
  expect(open().make()).toMatchObject({ ok: true });
  expect(open().make()).toMatchObject({ ok: true });
  expect(port.get("SELECT value FROM meta WHERE key='backup_last_verified_at'")).toEqual({ value: "1767225600000" });
});

it("суточная копия заменяет негодный снимок, а очистка оставляет подменённый файл", () => {
  const { dir, open, time } = fixture();
  expect(open().daily()).toMatchObject({ ok: true });
  const target = `${dir}/${open().list()[0]!.name}`;
  writeFileSync(target, "чужой файл");
  time(1767225601000);
  expect(open().daily()).toMatchObject({ ok: true });
  expect(open().list().map(({ at }) => at)).toEqual([1767225601000]);
  expect(readFileSync(target, "utf8")).toBe("чужой файл");
});

it("очистка по лимиту не удаляет подмену вчерашнего снимка", () => {
  const { dir, open, time } = fixture();
  expect(open().daily()).toMatchObject({ ok: true });
  const target = `${dir}/${open().list()[0]!.name}`;
  const foreign = Buffer.alloc(statSync(target).size, 65);
  writeFileSync(target, foreign);
  time(1767312000000);
  expect(open().daily()).toMatchObject({ ok: true });
  expect(readFileSync(target)).toEqual(foreign);
});

it("восстановление снимает незавершённые остановки и архивирование", () => {
  const { port, open, time } = fixture();
  port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by) VALUES ('s','thread.stop','idempotent','{}','stop','pending',1,1,'t'), ('a','thread.archive','idempotent','{}','archive','pending',1,1,'t')");
  expect(open().make()).toMatchObject({ ok: true });
  const selected = open().list()[0]!.name;
  port.run("UPDATE outbox SET state = 'done'");
  time(1767225601000);
  expect(open().restore(selected)).toMatchObject({ ok: true });
  expect(port.all("SELECT id,state,last_error FROM outbox ORDER BY id")).toEqual([
    { id: "a", state: "cancelled", last_error: "backup_restored" },
    { id: "s", state: "cancelled", last_error: "backup_restored" },
  ]);
});

it("потеря последней копии требует новой сразу, хотя предыдущая ещё свежая", () => {
  const { dir, open, time } = fixture(2);
  expect(open().make()).toMatchObject({ ok: true });
  time(1767225601000);
  expect(open().make()).toMatchObject({ ok: true });
  rmSync(`${dir}/${open().list()[0]!.name}`);
  time(1767225602000);
  expect(open().daily()).toMatchObject({ ok: true });
  expect(open().list().map(({ at }) => at)).toEqual([1767225602000, 1767225600000]);
});

it.each([
  [671_088_640, [7, 6, 5, 4, 3, 1, 0], 4_697_620_480, "по числу копий"],
  [1_073_741_824, [7, 6, 5, 1, 0], 5_368_709_120, "по объёму"],
  [2_147_483_648, [7, 6, 5, 1, 0], 10_737_418_240, "по объёму"],
])("ротация копий размером %i байт хранит ручную и предмиграционную", (size, days, total, reason) => {
  const { dir, open, time, log } = fixture(7);
  const files = hostBackup.createBackupFiles();
  vi.spyOn(hostBackup, "createBackupFiles").mockReturnValue({ ...files, size: () => size });
  expect(open().make()).toMatchObject({ ok: true });
  time(1767312000000);
  const copy = open().make();
  if (!copy.ok) throw new Error(copy.error.message);
  open().recordMigration(copy.value);
  expect(open().list().map(({ kind }) => kind)).toEqual(["migration", "manual"]);
  for (let day = 2; day <= 7; day += 1) {
    time(1767225600000 + day * 86_400_000);
    expect(open().daily()).toMatchObject({ ok: true });
  }
  expect(open().list().map(({ at }) => (at - 1767225600000) / 86_400_000)).toEqual(days);
  expect(open().sizes()).toEqual({ totalBytes: total, oldest: { at: 1767225600000, bytes: size } });
  expect(readdirSync(dir).filter((name) => name.endsWith(".db"))).toHaveLength(days.length);
  expect(log.mock.calls.flat().join(" ")).toContain(reason);
});
