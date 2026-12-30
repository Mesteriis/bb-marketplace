// Что из сделанного в копии автора не вошло в ветку карточки (ревью T1590): называется проверяющему в поручении и в шаге
// карточки. Запись — в `meta`, на карточку; следующая фиксация её заменяет.
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface Skipped {
  /** Первые из не вошедших. */
  readonly paths: readonly string[];
  /** Сколько их всего. */
  readonly count: number;
}

/** Имена берутся из копии агента: длинное режется, управляющие знаки не проходят. */
const NAME_CHARS = 200;
const shown = (path: string): string => path.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, NAME_CHARS);

const key = (taskId: string): string => `pipeline:skipped:${taskId}`;

export function keepSkipped(tx: Tx, taskId: string, round: number, skipped: Skipped | undefined, now: number): void {
  tx.run("DELETE FROM meta WHERE key = ?", [key(taskId)]);
  if (skipped === undefined) return;
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')", [key(taskId), JSON.stringify({ round, ...skipped }), now, now]);
}

const strippedKey = (taskId: string): string => `pipeline:stripped:${taskId}`;

/** Служебное машины, не взятое в ветку карточки, — за все её фиксации: называется в итоге заявки. */
export function keepStripped(tx: Tx, taskId: string, paths: readonly string[], now: number): void {
  if (paths.length === 0) return;
  const all = [...new Set([...strippedOf(tx, taskId), ...paths])].sort();
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [strippedKey(taskId), JSON.stringify(all), now, now]);
}

export function strippedOf(reader: SqlReader, taskId: string): string[] {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [strippedKey(taskId)]);
  return row === undefined ? [] : (JSON.parse(row.value) as string[]);
}

/** Строка о не вошедшем на этом круге; `undefined` — называть нечего. */
export function skippedLine(reader: SqlReader, taskId: string, round: number): string | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key(taskId)]);
  const kept = row === undefined ? undefined : (JSON.parse(row.value) as Skipped & { round: number });
  if (kept === undefined || kept.round !== round) return undefined;
  const rest = kept.count - kept.paths.length;
  return `Не вошли в ветку: ${kept.paths.map(shown).join(", ")}${rest > 0 ? ` и ещё ${rest}` : ""}`;
}
