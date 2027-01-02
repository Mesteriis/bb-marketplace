import type { LiveRow } from "../../domain/live.ts";
import { recordLiveReport } from "../../storage/live-store.ts";
import type { RecordOutside } from "../outside-review.ts";
import { currentSpecialist } from "../../storage/pipeline-specialist.ts";
// context.request и result.report (P3B-04). Запрос контекста — предложение без эффекта: пишет событие и не меняет задачу (A0, §5).
// Отчёт о результате создаёт только запись `evidence` уровня `claimed` и не трогает задачу (`permissions.md` §5а); попытку засвидетельствованного исполнителя он лишь отмечает работающей (D1047):
// событие отчёта несёт `confidence=reported`; ей не засчитывается приёмка, независимая проверка поднимает уровень отдельной операцией (P7).
import { z } from "zod";
import type { ResourceReport } from "../../domain/role-observation.ts";
import { saveResourceReport, validResourceIndices } from "../../storage/role-observation.ts";
import { ReportPayload } from "../result-report-payload.ts";
import type { AttemptProgressPort } from "../../ports/attempt-progress.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import { authorOf, loadTask, nonEmpty, parsePayload, witnessedAttempt } from "./shared.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { cancelReminders, manualAttentionKey } from "../../storage/reminders.ts";
import { boundChange, saveChangeProposal } from "../../storage/pipeline-change-analysis.ts";
import { ChangeSubmission } from "../../domain/pipeline-change-proposal.ts";

// Проверка (6) карточки P7-01: перечень недостающего обязателен (непустой список непустых строк); пояснение — по желанию.
// Лишнее поле отклоняется с его именем: issue идёт по пути [поле], и parsePayload называет поле в отказе.
const CONTEXT_FIELDS: ReadonlySet<string> = new Set(["missing", "question"]);
const ContextPayload = z
  .looseObject({ missing: z.array(nonEmpty).min(1), question: nonEmpty.optional() })
  .superRefine((body, ctx) => {
    for (const key of Object.keys(body)) {
      if (!CONTEXT_FIELDS.has(key)) ctx.addIssue({ code: "custom", path: [key], message: "Лишнее поле." });
    }
  });
export function recordRoleSelfReport(ctx: OperationContext, resources: readonly ResourceReport[] | undefined): void {
  if (resources === undefined || resources.length === 0) return;
  const attempt = witnessedAttempt(ctx);
  const thread = ctx.actor.thread_ref;
  if (attempt === undefined || attempt !== ctx.attemptId || thread === undefined || !validResourceIndices(ctx.tx, attempt, resources)) {
    reject("invalid_payload", { field: "resources" });
  }
  saveResourceReport(ctx.tx, attempt, thread, resources, ctx.now);
}

export function contextRequest(): OperationHandler {
  return (ctx) => {
    const p = parsePayload(ContextPayload, ctx);
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    const missing = [...new Set(p.missing)].sort();
    // Тексты агента — класс «текст»: в событии их читают люди (P7-08b, D941).
    const said = { missing, question: p.question ?? null };
    return { entityRefs: [{ type: "task", id: task.id, rev: task.rev }], payload: cleanerOf(ctx.tx)?.text(said) ?? said };
  };
}

interface ReportDeps {
  readonly recordOutside?: RecordOutside;
  readonly profileIdOf?: (ctx: OperationContext) => string | undefined;
  /** Отчёт доказывает, что попытка работает; задачу и саму запись отчёта это не меняет. */
  readonly attempts?: AttemptProgressPort<Tx>;
}

