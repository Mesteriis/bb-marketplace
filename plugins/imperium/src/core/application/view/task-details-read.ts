// P4-13 (2): подробности задачи для правой панели. Только чтение. Тексты (критерии, требования, отчёты) — недоверенные
// данные и отдаются как сохранены. Из тела события читается одно поле — `summary` отчёта.
import { readableJournalBody, visibleJournalEvent } from "../../storage/journal-visibility.ts";
import type { AttemptRoleVersion } from "../../domain/role-versions.ts";
import type { AttemptRoleObservation } from "../../domain/role-observation.ts";
import { readAttemptRoleFacts, readRoleObservation } from "../../storage/role-observation.ts";
import { readAttemptRoleVersion } from "../../storage/role-versions.ts";
import { shownMark } from "../shown-mark.ts";
import { uncheckedSql } from "./acceptance-marks.ts";
import { earlierChecks, earlierReport } from "./attempt-evidence.ts";
import { effectiveAttempt, type ExecutorSeen, type Waiting } from "./executor-seen.ts";
import { withdrawnSql } from "./launch-marks.ts";
import { z } from "zod";
import { ref } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { INVALID_INPUT, journalPage, linkEvents, mayRead, NOT_FOUND, type JournalPage, type ReadResult } from "./journal-read.ts";

export interface ThreadRefView {
  readonly nodeId: string | null;
  readonly threadId: string;
}

export interface AssignmentView {
  readonly id: string;
  readonly state: string;
  readonly profileRevisionId: string;
  readonly profileId: string | null;
  readonly profileName: string | null;
  readonly nodeId: string;
  readonly hostId: string | null;
}

export interface AttemptView {
  readonly attemptId: string;
  readonly attemptNo: number;
  readonly roleVersion?: AttemptRoleVersion;
  readonly roleObservation?: AttemptRoleObservation;
  /** Действующее (T1574): вопрос в треде — `awaiting_input`, идущий ход — `running`. */
  readonly executionState: string;
  /** Неотвеченные вопросы треда; нет поля — нет. */
  readonly waiting?: Waiting;
  readonly attention?: "silent" | "failed";
  /** Остановка этой попытки подтверждена хостом (D1121); вне `stopped` — `false`. */
  readonly stopProven: boolean;
  /** Пуск снят владельцем до отправки: `failed_infra` здесь не сбой. */
  readonly withdrawn: boolean;
  readonly nodeId: string;
  readonly hostId: string | null;
  readonly threadRef: ThreadRefView | null;
  readonly providerId: string | null;
  readonly model: string | null;
  readonly late: boolean;
  readonly current: boolean;
  /** Потерянную попытку попросили остановить, и это ещё не подтверждено (T1565); нет поля — нет. */
  readonly stopAsked?: true;
}

export interface CriterionView {
  readonly id: string;
  readonly text: string;
  readonly version: number;
  readonly mandatory: boolean;
  readonly rev: number;
}

export interface RequirementView {
  readonly id: string;
  readonly code: string;
  readonly text: string;
  readonly status: string;
}

export interface ReportView {
  readonly evidenceId: string;
  readonly result: string;
  readonly summary: string | null;
  readonly command: string | null;
  readonly executor: string | null;
  readonly threadRef: ThreadRefView | null;
  readonly at: number;
  /** Тело события отчёта по этому доказательству не разбирается. */
  readonly corrupt: boolean;
  /** Отчёт прежней попытки (T1564); нет поля — нынешней. */
  readonly previousAttempt?: true;
}

export interface CheckView {
  readonly evidenceId: string;
  readonly level: string;
  readonly applicability: string;
  readonly result: string;
  readonly command: string | null;
  readonly executor: string | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  /** Проверка прежней попытки (T1564); нет поля — нынешней либо ничьей. */
  readonly previousAttempt?: true;
}

/** Сколько строк всего и все ли показаны. */
export interface Shown {
  readonly total: number;
  readonly truncated: boolean;
}

