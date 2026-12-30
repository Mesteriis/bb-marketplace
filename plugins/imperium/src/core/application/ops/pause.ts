// Пауза и её снятие (P3B-04, `permissions.md` §5б, data-schema §0a.7 №8). Пауза A0 пишется как `paused_unverified` с `claimed_thread`
// и не атрибутируется владельцу; с подтверждённым `OwnerProof` — `paused_by_owner`. Снимает A2 либо тот же субъект с тем же
// `claimed_thread` (обе ссылки на тред заданы и совпали); кто может снять, решает guard по фактам `taskPauseFact`/`campaignPauseFact`.
// Пауза хранит вытесненные причины в событии постановки; повтор без изменений («unchanged») источником не служит. Пересчёт
// доступности паузу не снимает: `paused_*` меняет только эта операция. Сохранённые причины нужны только для аудита.
import { validateTaskAvailability, type TaskAvailability } from "../../domain/index.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { pauseManualWatch } from "../../storage/reminders.ts";
import { ownerProven, type OperationContext, type OperationHandler } from "../registry.ts";
import type { PauseFact } from "../permissions/separation.ts";
import { reject } from "./codes.ts";
import { pauseRule, type BlockState, type PauseBy } from "./rules.ts";
import { readExecutionLinks } from "./execution-links.ts";
import { recompute, saveAvailability, type ResumeFacts } from "./recompute.ts";
import { isClosed, loadTask, pauseOrigin, readCampaign, readTask, type StoredEvent } from "./shared.ts";

export interface PauseDeps {
  readonly resumeFacts?: ResumeFacts;
}

export type { PauseBy };

/** Владелец — только пользователь с подтверждённым `OwnerProof`; заявленный A2 без подтверждения паузу не подписывает. */
export const pauseBy = (ctx: OperationContext): PauseBy =>
  ctx.actor.kind === "user" && ctx.actor.assurance === "A2" && ownerProven(ctx) ? "owner_signed" : "unverified";

const claimedThread = (ctx: OperationContext) => ctx.actor.thread_ref ?? null;

function originFact(reader: SqlReader, type: "task" | "campaign", id: string): PauseFact | undefined {
  try {
    const origin = pauseOrigin(reader, type, id);
    const by = origin?.payload.pause_by;
    const actor = origin?.actor.id;
    if (typeof actor !== "string" || !actor.trim()) return undefined;
    if (by !== "owner_signed" && by !== "unverified") return undefined;
    return { by, setBy: { actor_id: actor } };
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** Факт паузы задачи для guard: `null` — паузы нет (или задачи нет: об этом скажет операция), `undefined` — причину не определить. */
export function taskPauseFact(reader: SqlReader, taskId: string | undefined): PauseFact | null | undefined {
  const task = taskId === undefined ? undefined : readTask(reader, taskId);
  if (task === undefined || task.availability !== "paused") return null;
  const fact = originFact(reader, "task", task.id);
  const reason = fact?.by === "owner_signed" ? "paused_by_owner" : "paused_unverified";
  return task.block_reason === reason ? fact : undefined;
}

/** Факт паузы кампании: у неё нет колонки причины, происхождение берётся из события `campaign.pause`. */
export function campaignPauseFact(reader: SqlReader, campaignId: string | undefined): PauseFact | null | undefined {
  const campaign = campaignId === undefined ? undefined : readCampaign(reader, campaignId);
  if (campaign === undefined || campaign.state !== "paused") return null;
  return originFact(reader, "campaign", campaign.id);
}

const sameThread = (actual: { nodeId: string; localId: string } | undefined, stored: unknown): boolean => {
  const s = stored as { nodeId?: unknown; localId?: unknown } | null;
  return actual !== undefined && s !== null && typeof s === "object" && actual.nodeId === s.nodeId && actual.localId === s.localId;
};

/** Тот же `claimed_thread`: снимающий не владелец — обе ссылки (постановки и снимающего) заданы и совпали; нет любой — отказ. */
export function checkSameThread(ctx: OperationContext, origin: StoredEvent | undefined): void {
  if (pauseBy(ctx) === "owner_signed") return;
  if (ctx.actor.assurance !== "A1attested" || !sameThread(ctx.actor.thread_ref, origin?.payload.claimed_thread)) reject("pause_thread_mismatch");
}

/** Вытесненные паузой состояния из события постановки; значения вне §0a.3 и сама пауза отбрасываются. */
function displacedOf(origin: StoredEvent | undefined): BlockState[] {
  const raw = origin?.payload.displaced;
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is BlockState => {
    const x = b as { availability?: unknown; block_reason?: unknown } | null;
    if (typeof x !== "object" || x === null || typeof x.availability !== "string" || x.availability === "paused") return false;
    return validateTaskAvailability(x.availability as TaskAvailability, (x.block_reason as string | null | undefined) ?? null).ok;
  }).map((b) => ({ availability: b.availability, block_reason: b.block_reason ?? null }));
}

export function taskPause(): OperationHandler {
  return (ctx) => {
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (task.phase === "archived" || task.phase === "cancelled") return reject("task_closed", { phase: task.phase });
    const by = pauseBy(ctx);
    const reason = by === "owner_signed" ? "paused_by_owner" : "paused_unverified";
    const current: BlockState = { availability: task.availability, block_reason: task.block_reason };
    const action = pauseRule(current, by);
    const payload = { pause_by: by, claimed_thread: claimedThread(ctx) };
    if (action === "unchanged") return { entityRefs: [{ type: "task", id: task.id, rev: task.rev }], newRev: task.rev, payload: { ...payload, unchanged: true }, reason };
    const displaced = action === "upgrade" ? displacedOf(pauseOrigin(ctx.tx, "task", task.id)) : [current];
    ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { availability: "paused", block_reason: reason, updated_at: ctx.now } });
    pauseManualWatch(ctx.tx, "task", task.id, ctx.now);
    return { entityRefs: [{ type: "task", id: task.id, rev: task.rev + 1 }], newRev: task.rev + 1, reason, payload: { ...payload, displaced } };
  };
}

export function taskResume(deps: PauseDeps): OperationHandler {
  return (ctx) => {
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (task.availability !== "paused") return reject("task_not_paused", { id: task.id });
    const origin = pauseOrigin(ctx.tx, "task", task.id);
    if (!deps.resumeFacts) {
      if (!readExecutionLinks(ctx.tx, task)) return reject("pause_origin_missing", { id: task.id, reason: "facts_unavailable" });
      return reject("pause_origin_missing", { id: task.id });
    }
    checkSameThread(ctx, origin);
    // Закрытая задача пересчётом не пишется (D322 в): пауза снимается, причины нет, факты не читаются.
    const restored: BlockState = isClosed(task.phase) ? { availability: "runnable", block_reason: null } : recompute(ctx, task, deps.resumeFacts);
    const ref = saveAvailability(ctx, task, restored);
    return { entityRefs: [ref], newRev: ref.rev, reason: "resumed", payload: { resumed_from: task.block_reason, restored } };
  };
}
