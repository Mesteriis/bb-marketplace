// Ключ владельца в базе: состояние, отпечаток, годность открытого ключа и запись значения `meta`. Задаёт ключ смена защиты
// (`confirm-settings.ts`); сервер получает только открытый ключ и параметры KDF — фраза и seed сюда не приходят.
import { sha256Hex } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export type OwnerState = "unconfigured" | "configured" | "no_active_credential";

/**
 * Состояние владельца (M-11, одно понятие на весь модуль): записей `owner_credential` нет — `unconfigured`; есть действующий ключ —
 * `configured`; записи есть, но все отозваны — `no_active_credential` (достижимо только правкой БД; новая фраза из выключенной
 * защиты заводит действующий ключ).
 */
export function ownerState(reader: SqlReader): OwnerState {
  if (reader.get("SELECT 1 AS x FROM owner_credential LIMIT 1") === undefined) return "unconfigured";
  return reader.get("SELECT 1 AS x FROM owner_credential WHERE revoked_at IS NULL LIMIT 1") === undefined ? "no_active_credential" : "configured";
}

export const fingerprintOf = (publicKey: string): string => sha256Hex(publicKey).slice(0, 16);

const HEX = /^[0-9a-f]+$/;
export const publicKeyValid = (k: unknown): k is string => typeof k === "string" && k.length === 64 && HEX.test(k);

export function putMetaValue(tx: Tx, key: string, value: string, now: number, by: string): void {
  tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, now, now, by],
  );
}
