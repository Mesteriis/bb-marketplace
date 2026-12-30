// Отметки сверки в `meta`: переживают перезапуск; хост не участвует.
import type { Tx } from "../../storage/unit-of-work.ts";

export const metaGet = (tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, key: string): string | undefined =>
  tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

export function metaSet(tx: Tx, key: string, value: string, now: number, by: string): void {
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [key, value, now, now, by]);
}

export const metaDelete = (tx: Tx, key: string): void => void tx.run("DELETE FROM meta WHERE key = ?", [key]);