export interface TaskDetails {
  readonly task: {
    readonly id: string; readonly title: string; readonly rev: number; readonly phase: string; readonly availability: string;
    readonly blockReason: string | null; readonly projectId: string; readonly campaignId: string;
    /** Отпечаток показанного: его называет приёмка (T1566). */
    readonly shownMark: string;
  };
  readonly assignment: AssignmentView | null;
  readonly attempts: readonly AttemptView[];
  readonly criteria: readonly CriterionView[];
  readonly requirements: readonly RequirementView[];
  readonly reports: readonly ReportView[];
  readonly checks: readonly CheckView[];
  /** `withoutCheck`: принято без автоматической проверки (D1184). */
  readonly acceptance: readonly { readonly id: string; readonly byIdentity: string; readonly result: string; readonly at: number; readonly withoutCheck: boolean }[];
  readonly events: JournalPage;
  /** Списки обрезаны; числа и состояния ниже считаются по всем строкам. Последняя попытка — первая в `attempts`. */
  readonly totals: { readonly attempts: Shown; readonly criteria: Shown & { readonly mandatory: number }; readonly reports: Shown; readonly checks: Shown };
  readonly currentAttempt: AttemptView | null;
  readonly currentCheck: CheckView | null;
  /** Значение порта P7-14 без пересчёта; `null` — источник не подключён, а не «пройдено». */
  readonly criteriaState: unknown;
  /** Итоги последнего запуска проверки с командами (D1042); `null` — запусков нет либо источник не подключён. */
  readonly checkRun: unknown;
  /** Хост отказал в остановке текущей попытки (D1047); `null` — источник не подключён. */
  readonly stopRefused: boolean | null;
  /** Прежний тред возврата, ещё не остановленный (D1212); `null` — такого нет либо источник не подключён. */
  /** Нет поля — прежнего треда нет. */
  readonly previousThread?: unknown;
  /** Признак `review_complete` (P7-06); `null` — источник не подключён. */
  readonly reviewComplete: boolean | null;
}

export interface TaskDetailsPorts {
  readonly criteriaState?: (taskId: string) => unknown;
  readonly reviewComplete?: (taskId: string) => boolean;
  readonly checkRun?: (taskId: string) => unknown;
  readonly stopRefused?: (taskId: string) => boolean;
  readonly previousThread?: (taskId: string) => unknown;
  readonly stopProven?: (attemptId: string) => boolean;
  /** Что видно о треде попытки (T1574). */
  readonly seen?: (attemptId: string) => ExecutorSeen | undefined;
  readonly stopAsked?: (attemptId: string) => boolean;
}

const LIST_LIMIT = 50;
const CRITERIA_LIMIT = 200;
const shown = (total: number, limit: number): Shown => ({ total, truncated: total > limit });

interface TaskRow {
  readonly id: string; readonly title: string; readonly rev: number; readonly phase: string; readonly availability: string;
  readonly block_reason: string | null; readonly project_id: string; readonly campaign_id: string;
  readonly current_assignment_id: string | null; readonly current_attempt_id: string | null;
}

const threadRef = (nodeId: string | null, threadId: string | null): ThreadRefView | null => (threadId ? { nodeId, threadId } : null);

function previousOf(taskId: string, ports: TaskDetailsPorts): { readonly previousThread?: unknown } {
  const previous = ports.previousThread?.(taskId) ?? null;
  return previous === null ? {} : { previousThread: previous };
}

/** Только назначение этой же задачи: ссылка на чужое ничего не раскрывает. */
function assignmentOf(reader: SqlReader, task: TaskRow): AssignmentView | null {
  const row = reader.get<AssignmentView>(
    `SELECT s.id, s.state, s.profile_revision_id AS profileRevisionId, r.profile_id AS profileId, p.name AS profileName,
            s.assignee_node_id AS nodeId, s.assignee_host_id AS hostId
     FROM assignment s LEFT JOIN agent_profile_revision r ON r.id = s.profile_revision_id LEFT JOIN agent_profile p ON p.id = r.profile_id
     WHERE s.id = ? AND s.task_id = ?`,
    [task.current_assignment_id, task.id],
  );
  return row ?? null;
}

interface AttemptRow {
  readonly id: string; readonly attempt_no: number; readonly execution_state: string; readonly node_id: string; readonly host_id: string | null;
  readonly thread_node_id: string | null; readonly thread_id: string | null; readonly provider_id: string | null; readonly model: string | null; readonly late: number;
  readonly withdrawn: number;
}

