// Пуск конвейера уходит только идущей заявкой: пока намерение ждало выдачи, её могли приостановить, остановить или
// закончить. Читается перед самым вызовом BB.
import { PARENT_UNREADABLE } from "../ports/threads.ts";
import { introductionBindingId, introductionBindingLost } from "./pipeline-introduction.ts";
import { damagedChange } from "./applied-pipeline-change.ts";
import type { SqlReader } from "./sql-port.ts";
import type { UnitOfWork } from "./unit-of-work.ts";

/** Причина снятия: не отказ BB и не сбой карточки — в счёт попыток такой пуск не идёт. */
export const RUN_NOT_RUNNING = "run_not_running";

/** Карточки пускаются и пока другая карточка ждёт владельца; главный тред — только идущей заявкой. */
const CARD_STATES: ReadonlySet<string> = new Set(["running", "waiting_owner"]);
const CARD_RUN = "SELECT r.state, r.main_thread, r.campaign_id FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id " +
  "JOIN pipeline_card c ON c.task_id = a.task_id JOIN pipeline_run r ON r.campaign_id = c.campaign_id WHERE d.dispatch_id = ?";
const MAIN_RUN = "SELECT 1 FROM pipeline_run WHERE campaign_id = ? AND state = 'running' AND main_thread IS NULL";

interface Metadata {
  readonly kind?: unknown;
  readonly runId?: unknown;
  readonly dispatchId?: unknown;
}

/** Причина снять пуск, стоящий в очереди; для выдачи. Пуск вне конвейера проходит как прежде. */
export const launchRefusal = (uow: UnitOfWork) => (payload: unknown): string | undefined =>
  uow.read((reader) => refusal(reader, payload as { metadata?: Metadata; parentThreadId?: unknown; projectId?: unknown } | null));

function matchesIntroduction(reader: SqlReader, runId: string, projectId: unknown): boolean {
  const bindingId = introductionBindingId(reader, runId);
  if (bindingId === undefined) return true;
  if (bindingId === null || typeof projectId !== "string" || introductionBindingLost(reader, runId)) return false;
  return reader.get(`SELECT 1 FROM campaign c JOIN project_binding b ON b.project_id=c.project_id
    WHERE c.id=? AND b.id=? AND b.bb_project_id=? AND b.state='active' AND b.ref_state='ok'`, [runId, bindingId, projectId]) !== undefined;
}

function refusal(reader: SqlReader, payload: { metadata?: Metadata; parentThreadId?: unknown; projectId?: unknown } | null): string | undefined {
  const metadata = payload?.metadata;
  if (metadata?.kind === "main") {
    const due = typeof metadata.runId === "string" && reader.get(MAIN_RUN, [metadata.runId]) !== undefined && !damagedChange(reader, metadata.runId) && matchesIntroduction(reader, metadata.runId, payload?.projectId);
    return due ? undefined : RUN_NOT_RUNNING;
  }
  if (typeof metadata?.dispatchId !== "string") return undefined;
  const run = reader.get<{ state: string; main_thread: string | null; campaign_id: string }>(CARD_RUN, [metadata.dispatchId]);
  if (run === undefined) return undefined;
  if (!CARD_STATES.has(run.state) || damagedChange(reader, run.campaign_id)
    || !matchesIntroduction(reader, run.campaign_id, payload?.projectId)) return RUN_NOT_RUNNING;
  return run.main_thread !== null && run.main_thread === payload?.parentThreadId ? undefined : PARENT_UNREADABLE;
}
