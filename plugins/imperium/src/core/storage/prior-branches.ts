// Ветки прежних попыток, ещё не вошедшие в последнюю ветку карточки. Запись относится к одному кругу и его записанной ветке.
import { z } from "zod";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

interface CardBranch {
  readonly task_id: string;
  readonly round: number;
  readonly head_commit: string | null;
  readonly head_branch: string | null;
}

const key = (taskId: string): string => `pipeline:prior-branches:${taskId}`;
const Mark = z.object({ round: z.number(), head: z.string(), branches: z.array(z.string()) });
const copyKey = (taskId: string): string => `pipeline:prior-copy:${taskId}`;

export function priorCopy(reader: SqlReader, card: CardBranch): string | undefined {
  return reader.get<{ path: string }>(
    "SELECT json_extract(value, '$.path') AS path FROM meta WHERE key = ? AND json_extract(value, '$.round') = ?",
    [copyKey(card.task_id), card.round],
  )?.path;
}

export function keepPriorCopy(tx: Tx, card: CardBranch, path: string | null, now: number): void {
  if (path === null) {
    tx.run("DELETE FROM meta WHERE key = ?", [copyKey(card.task_id)]);
    return;
  }
  tx.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [copyKey(card.task_id), JSON.stringify({ round: card.round, path }), now, now]);
}

function additional(reader: SqlReader, card: CardBranch): string[] {
  try {
    const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key(card.task_id)]);
    const mark = row === undefined ? undefined : Mark.safeParse(JSON.parse(row.value)).data;
    return mark?.round === card.round && mark.head === card.head_branch ? mark.branches : [];
  } catch {
    return [];
  }
}

export function previousBranches(reader: SqlReader, card: CardBranch): readonly string[] {
  if (card.head_branch === null) return [];
  const prior = card.head_commit === null ? additional(reader, card) : [];
  return [...prior, card.head_branch];
}

export function keepAdditionalBranches(tx: Tx, card: CardBranch, head: string, branches: readonly string[], now: number): void {
  if (branches.length === 0) {
    tx.run("DELETE FROM meta WHERE key = ?", [key(card.task_id)]);
    return;
  }
  tx.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key(card.task_id), JSON.stringify({ round: card.round, head, branches }), now, now]);
}
