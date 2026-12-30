import { cleanerOf } from "./sanitizer.ts";
import type { Tx } from "./unit-of-work.ts";

/** Открытая кампания без контракта. Название и цель — класс «текст» (D846): очищаются до записи; отдаёт записанное. */
export function openCampaign(
  tx: Tx, row: { readonly id: string; readonly project: string; readonly title: string; readonly goal: string; readonly by: string; readonly now: number },
): { readonly title: string; readonly goal: string } {
  const { title, goal } = cleanerOf(tx)?.text({ title: row.title, goal: row.goal }) ?? row;
  tx.run(
    "INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)",
    [row.id, row.project, title, goal, row.now, row.now, row.by],
  );
  return { title, goal };
}
