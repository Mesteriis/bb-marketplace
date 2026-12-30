// Безопасный режим (ADR-0002 §3): база новее кода или миграция запрещена → только чтение.
import { storageFail, type SqlReader, type StorageResult } from "./sql-port.ts";

/** Причины карантина при старте (ADR-0002 §5, ADR-0003 §3 п.2): тот же безопасный режим, одно состояние. */
export type QuarantineReason =
  | "db_rollback_detected"
  | "key_missing"
  | "instance_mismatch"
  | "kv_unreadable"
  | "identity_missing"
  | "meta_unreadable";

export type SafeModeReason = "schema_too_new" | "schema_unreadable" | "backup_required" | "breaking_held" | QuarantineReason;

export interface SchemaState {
  /** Версия схемы из `meta.schema_version`; 0 — база пуста (миграций ещё не было). */
  readonly version: number;
  readonly safeMode: boolean;
  readonly reason?: SafeModeReason;
}

const MESSAGES: Readonly<Record<SafeModeReason, string>> = {
  schema_too_new:
    "База данных новее, чем поддерживает эта версия Империума. Запись отключена, чтение работает. Установите прежнюю версию программы вместе с её базой или восстановите базу из резервной копии.",
  schema_unreadable:
    "Версию схемы базы данных не удалось прочитать. Запись отключена, чтение работает. Восстановите базу из резервной копии.",
  breaking_held: "Изменение схемы приостановлено до снятия карантина.",
  backup_required:
    "Для обновления схемы нужна проверенная резервная копия базы. Запись отключена, чтение работает. Сделайте и проверьте копию, затем перезапустите плагин.",
  db_rollback_detected:
    "База данных откатилась к более старому состоянию, чем помнит хост. Изменения отключены, чтение работает. Сверьте состояние с BB и дождитесь решения владельца.",
  key_missing:
    "Ключ узла отсутствует (например, после переустановки). Узел не активен, изменения отключены, чтение работает. Нужен новый допуск владельцем.",
  instance_mismatch:
    "Идентификатор экземпляра в базе не совпадает с записанным на хосте. Изменения отключены, чтение работает. Проверьте, что подключена своя база.",
  kv_unreadable:
    "Отметка поколения базы на хосте повреждена. Изменения отключены, чтение работает. Проверьте хранилище хоста и перезапустите плагин.",
  identity_missing:
    "В базе нет идентичности экземпляра. Изменения отключены, чтение работает. Создайте идентичность или восстановите базу из резервной копии.",
  meta_unreadable:
    "Запись идентичности экземпляра в базе повреждена. Изменения отключены, чтение работает. Восстановите базу из резервной копии.",
};

export const safeModeMessage = (reason: SafeModeReason): string => MESSAGES[reason];

export const safeModeError = (reason: SafeModeReason): StorageResult<never> =>
  storageFail("safe_mode", MESSAGES[reason], reason);

/** Читает `meta.schema_version`; сравнивает с версией, которую знает этот код. Ничего не пишет. */
export function evaluateSchemaState(reader: SqlReader, knownVersion: number): SchemaState {
  const hasMeta = reader.get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='meta'");
  if (!hasMeta) return { version: 0, safeMode: false };
  // `meta` без столбца `key` или `value` — повреждённая схема: безопасный режим, а не сырое исключение SQLite.
  const columns = reader.all<{ name: string }>("SELECT name FROM pragma_table_info('meta')").map((c) => c.name);
  if (!columns.includes("key") || !columns.includes("value")) return { version: 0, safeMode: true, reason: "schema_unreadable" };
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key='schema_version'");
  if (!row) return { version: 0, safeMode: false };
  if (!/^\d+$/.test(row.value)) return { version: 0, safeMode: true, reason: "schema_unreadable" };
  const version = Number(row.value);
  if (version > knownVersion) return { version, safeMode: true, reason: "schema_too_new" };
  return { version, safeMode: false };
}

export interface SafeModeState {
  /** Передаётся в `createUnitOfWork` как `getSafeMode`: единственный источник истины о запрете записи. */
  readonly current: () => SafeModeReason | null;
  /** Включает режим; уже включённый не заменяется (первая причина сохраняется). `true` — включён этим вызовом. */
  enter(reason: SafeModeReason): boolean;
}

export function createSafeModeState(initial: SafeModeReason | null = null): SafeModeState {
  let reason = initial;
  return {
    current: () => reason,
    enter(next) {
      if (reason !== null) return false;
      reason = next;
      return true;
    },
  };
}
