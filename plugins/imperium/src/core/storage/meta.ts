// Запись `meta` (data-schema.md §1): идентичность экземпляра, роль, поколение, состояние ключа.
// Все значения — строки; `persist_gen` — десятичное целое. Создание и повтор — instance-identity.ts.
import { storageFail, storageOk, type SqlReader, type StorageResult } from "./sql-port.ts";
import type { Tx, UnitOfWork } from "./unit-of-work.ts";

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

function assertValid(key: string, value: string): void {
  const ok = key === "role" ? isRole(value) : key === "key_state" ? isKeyState(value) : key === "persist_gen" ? isGenText(value) : true;
  if (!ok) throw new Error(`Недопустимое значение «${value}» для meta.${key}: запись отвергнута.`);
}

/** Вставляет или обновляет ключ; `created_*` при обновлении не меняются. Словарные ключи проверяются (исключение — откат единицы). */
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
