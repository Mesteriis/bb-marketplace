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
  const bad = identityProblem(m);
  if (bad !== null) return unreadable(bad);
  return storageOk({
    instanceUuid, nodeId: m.get("node_id") as string, clusterId: m.get("cluster_id") ?? null, role: m.get("role") as NodeRole,
    persistGen: Number(m.get("persist_gen")), keyState: m.get("key_state") as KeyState, restoredFrom: m.get("restored_from") ?? null,
  });
}

/**
 * Под каким идентификатором кластера проверяется подпись владельца (D867): `meta.cluster_id`, а у одиночного узла без него —
 * идентификатор экземпляра. Писать `cluster_id` одиночному нельзя: по его отсутствию такой узел узнаётся. Иная роль без
 * `cluster_id` — идентификатора нет, подпись не проверяется.
 */
export function proofClusterId(meta: Pick<MetaRecord, "clusterId" | "role" | "instanceUuid">): string | undefined {
  return meta.clusterId ?? (meta.role === "standalone" ? meta.instanceUuid : undefined);
}

/** Текст первой найденной порчи обязательных ключей идентичности; `null` — всё читается. */
function identityProblem(m: ReadonlyMap<string, string>): string | null {
  const role = m.get("role");
  const gen = m.get("persist_gen");
  const keyState = m.get("key_state");
  if (!m.has("node_id")) return "нет node_id";
  if (role === undefined || !isRole(role)) return "роль вне controller|participant|standalone";
  if (gen === undefined || !isGenText(gen)) return "persist_gen не целое неотрицательное число";
  if (keyState === undefined || !isKeyState(keyState)) return "key_state вне ok|key_missing";
  return null;
}

/** Десятичное целое в диапазоне safe integer: то же, что принимает `readMeta`. */
const isGenText = (v: string): boolean => /^\d+$/.test(v) && Number.isSafeInteger(Number(v));

/**
 * Закрытый перечень ключей разрешения на `breaking`-миграцию по копии (ADR-0002 §3, T325 п.7). Любой другой ключ
 * с префиксом `backup_` — `invalid_argument`. `runBackup` (после P8-02c) проверяет четвёрку `validateBackupMeta` до записи и пишет её одной транзакцией порта
 * (исключение C-STO-1); тип `BackupMetaCheck` служит результатом проверки.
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
 * Проверка ключа `backup_*` и значения без `Tx` (P3A-07c; её вызывает `putMeta`, её же вызывает `runBackup` до записи, P8-02c).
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

/**
 * Версия графа зависимостей кампании `task_graph_rev:<campaign_id>` (data-schema.md §1, §7a, C-DOM-1 Q9): каноническая
 * десятичная запись безопасного целого `0|[1-9]\d*`; нет ключа = «0». Колонки и миграции нет. Пишется только
 * `compareAndSetMeta` с шагом `next = expected + 1` (P3A-07e); `putMeta` этот ключ отвергает.
 */
export const GRAPH_REV_PREFIX = "task_graph_rev";
const isGraphRevKey = (key: string): boolean => key === GRAPH_REV_PREFIX || key.startsWith(`${GRAPH_REV_PREFIX}:`);
const isGraphRevText = (v: string): boolean => /^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v));
/** Алфавит `campaign_id` в служебном ключе: ASCII, поэтому 1…128 символов = 1…128 байт (R-02, T465). */
const CAMPAIGN_ID = /^[A-Za-z0-9_-]{1,128}$/;

function assertGraphRevKey(key: string): void {
  if (!key.startsWith(`${GRAPH_REV_PREFIX}:`) || !CAMPAIGN_ID.test(key.slice(GRAPH_REV_PREFIX.length + 1))) {
    throw new InvalidArgument(
      `Ключ meta.${key} не годится: ожидается task_graph_rev:<campaign_id>, campaign_id — [A-Za-z0-9_-], 1…128 байт.`,
      "meta_task_graph_key",
    );
  }
}

function assertGraphRevValue(key: string, value: string): void {
  if (!isGraphRevText(value)) {
    throw new InvalidArgument(`Недопустимое значение «${value}» для meta.${key}: версия графа — каноническая десятичная запись безопасного целого.`, "meta_task_graph_value");
  }
}

/** `next` — десятичные цифры в диапазоне безопасного целого (иначе `meta_task_graph_value`) ровно `expected + 1` (иначе `meta_task_graph_step`) и каноническая запись (иначе `meta_task_graph_value`). */
function assertGraphRevStep(key: string, expected: string, next: string): void {
  if (!/^\d+$/.test(next) || !Number.isSafeInteger(Number(next))) {
    throw new InvalidArgument(`Недопустимое значение «${next}» для meta.${key}: версия графа — каноническая десятичная запись безопасного целого.`, "meta_task_graph_value");
  }
  if (BigInt(next) !== BigInt(expected) + 1n) {
    throw new InvalidArgument(`Версия графа meta.${key} растёт на 1: ожидалось «${BigInt(expected) + 1n}», получено «${next}».`, "meta_task_graph_step");
  }
  // Величина верна, но запись может быть неканонической («03», «010»): в строку она не попадёт (T516, R-01).
  assertGraphRevValue(key, next);
}

function assertValid(key: string, value: string): void {
  if (key.startsWith("backup_")) return assertBackupKey(key, value);
  if (isGraphRevKey(key)) {
    assertGraphRevKey(key);
    throw new InvalidArgument(`Ключ meta.${key} пишется только через compareAndSetMeta (версия графа растёт на 1 условной записью).`, "meta_task_graph_cas_only");
  }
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

/**
 * Условная запись версии графа (P3A-07d, C-DOM-1 Q9): `UPDATE meta SET value=next WHERE key=? AND value=expected`.
 * Единственный путь записи ключа; `next` обязан быть `expected + 1` (P3A-07e, R-01): иначе `invalid_argument/meta_task_graph_step`.
 * `true` — значение было `expected` и стало `next`; `false` — другое значение, ничего не изменено (вызывающий отвечает
 * `rev_conflict`, повторяемо). Нет ключа = «0»: при `expected = "0"` ключ создаётся. Только ключи `task_graph_rev:<campaign_id>`;
 * ключ (алфавит `campaign_id` — `[A-Za-z0-9_-]`, 1…128 байт) и значения вне формата — `InvalidArgument` (откат единицы). `ctx` нужен для audit-полей создаваемой строки.
 */
export function compareAndSetMeta(tx: Tx, key: string, expected: string, next: string, ctx: MetaWriteContext): boolean {
  assertGraphRevKey(key);
  assertGraphRevValue(key, expected);
  assertGraphRevStep(key, expected, next);
  const updated = tx.run("UPDATE meta SET value = ?, updated_at = ? WHERE key = ? AND value = ?", [next, ctx.now, key, expected]);
  if (updated.changes > 0) return true;
  if (expected !== "0") return false;
  // Ключа нет (= «0»): вставка без перезаписи; существующее иное значение даёт 0 изменений.
  const created = tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING",
    [key, next, ctx.now, ctx.now, ctx.createdBy],
  );
  return created.changes > 0;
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
