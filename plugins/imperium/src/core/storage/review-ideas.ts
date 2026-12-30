import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface ReviewOrigin { readonly runId: string; readonly cardId: string }

export const isReviewIdea = (reader: SqlReader, runId: string): boolean =>
  reader.get("SELECT 1 FROM meta WHERE key = ?", [`review-idea:${runId}`]) !== undefined;

export function reviewIdeaReference(reader: SqlReader, runId: string): string | undefined {
  return reader.get<{ reference: string }>(
    "SELECT COALESCE(json_extract(value, '$.reference'), '') AS reference FROM meta WHERE key = ?", [`review-idea:${runId}`],
  )?.reference;
}

const printKey = (project: string, print: string) => `review-print:${JSON.stringify([project, print])}`;

export const knownReviewPrint = (reader: SqlReader, projectId: string, print: string): boolean =>
  reader.get("SELECT 1 FROM meta WHERE key = ?", [printKey(projectId, print)]) !== undefined;

function writePrint(tx: Tx, project: string, print: string, state: "recorded" | "dismissed", now: number, by: string): void {
  tx.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [printKey(project, print), state, now, now, by]);
}

export function linkReviewIdea(tx: Tx, input: {
  ideaId: string; projectId: string; prints: readonly string[]; reference?: string; origin: ReviewOrigin; now: number; by: string;
}): void {
  const { ideaId, projectId, prints, reference, origin, now, by } = input;
  for (const [key, value] of [[`review-idea:${ideaId}`, { prints, reference }], [`review-origin:${ideaId}`, origin]] as const) {
    tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)", [key, JSON.stringify(value), now, now, by]);
  }
  for (const print of prints) writePrint(tx, projectId, print, "recorded", now, by);
}

function linkedReviewIdea(reader: SqlReader, projectId: string, print: string, except: string | null = null) {
  return reader.get<{ title: string }>(`SELECT c.title
    FROM campaign c JOIN meta m ON m.key = 'review-idea:' || c.id
    WHERE c.project_id = ? AND (? IS NULL OR c.id <> ?) AND EXISTS (SELECT 1 FROM json_each(m.value, '$.prints') WHERE value = ?)
    ORDER BY m.key LIMIT 1`, [projectId, except, except, print]);
}

/** Текущее название записи, даже если владелец убрал её из бэклога. */
export function reviewPrintTitle(reader: SqlReader, projectId: string, print: string): string | undefined {
  return linkedReviewIdea(reader, projectId, print)?.title;
}

function reviewIdeaPrints(reader: SqlReader, ideaId: string) {
  const row = reader.get<{ project_id: string | null; value: string }>(
    "SELECT c.project_id, m.value FROM campaign c JOIN meta m ON m.key = 'review-idea:' || c.id WHERE c.id = ?", [ideaId],
  );
  if (row?.project_id == null) return undefined;
  const { prints } = JSON.parse(row.value) as { prints: string[] };
  return { projectId: row.project_id, prints };
}

export function dismissReviewIdea(tx: Tx, ideaId: string, now: number, by: string): void {
  const idea = reviewIdeaPrints(tx, ideaId);
  if (idea === undefined) return;
  for (const print of idea.prints) writePrint(tx, idea.projectId, print, "dismissed", now, by);
}

/** Ключи отпечатков принадлежат проекту. При удалении записи снимаются только её оставшиеся без записи отпечатки. */
export function forgetReviewIdeaPrints(tx: Tx, ideaId: string): void {
  const idea = reviewIdeaPrints(tx, ideaId);
  if (idea === undefined) return;
  for (const print of idea.prints) {
    if (linkedReviewIdea(tx, idea.projectId, print, ideaId) === undefined) {
      tx.run("DELETE FROM meta WHERE key = ?", [printKey(idea.projectId, print)]);
    }
  }
}
