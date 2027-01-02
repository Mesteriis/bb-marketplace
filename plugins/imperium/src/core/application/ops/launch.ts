// P3D-10: операция `attempt.start` — ручная выдача одной попытки. Обработчик доказывает тело, область и ревизию (строки 1–3
// таблицы); допуск и записи — в оркестрации, её функцию подаёт композиция (`application` соседние модули не импортирует).
// Намерений обработчик не возвращает: оно ставится пуском в той же транзакции, и статус успеха — `ok`.
import { z } from "zod";
import type { EventActor } from "../../storage/journal.ts";
import { readMeta } from "../../storage/meta.ts";
import { bindLiveLaunch } from "../../storage/live-plan.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { ErrorParams } from "../result.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { requireManual } from "../pipeline-gate.ts";
import { reject, rejectTemporary, type OperationErrorCode } from "./codes.ts";
import { loadTask, parsePayload } from "./shared.ts";

/** Пуск попытки в транзакции команды: исход — запись либо отказ таблицы. */
export type LaunchPort = (
  context: { readonly tx: Tx; readonly nodeId: string; readonly now: number; newId(): string },
  command: { readonly taskId: string; readonly correlationId: string; readonly actor: EventActor },
) =>
  | { readonly ok: true; readonly attemptId: string; readonly attemptNo: number; readonly dispatchId: string; readonly assignmentId: string; readonly taskRev: number }
  | { readonly ok: false; readonly code: string; readonly params: ErrorParams; readonly temporary: boolean };

export interface LaunchOpsDeps {
  readonly launch: LaunchPort;
}

/** Закрытый перечень отказов операции: строки таблицы карточки и коды preflight P6A-04. */
export const LAUNCH_ERRORS = [
  "scope_required", "scope_mismatch", "invalid_payload", "task_not_found",
  "journal_down", "threads_read_missing", "not_ready",
  "campaign_not_found", "campaign_completed", "campaign_paused", "campaign_state_invalid", "paused_by_owner", "paused_unverified",
  "attempt_exists", "attempt_still_open", "task_not_ready", "task_blocked", "assignment_missing", "node_not_local", "frozen",
  "profile_not_published", "executor_not_attested", "host_required", "host_not_allowed", "project_not_allowed",
  "workspace_unsupported", "permission_mode_invalid", "team_limits_invalid", "launch_limit_reached", "launch_not_prepared",
  "preflight_unverified", "model_unavailable", "mcp_unavailable", "permission_denied", "bundle_unavailable", "capacity_unavailable",
  "enforcement_unavailable", "invalid_binding", "skill_conflict", "skill_missing", "dependency_unsatisfied", "brief_too_large",
  "executor_unresolved",
] as const satisfies readonly (OperationErrorCode | "permission_denied")[];

const Payload = z.strictObject({});

/** Строки 1–3: тело, `expected_rev`, задача в области и её ревизия. */
function target(ctx: OperationContext) {
  parsePayload(Payload, ctx);
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
  const task = loadTask(ctx);
  ctx.checkRev(task.rev);
  return task;
}

function ownNodeOf(ctx: OperationContext): string {
  const meta = readMeta(ctx.tx);
  // Идентичность создаёт старт; без неё приложение не собирается — это ошибка программы, а не отказ.
  if (!meta.ok || meta.value === null) throw new Error("attempt.start: meta не читается.");
  return meta.value.nodeId;
}

export function attemptStart({ launch }: LaunchOpsDeps): OperationHandler {
  return (ctx) => {
    const task = target(ctx);
    requireManual(ctx, task.id);
    const launched = launch(
      { tx: ctx.tx, nodeId: ownNodeOf(ctx), now: ctx.now, newId: ctx.newId },
      { taskId: task.id, correlationId: ctx.envelope.correlation_id, actor: { ...ctx.actor } },
    );
    if (!launched.ok) {
      const code = launched.code as OperationErrorCode;
      return launched.temporary ? rejectTemporary(code, launched.params) : reject(code, launched.params);
    }
    const { attemptId, attemptNo, dispatchId, assignmentId, taskRev } = launched;
    if (!bindLiveLaunch(ctx.tx, task.id, attemptId)) return rejectTemporary("launch_not_prepared", {});
    return {
      entityRefs: [
        { type: "task", id: task.id, rev: taskRev }, { type: "assignment", id: assignmentId, rev: 0 },
        { type: "execution_attempt", id: attemptId, rev: 0 }, { type: "remote_dispatch", id: dispatchId, rev: 0 },
      ],
      newRev: taskRev,
      payload: { attempt_id: attemptId, attempt_no: attemptNo, dispatch_id: dispatchId, assignment_id: assignmentId },
    };
  };
}