const attemptView = (row: AttemptRow, task: TaskRow, ports: TaskDetailsPorts): AttemptView => ({
  attemptId: row.id,
  attemptNo: row.attempt_no,
  ...effectiveAttempt(row.execution_state, ports.seen?.(row.id)),
  stopProven: row.execution_state === "stopped" && (ports.stopProven?.(row.id) ?? false),
  withdrawn: row.execution_state === "failed_infra" && row.withdrawn === 1,
  nodeId: row.node_id,
  hostId: row.host_id,
  threadRef: threadRef(row.thread_node_id, row.thread_id),
  providerId: row.provider_id,
  model: row.model,
  late: row.late === 1,
  current: row.id === task.current_attempt_id,
  ...(row.execution_state === "lost" && ports.stopAsked?.(row.id) === true ? { stopAsked: true as const } : {}),
});

const ATTEMPTS = `SELECT id, attempt_no, execution_state, node_id, host_id, thread_node_id, thread_id, provider_id, model, late,
  ${withdrawnSql("execution_attempt.id")} AS withdrawn FROM execution_attempt WHERE task_id = ?`;

/** Последние 50 и отдельно текущая: она могла не попасть в страницу. */
function attemptsOf(reader: SqlReader, task: TaskRow, ports: TaskDetailsPorts): { attempts: AttemptView[]; currentAttempt: AttemptView | null; total: number } {
  const rows = reader.all<AttemptRow>(`${ATTEMPTS} ORDER BY attempt_no DESC LIMIT ?`, [task.id, LIST_LIMIT]);
  const current = reader.get<AttemptRow>(`${ATTEMPTS} AND id = ?`, [task.id, task.current_attempt_id]);
  const roleFacts = readAttemptRoleFacts(reader, [...rows.map(({ id }) => id), ...(current ? [current.id] : [])]);
  const view = (row: AttemptRow): AttemptView => ({ ...attemptView(row, task, ports), ...roleFacts.get(row.id) });
  const page = rows.map(view);
  return {
    attempts: page,
    currentAttempt: page.find((row) => row.current) ?? (current ? view(current) : null),
    total: countOf(reader, "SELECT COUNT(*) AS n FROM execution_attempt WHERE task_id = ?", task.id),
  };
}

const countOf = (reader: SqlReader, sql: string, taskId: string): number => reader.get<{ n: number }>(sql, [taskId])?.n ?? 0;

function criteriaOf(reader: SqlReader, taskId: string): { criteria: CriterionView[]; totals: TaskDetails["totals"]["criteria"] } {
  const rows = reader.all<CriterionView & { mandatory: number | boolean }>(
    "SELECT id, text, version, mandatory, rev FROM criterion WHERE task_id = ? ORDER BY id LIMIT ?",
    [taskId, CRITERIA_LIMIT],
  );
  const total = countOf(reader, "SELECT COUNT(*) AS n FROM criterion WHERE task_id = ?", taskId);
  const mandatory = countOf(reader, "SELECT COUNT(*) AS n FROM criterion WHERE task_id = ? AND mandatory = 1", taskId);
  return { criteria: rows.map((row) => ({ ...row, mandatory: Boolean(row.mandatory) })), totals: { ...shown(total, CRITERIA_LIMIT), mandatory } };
}

/** По связям задачи, но только из её кампании либо из кампаний того же проекта. */
const requirementsOf = (reader: SqlReader, task: TaskRow): RequirementView[] =>
  reader.all<RequirementView>(
    `SELECT id, code, text, status FROM requirement
     WHERE id IN (SELECT requirement_id FROM requirement_link WHERE task_id = ?)
       AND (campaign_id = ? OR campaign_id IN (SELECT id FROM campaign WHERE project_id = ?))
     ORDER BY code, id`,
    [task.id, task.campaign_id, task.project_id],
  );

interface Summaries {
  /** Попытка, чей это отчёт, по его событию. */
  readonly authors: ReadonlyMap<string, string>;
  readonly text: ReadonlyMap<string, string>;
  readonly corrupt: ReadonlySet<string>;
}

