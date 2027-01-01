import { commandCheckReport } from "../../domain/check-digest.ts";
import { AUTHOR_STARTED } from "../../storage/pipeline-started.ts";
import { currentSpecialist, readSpecialist } from "../../storage/pipeline-specialist.ts";
// К6 (T1575): факты карточек для шага конвейера — чистое чтение: карточка из хранилища и то, что о её задаче знает ядро.
// Идёт ли ход треда, база не знает: это называет вызывающий.
import type { SeatObservation } from "../../domain/attempt-seat.ts";
import { SEAT_READ } from "../dispatch/seat-reads.ts";
import { LIVE_ASSIGNMENT_STATES } from "../../domain/index.ts";
import type { ExecutionState, TaskPhase } from "../../domain/vocab.ts";
import { readPlanWorkOrigin } from "../../storage/pipeline-requirement-snapshot.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { qualityCheckOutcome } from "../../storage/pipeline-quality.ts";
import type { CardFacts } from "./advance.ts";
import { reportFailure, reportsFor, specialistReportFault } from "./reports.ts";
import { readCards } from "./store.ts";

interface TaskState {
  readonly phase: TaskPhase;
  readonly started: number;
  readonly attempt: ExecutionState | null;
  readonly dispatch: string | null;
  readonly thread: string | null;
  readonly seat: SeatObservation | null;
  readonly assignment: string | null;
  readonly provider_id: string | null;
  readonly model_id: string | null;
}

const TASK = "SELECT t.phase AS phase, a.execution_state AS attempt, a.thread_id AS thread, s.state AS assignment, src.provider_id, src.model_id, " +
  `${SEAT_READ} AS seat, (${AUTHOR_STARTED}) AS started, ` +
  "(SELECT d.state FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.side = 'executor') AS dispatch " +
  "FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id LEFT JOIN assignment s ON s.id = t.current_assignment_id " +
  "LEFT JOIN agent_profile_revision_source src ON src.revision_id = s.profile_revision_id WHERE t.id = ?";

const assigned = (state: string | null): boolean => state !== null && (LIVE_ASSIGNMENT_STATES as readonly string[]).includes(state);

/** Намерения остановки прежних тредов по попыткам карточек заявки, в порядке постановки. */
const STOPS = "SELECT a.id AS attempt, a.task_id AS task, o.state AS state, o.last_error AS error FROM pipeline_card c " +
  "JOIN execution_attempt a ON a.task_id = c.task_id JOIN outbox o ON o.dedupe_key >= 'watch.stop:' || a.id AND o.dedupe_key < 'watch.stop:' || a.id || ';' " +
  "WHERE c.campaign_id = ? ORDER BY o.rowid";

const WAITING: ReadonlySet<string> = new Set(["pending", "inflight", "unknown"]);

/** Задачи, чей прежний тред ещё не остановлен. Окончательный отказ host (треда нет) остановкой больше не добиться. */
export function stops(reader: SqlReader, campaignId: string): ReadonlyMap<string, "pending" | "failed"> {
  const rows = reader.all<{ attempt: string; task: string; state: string; error: string | null }>(STOPS, [campaignId]);
  const latest = new Map(rows.map((row) => [row.attempt, row]));
  const found = new Map<string, "pending" | "failed">();
  for (const { task, state, error } of latest.values()) {
    if (WAITING.has(state)) found.set(task, "pending");
    else if (state === "failed" && error?.startsWith("retries_exhausted") === true && !found.has(task)) found.set(task, "failed");
  }
  return found;
}

/**
 * Карточки заявки в порядке заведения; `active` — задачи, чей тред ещё ведёт ход. `asked` — треды, о которых BB спрошен:
 * привязанный, пока он отвечал, ещё не прочитан и законченным не считается.
 */
export function readCardFacts(reader: SqlReader, campaignId: string, active: ReadonlySet<string>, asked?: ReadonlySet<string>): CardFacts[] {
  const cards = readCards(reader, campaignId);
  const tasks = new Map(cards.map((card) => [card.task_id, reader.get<TaskState>(TASK, [card.task_id])!]));
  const reports = reportsFor(reader, cards.filter((card) => {
    const phase = tasks.get(card.task_id)!.phase;
    return phase === "review" || phase === "work";
  }).map((card) => card.task_id));
  const stopping = stops(reader, campaignId);
  return cards.map((card) => {
    const task = tasks.get(card.task_id)!;
    const report = reports.get(card.task_id);
    const specialist = card.kind === "work" || card.kind === "conflict" ? currentSpecialist(reader, card.task_id) : undefined;
    const used = specialist ?? (card.merge?.outcome === "conflict" ? readSpecialist(reader, card.task_id) : undefined);
    const after = reader.all<{ id: string }>("SELECT depends_on_task_id AS id FROM task_dependency WHERE task_id = ? AND kind IS NOT 'discovered_from' ORDER BY rowid", [card.task_id]);
    const checks = reader.all<{ step: number; outcome: "pass" | "fail" | null; report_json: string | null }>(
      "SELECT step, outcome, report_json FROM pipeline_check WHERE task_id = ? AND round = ? ORDER BY step", [card.task_id, card.round],
    );
    return {
      ...card,
      planOrigin: card.kind === "work" && card.plan_key !== null ? readPlanWorkOrigin(reader, card.task_id) : undefined,
      phase: task.phase,
      started: task.started === 1,
      attempt: task.attempt,
      dispatched: task.dispatch !== null,
      ...(task.dispatch === "spawning" || task.dispatch === "unknown" ? { dispatchPending: true as const } : {}),
      threadKnown: task.thread !== null,
      seatObservation: task.seat ?? "unknown",
      assigned: assigned(task.assignment),
      ...(task.provider_id !== null && task.model_id !== null ? { assignedModel: { provider_id: task.provider_id, model_id: task.model_id } } : {}),
      after: after.map((row) => row.id),
      runs: Object.fromEntries(checks.map((check) => [check.step, check.outcome === "fail" && commandCheckReport(check.report_json)?.preexisting
        ? "preexisting" : qualityCheckOutcome(check.outcome, check.report_json) ?? "running"])),
      turnActive: active.has(card.task_id) || (task.thread !== null && asked?.has(task.thread) === false),
      gave_up: task.phase === "review" ? (specialist === undefined ? reportFailure(report) : specialistReportFault(report, card.what)) : undefined,
      ...(specialist === undefined ? {} : { specialist: true }),
      ...(used?.taskId === card.task_id ? { specialistUsed: true } : {}),
      reportBlocked: report?.result === "blocked",
      ...(report === undefined ? {} : { reported: true, opinionFailed: report.result !== "pass" }),
      stop: stopping.get(card.task_id),
    };
  });
}
