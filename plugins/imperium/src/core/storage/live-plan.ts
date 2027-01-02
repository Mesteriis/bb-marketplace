import { z } from "zod";
import { LIVE_STEP, liveRequirement, type LiveRequirement } from "../domain/live.ts";
import { readJson } from "./json-read.ts";
import { bindLiveAttempt } from "./live-store.ts";
import { requirementBasis } from "./pipeline-requirement-facts.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

// Прежний срок от создания карточки из сохранённых планов больше не используется.
const Shape = z.object({ head: z.string(), basis: z.string(), requirements: z.array(liveRequirement).min(1), reason: z.string().optional() });
type Plan = z.output<typeof Shape>;
const key = (taskId: string) => `pipeline:live-plan:${taskId}`;

export const readLivePlan = (reader: SqlReader, taskId: string): Plan | undefined =>
  Shape.safeParse(readJson(reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key(taskId)])?.value)).data;

export function saveLivePlan(tx: Tx, taskId: string, plan: Plan, now: number): void {
  tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline') " +
    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at", [key(taskId), JSON.stringify(plan), now, now]);
}

export const liveRequired = (items: readonly { readonly id: string; readonly level?: string }[]): LiveRequirement[] =>
  items.flatMap(({ id, level }) => level === "запуск" || level === "окно" ? [{ id, level }] : []);

/** Та же транзакция, что выдаёт попытку и ставит её в очередь хоста. */
export function bindLiveLaunch(tx: Tx, taskId: string, attemptId: string): boolean {
  const card = tx.get<{ campaignId: string; round: number }>(
    "SELECT campaign_id AS campaignId,round FROM pipeline_card WHERE task_id=? AND kind='verify' AND step=?", [taskId, LIVE_STEP]);
  if (!card) return true;
  const plan = readLivePlan(tx, taskId);
  return plan !== undefined && !plan.reason && requirementBasis(tx, card.campaignId) === plan.basis &&
    bindLiveAttempt(tx, { ...card, attemptId, head: plan.head, basis: plan.basis }, plan.requirements);
}
