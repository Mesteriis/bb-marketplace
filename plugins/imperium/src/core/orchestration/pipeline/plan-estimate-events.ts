import { executorActorId } from "../assignment/executor-identity.ts";
import { appendEvent } from "../../storage/journal.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import type { EstimateGap, PlanEstimate } from "./plan-estimates.ts";
import type { PlanParse } from "./plan-file.ts";
import { patchCard, type Stamp } from "./store.ts";
import type { PipelineCard } from "./types.ts";

export interface PlanEstimated {
  readonly runId: string;
  readonly pipelineVersion: number;
  readonly stage_key: string;
  readonly fanoutStage: string;
  readonly planTaskId: string;
  readonly planRound: number;
  readonly attempt_id: string;
  readonly role: string;
  readonly author: string;
  readonly cards: readonly {
    readonly planPosition: string;
    readonly estimate: PlanEstimate | null;
    readonly gaps: readonly EstimateGap[];
  }[];
}

interface Pin {
  readonly card: Pick<PipelineCard, "task_id" | "campaign_id" | "stage_key" | "round">;
  readonly threadId: string;
  readonly pipelineVersion: number;
  readonly fanoutKey: string;
  readonly eventId: string;
  readonly plan: PlanParse;
  readonly by: Stamp;
  readonly stillCurrent?: (tx: Tx) => boolean;
  readonly estimate?: false;
}

interface Storage {
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  report(error: unknown): void;
}

const authorOf = (tx: Tx, taskId: string) => tx.get<{
  plan_round: number | null; rev: number;
  attempt_id: string | null; thread_id: string | null; provider_id: string | null; role: string | null; name: string | null;
}>(`SELECT c.plan_round, t.rev, a.id AS attempt_id, a.thread_id, a.provider_id, s.role_id AS role, r.name
    FROM pipeline_card c JOIN task t ON t.id = c.task_id
    LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id
    LEFT JOIN assignment d ON d.id = a.assignment_id
    LEFT JOIN agent_profile_revision_source s ON s.revision_id = d.profile_revision_id
    LEFT JOIN agent_role r ON r.id = s.role_id
    WHERE c.task_id = ?`, [taskId]);

function recordEstimate(tx: Tx, nodeId: string, pin: Pin, plan: Extract<PlanParse, { ok: true }>): boolean {
  const { eventId, card, by, pipelineVersion, fanoutKey } = pin;
  if (tx.get("SELECT 1 FROM event WHERE id = ?", [eventId])) return true;
  const row = authorOf(tx, card.task_id);
  if (!row?.attempt_id || !row.role || row.plan_round !== card.round || row.thread_id !== pin.threadId) return false;
  const author = row.provider_id === null ? undefined : executorActorId(tx, row.attempt_id, row.provider_id);
  const payload: PlanEstimated = {
    runId: card.campaign_id, pipelineVersion, stage_key: card.stage_key, fanoutStage: fanoutKey,
    planTaskId: card.task_id, planRound: card.round, attempt_id: row.attempt_id, role: row.role, author: row.name ?? row.role,
    cards: plan.cards.map(({ key, estimate, estimateGaps }) => ({
      planPosition: key, estimate: estimate ?? null, gaps: estimateGaps ?? ["missing_estimate"],
    })),
  };
  appendEvent(tx, {
    id: eventId, correlationId: eventId, originNodeId: nodeId, sourceTs: by.now, receivedTs: by.now,
    confidence: "observed", actor: { kind: "agent", id: author ?? `attempt:${row.attempt_id}` },
    action: "pipeline.plan_estimated", entityRefs: [{ type: "task", id: card.task_id, rev: row.rev }], result: "ok", payload,
  });
  return true;
}

/** Сначала закрепляется рабочий план. Ошибка проверки или записи оценки не входит в исход этого действия. */
export function pinPlanWithEstimate(storage: Storage, pin: Pin): void {
  const { card, plan, by } = pin;
  const write = (value: PlanParse) => storage.uow.run((tx) => {
    const row = tx.get<{ phase: string; round: number; plan_round: number | null; thread_id: string | null }>(
      `SELECT t.phase, c.round, c.plan_round, a.thread_id FROM pipeline_card c JOIN task t ON t.id = c.task_id
        LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.task_id = ?`, [card.task_id],
    );
    if (row?.phase !== "review" || row.round !== card.round || row.plan_round === card.round || row.thread_id !== pin.threadId) return false;
    if (pin.stillCurrent?.(tx) === false) return false;
    return patchCard(tx, card.task_id, { plan: value, plan_round: card.round }, by);
  });
  let pinned = write(plan);
  if (pin.estimate !== false && !pinned.ok && plan.ok) {
    // У исходного формата тот же сторож хранилища. Повторяем без полей прогноза.
    pinned = write({ ...plan, cards: plan.cards.map(({ estimate, estimateGaps, ...work }) => work) });
  }
  if (!pinned.ok) throw new Error(`pipeline: ${pinned.error.code}/${pinned.error.reason}`);
  if (!pinned.value || !plan.ok || pin.estimate === false) return;
  const saved = storage.uow.run((tx) => recordEstimate(tx, storage.nodeId, pin, plan));
  if (!saved.ok || !saved.value) storage.report(new Error("Не удалось записать версию оценки плана."));
}
