// Запись `meta` (data-schema.md §1): идентичность экземпляра, роль, поколение, состояние ключа.
// Все значения — строки; `persist_gen` — десятичное целое. Создание и повтор — instance-identity.ts.
import { storageFail, storageOk, type SqlReader, type StorageResult } from "./sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "./unit-of-work.ts";

export const NODE_ROLES = ["controller", "participant", "standalone"] as const;
export type NodeRole = (typeof NODE_ROLES)[number];
export const KEY_STATES = ["ok", "key_missing"] as const;
export type KeyState = (typeof KEY_STATES)[number];

export interface MetaRecord {
  readonly instanceUuid: string;
  readonly nodeId: string;
  readonly clusterId: string | null;
  readonly role: NodeRole;
  readonly persistGen: number;
  readonly keyState: KeyState;
  /** Описание обнаруженного или объявленного восстановления (JSON-строка); `null` — не восстанавливались. */
  readonly restoredFrom: string | null;
}

export interface MetaWriteContext {
  readonly now: number;
  readonly createdBy: string;
}

const unreadable = (detail: string): StorageResult<never> =>
  storageFail("invalid_argument", `Запись meta повреждена: ${detail}. Идентичность экземпляра не прочитана.`, "meta_unreadable");

const isRole = (v: string): v is NodeRole => (NODE_ROLES as readonly string[]).includes(v);
const isKeyState = (v: string): v is KeyState => (KEY_STATES as readonly string[]).includes(v);

/** `null` — идентичность ещё не создана (нет `instance_uuid`). */
export function readMeta(reader: SqlReader): StorageResult<MetaRecord | null> {
  const rows = reader.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN ('instance_uuid','node_id','cluster_id','role','persist_gen','key_state','restored_from')",
  );
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const instanceUuid = m.get("instance_uuid");
  if (instanceUuid === undefined) return storageOk(null);
  const nodeId = m.get("node_id");
  const role = m.get("role");
  const gen = m.get("persist_gen");
  const keyState = m.get("key_state");
  if (nodeId === undefined) return unreadable("нет node_id");
  if (role === undefined || !isRole(role)) return unreadable("роль вне controller|participant|standalone");
  if (gen === undefined || !isGenText(gen)) return unreadable("persist_gen не целое неотрицательное число");
  if (keyState === undefined || !isKeyState(keyState)) return unreadable("key_state вне ok|key_missing");
  return storageOk({
    instanceUuid, nodeId, clusterId: m.get("cluster_id") ?? null, role, persistGen: Number(gen), keyState, restoredFrom: m.get("restored_from") ?? null,
  });
}

/** Десятичное целое в диапазоне safe integer: то же, что принимает `readMeta`. */
const isGenText = (v: string): boolean => /^\d+$/.test(v) && Number.isSafeInteger(Number(v));

/**
 * Закрытый перечень ключей разрешения на `breaking`-миграцию по копии (ADR-0002 §3, T325 п.7). Любой другой ключ
 * с префиксом `backup_` — `invalid_argument`. `runBackup` пишет эту четвёрку одной транзакцией порта (исключение C-STO-1).
 */
export const BACKUP_META_KEYS = ["backup_last_file", "backup_last_sha256", "backup_last_verified_at", "backup_verified_for_version"] as const;
export type BackupMetaKey = (typeof BACKUP_META_KEYS)[number];

const isBackupKey = (key: string): key is BackupMetaKey => (BACKUP_META_KEYS as readonly string[]).includes(key);

/** Формат значения ключа `backup_*`; `null` — допустимо, иначе текст причины. */
function backupValueProblem(key: BackupMetaKey, value: string): string | null {
  switch (key) {
    case "backup_verified_for_version":
      // То же правило, что у раннера (migrate.ts: сравнение с `String(version)`): каноническая запись безопасного целого.
      return /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? null : "версия — каноническая десятичная запись безопасного целого";
    case "backup_last_verified_at":
      return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? null : "отметка времени — целое число миллисекунд";
    default:
      return value.trim().length > 0 ? null : "значение не должно быть пустым (как у читателя разрешения)";
  }
}

export type BackupMetaCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "meta_backup_key" | "meta_backup_value"; readonly message: string };

/**
 * Проверка ключа `backup_*` и значения без `Tx` (P3A-07c; её вызывает `putMeta`, а `runBackup` перейдёт на неё в P8-02c).
 * Ключ вне закрытого перечня и значение не по формату — отказ с причиной и русским текстом.
 */
export function validateBackupMeta(key: string, value: string): BackupMetaCheck {
  if (!isBackupKey(key)) return { ok: false, reason: "meta_backup_key", message: `Ключ meta.${key} не входит в перечень backup_*: запись отвергнута.` };
  const problem = backupValueProblem(key, value);
  if (problem !== null) return { ok: false, reason: "meta_backup_value", message: `Недопустимое значение «${value}» для meta.${key}: ${problem}.` };
  return { ok: true };
}

function assertBackupKey(key: string, value: string): void {
  const check = validateBackupMeta(key, value);
  if (!check.ok) throw new InvalidArgument(check.message, check.reason);
}

function assertValid(key: string, value: string): void {
  if (key.startsWith("backup_")) return assertBackupKey(key, value);
  const ok = key === "role" ? isRole(value) : key === "key_state" ? isKeyState(value) : key === "persist_gen" ? isGenText(value) : true;
  if (!ok) throw new Error(`Недопустимое значение «${value}» для meta.${key}: запись отвергнута.`);
}

/** Вставляет или обновляет ключ; `created_*` при обновлении не меняются. Словарные ключи проверяются (исключение — откат единицы); `backup_*` — по закрытому перечню (`invalid_argument`). */
export function putMeta(tx: Tx, key: string, value: string, ctx: MetaWriteContext): void {
  assertValid(key, value);
  tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, ctx.now, ctx.now, ctx.createdBy],
  );
}

function setChecked(uow: UnitOfWork, key: string, value: string, valid: boolean, what: string, ctx: MetaWriteContext): StorageResult<void> {
  if (!valid) return storageFail("invalid_argument", `Недопустимое значение «${value}»: ${what}.`);
  return uow.run((tx) => putMeta(tx, key, value, ctx));
}

export const setRole = (uow: UnitOfWork, role: string, ctx: MetaWriteContext): StorageResult<void> =>
  setChecked(uow, "role", role, isRole(role), "роль — controller, participant или standalone", ctx);

export const setKeyState = (uow: UnitOfWork, state: string, ctx: MetaWriteContext): StorageResult<void> =>
  setChecked(uow, "key_state", state, isKeyState(state), "состояние ключа — ok или key_missing", ctx);

/**
 * Увеличивает `persist_gen` на 1 в транзакции вызывающего — той же, что меняет `outbox`, `remote_dispatch` или
 * `execution_attempt` (ADR-0002 §5). Зеркало в kv пишет вызывающий ПОСЛЕ коммита (`mirrorPersistGen`).
 */
export function bumpPersistGen(tx: Tx, now: number): number {
  const r = tx.run(
    "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = ? WHERE key = 'persist_gen'",
    [now],
  );
  if (r.changes === 0) throw new Error("meta.persist_gen отсутствует: идентичность экземпляра не создана (initIdentity).");
  const row = tx.get<{ value: string }>("SELECT value FROM meta WHERE key = 'persist_gen'");
  return Number(row?.value);
}