const PayloadSchema = z.object({ summary: z.string().optional().catch(undefined), attempt_id: z.string().optional().catch(undefined) }).catch({});

/** Тело отчёта: `null` — не разбирается; не строка в `summary` — отчёт без текста. */
function bodyOf(json: string | null): { readonly summary?: string | undefined; readonly attempt_id?: string | undefined } | null {
  if (json === null) return {};
  try {
    return PayloadSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * `summary` живёт только в теле события отчёта; берётся первое по доказательству. Событие, общее с чужим проектом,
 * ничего не даёт: его текст может быть о чужой задаче.
 */
function summariesOf(reader: SqlReader, task: TaskRow): Summaries {
  const events = reader.all<{ refs: string | null; payload: string | null }>(
    `SELECT entity_refs_json AS refs, payload_json AS payload FROM event
      WHERE action = 'result.report' AND ${visibleJournalEvent("event")} AND ${readableJournalBody("event")} ORDER BY seq`,
  );
  const text = new Map<string, string>();
  const corrupt = new Set<string>();
  const authors = new Map<string, string>();
  for (const { event, refs, targets } of linkEvents(reader, events)) {
    if ([...targets.values()].some((list) => list.some((t) => t.projectId !== task.project_id))) continue;
    const body = bodyOf(event.payload);
    for (const { type, id } of refs) {
      if (type !== "evidence") continue;
      if (body?.attempt_id !== undefined) authors.set(id, body.attempt_id);
      if (body === null) corrupt.add(id);
      else if (body.summary !== undefined && !text.has(id)) text.set(id, body.summary);
    }
  }
  return { text, corrupt, authors };
}

interface EvidenceRow {
  readonly id: string; readonly level: string; readonly applicability: string; readonly result: string; readonly command: string | null;
  readonly executor: string | null; readonly thread_node_id: string | null; readonly thread_id: string | null;
  readonly started_at: number | null; readonly finished_at: number | null; readonly created_at: number;
}

const EVIDENCE =
  "SELECT id, level, applicability, result, command, executor, thread_node_id, thread_id, started_at, finished_at, created_at FROM evidence WHERE task_id = ?";
const NEWEST = "ORDER BY created_at DESC, id LIMIT ?";

const checkView = (row: EvidenceRow): CheckView => ({
  evidenceId: row.id, level: row.level, applicability: row.applicability, result: row.result, command: row.command,
  executor: row.executor, startedAt: row.started_at, finishedAt: row.finished_at,
});

/** Отчёты исполнителя (`claimed`) и проверки (остальные уровни), по 50 последних; действующая проверка — по всем. */
function evidenceOf(reader: SqlReader, task: TaskRow) {
  const claimed = reader.all<EvidenceRow>(`${EVIDENCE} AND level = 'claimed' ${NEWEST}`, [task.id, LIST_LIMIT]);
  const other = reader.all<EvidenceRow>(`${EVIDENCE} AND level <> 'claimed' ${NEWEST}`, [task.id, LIST_LIMIT]);
  const before = earlierChecks(reader, task);
  // Действующей бывает только проверка нынешней попытки (T1564).
  const current = reader.all<EvidenceRow>(`${EVIDENCE} AND level <> 'claimed' AND applicability IN ('current', 'reaffirmed') ${NEWEST}`, [task.id, LIST_LIMIT])
    .find((row) => !before.has(row.id));
  const summaries = summariesOf(reader, task);
  const earlier = earlierReport(reader, task, summaries.authors);
  const reports: ReportView[] = claimed.map((row) => ({
    evidenceId: row.id, result: row.result, summary: summaries.text.get(row.id) ?? null, command: row.command, executor: row.executor,
    threadRef: threadRef(row.thread_node_id, row.thread_id), at: row.created_at, corrupt: summaries.corrupt.has(row.id),
    ...(earlier(row) ? { previousAttempt: true as const } : {}),
  }));
  return {
    reports,
    checks: other.map((row) => ({ ...checkView(row), ...(before.has(row.id) ? { previousAttempt: true as const } : {}) })),
    currentCheck: current ? checkView(current) : null,
    totals: {
      reports: shown(countOf(reader, "SELECT COUNT(*) AS n FROM evidence WHERE task_id = ? AND level = 'claimed'", task.id), LIST_LIMIT),
      checks: shown(countOf(reader, "SELECT COUNT(*) AS n FROM evidence WHERE task_id = ? AND level <> 'claimed'", task.id), LIST_LIMIT),
    },
  };
}

const acceptanceOf = (reader: SqlReader, taskId: string): TaskDetails["acceptance"] =>
  reader.all<{ id: string; byIdentity: string; result: string; at: number; unchecked: number }>(
    `SELECT a.id, a.by_identity AS byIdentity, a.result, a.created_at AS at, ${uncheckedSql("a")} AS unchecked
       FROM acceptance a WHERE a.task_id = ? ORDER BY a.created_at DESC, a.id`, [taskId],
  ).map(({ unchecked, ...row }) => ({ ...row, withoutCheck: unchecked === 1 }));

const InputSchema = z.strictObject({ taskId: ref });
const RoleAttemptInput = InputSchema.extend({ attemptId: ref });

/** Раскрытие строки истории конвейера читает ровно одну попытку, даже за пределами общей страницы. */
export function readTaskRoleAttempt(reader: SqlReader, allowed: ReadonlySet<string>, input: unknown): ReadResult<{
  observation: AttemptRoleObservation; version: AttemptRoleVersion;
} | null> {
  const parsed = RoleAttemptInput.safeParse(input);
  if (!parsed.success) return INVALID_INPUT;
  const { taskId, attemptId } = parsed.data;
  const task = reader.get<{ project_id: string }>("SELECT project_id FROM task WHERE id = ?", [taskId]);
  if (!task || !mayRead(allowed, task.project_id)) return NOT_FOUND;
  const row = reader.get<{ provider_id: string | null; model: string | null }>(
    "SELECT provider_id, model FROM execution_attempt WHERE task_id = ? AND id = ?", [taskId, attemptId],
  );
  if (!row) return NOT_FOUND;
  const version = readAttemptRoleVersion(reader, attemptId);
  if (!version) return { ok: true, value: null };
  const observation = readRoleObservation(reader, attemptId, version, { providerId: row.provider_id, model: row.model });
  return { ok: true, value: observation === undefined ? null : { observation, version } };
}

/** `task.view` и `history.view`. Задача чужого проекта неотличима от несуществующей: до проверки читается одна строка задачи. */
export function readTaskDetails(
  reader: SqlReader,
  allowed: ReadonlySet<string>,
  input: unknown,
  ports: TaskDetailsPorts = {},
): ReadResult<TaskDetails> {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  const task = reader.get<TaskRow>(
    "SELECT id, title, rev, phase, availability, block_reason, project_id, campaign_id, current_assignment_id, current_attempt_id FROM task WHERE id = ?",
    [request.data.taskId],
  );
  if (!task || !mayRead(allowed, task.project_id)) return NOT_FOUND;
  const { attempts, currentAttempt, total } = attemptsOf(reader, task, ports);
  const { criteria, totals } = criteriaOf(reader, task.id);
  const evidence = evidenceOf(reader, task);
  return {
    ok: true,
    value: {
      task: {
        id: task.id, title: task.title, rev: task.rev, phase: task.phase, availability: task.availability,
        blockReason: task.block_reason, projectId: task.project_id, campaignId: task.campaign_id, shownMark: shownMark(reader, task.id),
      },
      assignment: assignmentOf(reader, task),
      attempts,
      criteria,
      requirements: requirementsOf(reader, task),
      reports: evidence.reports,
      checks: evidence.checks,
      acceptance: acceptanceOf(reader, task.id),
      events: journalPage(reader, { projectId: task.project_id, taskId: task.id }),
      totals: { attempts: shown(total, LIST_LIMIT), criteria: totals, ...evidence.totals },
      currentAttempt,
      currentCheck: evidence.currentCheck,
      criteriaState: ports.criteriaState?.(task.id) ?? null,
      checkRun: ports.checkRun?.(task.id) ?? null,
      stopRefused: ports.stopRefused?.(task.id) ?? null,
      ...previousOf(task.id, ports),
      reviewComplete: ports.reviewComplete?.(task.id) ?? null,
    },
  };
}