export function resultReport(deps: ReportDeps = {}): OperationHandler {
  return (ctx) => {
    const p = parsePayload(ReportPayload, ctx);
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (p.live !== undefined) return submitLive(ctx, task, p.live, deps);
    const author = authorOf(ctx, task, deps.profileIdOf?.(ctx));
    const attemptId = author.attempt_id;
    if (attemptId === undefined) return reject("attempt_mismatch", { task: task.id });
    const change = p.proposal === undefined ? undefined : recordChangeProposal(ctx, task.id, attemptId, p);
    if (change) {
      deps.recordOutside?.(ctx, task.id, p.outside);
      deps.attempts?.executorActed(ctx.tx, attemptId, ctx.now);
      return { entityRefs: [{ type: "task", id: task.id, rev: task.rev }, { type: "change_request", id: change.id, rev: change.rev }],
        confidence: "reported",
        payload: { task_id: task.id, attempt_id: attemptId, change_id: change.id, proposal_hash: change.digest, author } };
    }
    if (boundChange(ctx.tx, task.id)) return reject("invalid_payload", { field: "proposal" });
    const specialist = p.diagnosis === undefined ? undefined : currentSpecialist(ctx.tx, task.id);
    if (p.diagnosis !== undefined && specialist?.attemptId !== attemptId) reject("invalid_payload", { field: "diagnosis" });
    const diagnosis = cleanerOf(ctx.tx)?.text(p.diagnosis) ?? p.diagnosis;
    const id = ctx.newId();
    const thread = ctx.actor.thread_ref;
    ctx.tx.run(
      "INSERT INTO evidence (id, task_id, level, applicability, result, command, executor, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES (?, ?, 'claimed', 'current', ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, task.id, p.result, (cleanerOf(ctx.tx)?.text(p.command) ?? p.command) ?? null, ctx.actor.id, thread?.nodeId ?? null, thread?.localId ?? null, ctx.now, ctx.now, ctx.actor.id],
    );
    if (witnessedAttempt(ctx) !== undefined) deps.attempts?.executorActed(ctx.tx, attemptId, ctx.now);
    recordRoleSelfReport(ctx, p.resources);
    deps.recordOutside?.(ctx, task.id, p.outside);
    if (ctx.tx.get("SELECT 1 FROM pipeline_card WHERE task_id = ?", [task.id]) === undefined) {
      ctx.tx.run("DELETE FROM meta WHERE key = ?", [manualAttentionKey(attemptId)]);
      cancelReminders(ctx.tx, task.id, ctx.now);
    }
    // Ссылка на задачу — чтобы отчёт находился среди событий задачи (авторы результата для приёмки); задача не меняется.
    return {
      entityRefs: [{ type: "evidence", id, rev: 1 }, { type: "task", id: task.id, rev: task.rev }], confidence: "reported",
      payload: { task_id: task.id, attempt_id: attemptId, result: p.result, summary: (cleanerOf(ctx.tx)?.text(p.summary) ?? p.summary) ?? null, author,
        ...(diagnosis === undefined ? {} : { diagnosis }), ...(p.architectureReason === undefined ? {} : {
          architectureReason: cleanerOf(ctx.tx)?.text(p.architectureReason) ?? p.architectureReason,
        }) },
    };
  };
}

const liveResult = (rows: readonly LiveRow[]) =>
  rows.some(({ state }) => state === "fail") ? "fail" : rows.some(({ state }) => state === "unchecked") ? "inconclusive" : "pass";

const LIVE_HINT: Readonly<Record<string, string>> = {
  not_ready: "Дождитесь ready через imperium_live start и wait либо укажите unchecked с причиной.",
  action_required: "Выполните успешный imperium_live act после ready либо укажите unchecked с причиной.",
  browser_action_required: "Выполните действие в браузере через imperium_live act и приложите снимок этого запуска либо укажите unchecked с причиной.",
  shot_unavailable: "Приложите снимок из imperium_live act текущего запуска либо укажите unchecked с причиной.",
};

function submitLive(ctx: OperationContext, task: ReturnType<typeof loadTask>, rows: readonly LiveRow[], deps: ReportDeps) {
  const { attemptId } = ctx;
  if (ctx.actor.kind !== "agent" || attemptId === undefined || witnessedAttempt(ctx) !== attemptId || ctx.actor.thread_ref === undefined) {
    return reject("attempt_mismatch", { task: task.id });
  }
  const saved = recordLiveReport(ctx.tx, task.id, attemptId, rows);
  if (!saved.ok) {
    if (saved.reason === "live_attempt_required") return reject("attempt_mismatch", { task: task.id });
    const hint = LIVE_HINT[saved.reason];
    return reject("invalid_payload", { field: "live", reason: saved.reason, ...(saved.id === undefined ? {} : { requirement: saved.id }),
      ...(hint === undefined ? {} : { hint }) });
  }
  if (!saved.repeated) deps.attempts?.executorActed(ctx.tx, attemptId, ctx.now);
  return {
    entityRefs: [{ type: "task", id: task.id, rev: task.rev }], confidence: "reported" as const,
    payload: { task_id: task.id, attempt_id: attemptId, result: liveResult(rows),
      summary: null, live: true },
  };
}

function recordChangeProposal(ctx: OperationContext, taskId: string, attemptId: string, p: z.output<typeof ReportPayload>) {
  if (witnessedAttempt(ctx) !== attemptId) return reject("attempt_mismatch", { task: taskId });
  const body = cleanerOf(ctx.tx)?.text(p.proposal) ?? p.proposal;
  if (body === undefined || !ChangeSubmission.safeParse(body).success || p.result !== "pass") return reject("invalid_payload", { field: "proposal" });
  return saveChangeProposal(ctx.tx, taskId, attemptId, body, { id: ctx.actor.id, now: ctx.now })
    ?? reject("attempt_mismatch", { task: taskId });
}
