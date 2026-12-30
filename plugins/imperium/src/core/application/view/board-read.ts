// P4-04b (1), (4), (5): чтение доски. Только чтение: событий и записей нет. Тела у запроса нет и область задаёт не клиент:
// чтение перебирает проекты и к каждому применяет то же правило видимости списка, что `view.filter` с областью `{project}`.
// Строка с порванной связью не выдаётся за «нет попытки» или «не назначен»: в строки она не входит и считается в `corrupt`.
import { uncheckedSql } from "./acceptance-marks.ts";
import { effectiveAttempt, type ExecutorSeen, type Waiting } from "./executor-seen.ts";
import { modelMismatchSql, withdrawnSql } from "./launch-marks.ts";
import type { Availability, BlockReason, ExecutionState, Phase } from "../../i18n/index.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { TASK_RELATIONS } from "../ops/scope.ts";
import { listedIds, readableProjects, type BoardAccess, type ReadableProject } from "./board-access.ts";
import { readBoardEvents, type BoardEvents } from "./board-events.ts";
import type { ReadResult } from "./journal-read.ts";

export type { BoardAccess } from "./board-access.ts";

/** Задач в одном ответе не больше: счётчики проектов считаются по всем. */
export const BOARD_TASK_LIMIT = 5000;
export const BOARD_CODES_LIMIT = 200;

export interface BoardPorts {
  /** Свой узел: у его строки нет имени. `null` — идентичности ещё нет. */
  readonly localNodeId: string | null;
  /** P7-06 и проекция качества P7-05b; источник не подан — признак `false`. */
  /** Задачи с подтверждённой проверкой из названных (все в `review`); `null` — прочитать не удалось. Без порта — никакие. */
  readonly reviewComplete?: (taskIds: readonly string[]) => ReadonlySet<string> | null;
  /** Задачи из названных, у которых доказательства собраны: один вызов на весь ответ. */
  readonly evidenceComplete?: (taskIds: readonly string[]) => ReadonlySet<string>;
  /** Is the stop of this attempt confirmed by the host; without the source a stopped one is told as it is. */
  readonly stopProven?: (attemptId: string) => boolean;
  /** Is a stop of a thread of this task still awaited (T1552, T1565); without the source — no. */
  readonly stopAwaited?: (taskId: string) => boolean;
  /** Что видно о треде попытки (T1574); без источника — записанное состояние. */
  readonly seen?: (attemptId: string) => ExecutorSeen | undefined;
  /** Время сервера, мс: по нему видна давность остановки и неясного исхода. */
  readonly now: number;
}

/** `ServerNode` порта интерфейса; момент — числом миллисекунд. */
export interface BoardNode {
  readonly nodeId: string;
  readonly name: string | null;
  readonly local: boolean;
  readonly admission: "admitted" | "draining" | "revoked" | "pending" | "quarantined";
  readonly linkState: "up" | "degraded" | "down" | "unknown";
  readonly confirmedAt: number | null;
}

/** `BoardTask` порта интерфейса (P4-04); момент события — числом миллисекунд. */
export interface BoardRow {
  readonly taskId: string;
  readonly rev: number;
  readonly title: string;
  readonly priority: number;
  readonly project: { readonly id: string; readonly name: string };
  readonly campaign: { readonly id: string; readonly title: string };
  readonly phase: Phase;
  readonly stageName: string | null;
  readonly availability: Availability;
  readonly blockReason: BlockReason | null;
  readonly assignee: { readonly profileId: string; readonly name: string } | null;
  /**
   * `stopUnproven`: «stopped» without the host's confirmation — the thread may still work (D1121). `withdrawn`: the launch
   * was withdrawn by the owner before it was sent. `modelMismatch`: the thread answers with a model not assigned.
   */
  readonly attempt: {
    readonly attemptNo: number; readonly executionState: ExecutionState; readonly nodeId: string; readonly hostId: string | null;
    readonly stopUnproven?: boolean; readonly withdrawn?: boolean; readonly modelMismatch?: boolean;
    /** Исход ещё в пути (D1136, D1147): окно дочитывает его само. */
    readonly inFlight?: true;
    /** Тред привязан, а ход исполнителя не идёт и команды не было: «работает» сказать нечем (D1147, T1574). */
    readonly awaitingAction?: true;
    /** Неотвеченные вопросы треда (T1574); состояние тогда `awaiting_input`. */
    readonly waiting?: Waiting;
    readonly attention?: "silent" | "failed";
  } | null;
  /** `null` — неизвестно. */
  readonly reviewComplete: boolean | null;
  readonly evidenceComplete: boolean;
  /** Приёмка этой задачи идёт или прошла без автоматической проверки (D1184). */
  readonly withoutCheck?: true;
  readonly lastEvent: { readonly action: string; readonly at: number } | null;
  readonly requirementCodes: readonly string[];
}

/** (5): число задач проекта в работе и есть ли заблокированные среди незакрытых. */
export interface ProjectWork {
  readonly projectId: string;
  readonly inWork: number;
  readonly blocked: boolean;
}

/** Строка реестра своего узла: по ней панель предлагает первую привязку, пока проектов и задач нет. */
export type LocalNode = Pick<BoardNode, "nodeId" | "admission" | "linkState" | "confirmedAt">;

export interface BoardView {
  readonly nodes: readonly BoardNode[];
  readonly tasks: readonly BoardRow[];
  readonly projects: readonly ProjectWork[];
  readonly totals: { readonly tasks: { readonly total: number; readonly truncated: boolean } };
  /** `tasks` — задачи разрешённых проектов с порванной связью; `events` — порченые события, см. `board-events.ts`. */
  readonly corrupt: { readonly tasks: number; readonly events: number };
  /** `null` — идентичности или строки узла нет либо узел субъекту не разрешён. */
  readonly localNode: LocalNode | null;
}

/** Связи, без которых строку не показать как есть: кампания и родитель, текущие попытка и назначение с профилем. */
const INTACT = `${TASK_RELATIONS}
  AND (task.current_attempt_id IS NULL OR EXISTS (SELECT 1 FROM execution_attempt a
    WHERE a.id = task.current_attempt_id AND a.task_id = task.id))
  AND (task.current_assignment_id IS NULL OR EXISTS (SELECT 1 FROM assignment s
    JOIN agent_profile_revision r ON r.id = s.profile_revision_id JOIN agent_profile p ON p.id = r.profile_id
    WHERE s.id = task.current_assignment_id AND s.task_id = task.id))`;

const TASKS = `SELECT task.id AS id, task.rev AS rev, task.title AS title, task.priority AS priority, task.phase AS phase,
    task.availability AS availability, task.block_reason AS blockReason, task.project_id, task.campaign_id, task.parent_id,
    (SELECT title FROM campaign WHERE id = task.campaign_id) AS campaignTitle, (${INTACT}) AS intact
  FROM task WHERE task.project_id = ?
    -- Доска — «Отдельные задачи» (T1575): карточки заявок живут в окне своей заявки.
    AND NOT EXISTS (SELECT 1 FROM pipeline_card c WHERE c.task_id = task.id)`;

interface TaskRow {
  readonly id: string;
  readonly rev: number;
  readonly title: string;
  readonly priority: number;
  readonly phase: Phase;
  readonly availability: Availability;
  readonly blockReason: BlockReason | null;
  readonly project_id: string;
  readonly campaign_id: string;
  readonly parent_id: string | null;
  readonly campaignTitle: string;
  readonly intact: number;
}

interface Seen {
  readonly project: ReadableProject;
  readonly rows: readonly TaskRow[];
}

const isClosed = (row: TaskRow): boolean => row.phase === "archived" || row.phase === "cancelled";

function seenIn(reader: SqlReader, project: ReadableProject): Seen {
  return { project, rows: reader.all<TaskRow>(TASKS, [project.id]).filter(project.visible) };
}

const workOf = ({ project, rows }: Seen): ProjectWork => ({
  projectId: project.id,
  inWork: rows.filter((row) => row.phase === "work").length,
  blocked: rows.some((row) => row.availability === "blocked" && !isClosed(row)),
});

/** Незакрытые раньше закрытых, затем по приоритету и идентификатору: при обрезке первыми выпадают закрытые. */
const order = (a: TaskRow, b: TaskRow): number =>
  Number(isClosed(a)) - Number(isClosed(b)) || b.priority - a.priority || (a.id < b.id ? -1 : 1);

interface Attempt {
  readonly taskId: string;
  readonly attemptNo: number;
  readonly executionState: ExecutionState;
  readonly nodeId: string;
  readonly hostId: string | null;
  readonly attemptId: string;
  readonly withdrawn: number;
  readonly modelMismatch: number;
  readonly threadId: string | null;
  /** 1 — выдача исполнителю уже создана. */
  readonly dispatched: number;
  readonly phase: Phase;
  /** Последнее движение попытки: смена состояния либо новая выдача остановки (повтор после отказа состояния не меняет). */
  readonly movedAt: number;
}

interface Details {
  readonly attempts: ReadonlyMap<string, Attempt>;
  readonly assignees: ReadonlyMap<string, { readonly profileId: string; readonly name: string }>;
  readonly codes: ReadonlyMap<string, readonly string[]>;
  readonly unchecked: ReadonlySet<string>;
}

function attemptsOf(reader: SqlReader, ids: string): Details["attempts"] {
  const rows = reader.all<Attempt>(
    `SELECT a.id AS attemptId, a.task_id AS taskId, a.attempt_no AS attemptNo, a.execution_state AS executionState, a.node_id AS nodeId, a.host_id AS hostId,
       ${withdrawnSql("a.id")} AS withdrawn, ${modelMismatchSql("a.id")} AS modelMismatch,
       a.thread_id AS threadId, EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.side = 'executor') AS dispatched,
       t.phase AS phase,
       CASE WHEN a.execution_state IN ('stop_requested', 'stopped', 'lost') THEN max(a.updated_at, coalesce(s.at, 0)) ELSE a.updated_at END AS movedAt
     FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id AND a.task_id = t.id
     LEFT JOIN (SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.ref.attempt_id') END AS attempt, max(created_at) AS at
       FROM outbox WHERE kind = 'thread.stop' GROUP BY 1) s ON s.attempt = a.id WHERE t.id IN ${listedIds}`, [ids],
  );
  return new Map(rows.map((row) => [row.taskId, row]));
}

function assigneesOf(reader: SqlReader, ids: string): Details["assignees"] {
  const rows = reader.all<{ taskId: string; profileId: string; name: string }>(
    `SELECT t.id AS taskId, p.id AS profileId, p.name AS name FROM task t
     JOIN assignment s ON s.id = t.current_assignment_id AND s.task_id = t.id
     JOIN agent_profile_revision r ON r.id = s.profile_revision_id JOIN agent_profile p ON p.id = r.profile_id
     WHERE t.id IN ${listedIds}`, [ids],
  );
  return new Map(rows.map(({ taskId, profileId, name }) => [taskId, { profileId, name }]));
}

/** Только из кампании самой задачи (D999): соседняя кампания проекта субъекту может быть закрыта. */
function codesOf(reader: SqlReader, ids: string): Details["codes"] {
  const rows = reader.all<{ taskId: string; code: string }>(
    `SELECT DISTINCT t.id AS taskId, q.code AS code FROM task t
     JOIN requirement_link l ON l.task_id = t.id JOIN requirement q ON q.id = l.requirement_id AND q.campaign_id = t.campaign_id
     WHERE t.id IN ${listedIds} ORDER BY t.id, q.code`, [ids],
  );
  const codes = new Map<string, string[]>();
  for (const { taskId, code } of rows) {
    const list = codes.get(taskId) ?? [];
    if (list.length < BOARD_CODES_LIMIT) list.push(code);
    codes.set(taskId, list);
  }
  return codes;
}

/** На проверке без обязательного критерия — приёмку решит владелец по отчёту; принятые так — по записи приёмки. */
function uncheckedOf(reader: SqlReader, ids: string): Details["unchecked"] {
  const rows = reader.all<{ taskId: string }>(
    `SELECT t.id AS taskId FROM task t WHERE t.id IN ${listedIds} AND (
       (t.phase = 'review' AND NOT EXISTS (SELECT 1 FROM criterion c WHERE c.task_id = t.id AND c.mandatory = 1))
       OR EXISTS (SELECT 1 FROM acceptance a WHERE a.task_id = t.id AND ${uncheckedSql("a")}))`, [ids],
  );
  return new Set(rows.map((row) => row.taskId));
}

function detailsOf(reader: SqlReader, ids: string): Details {
  return { attempts: attemptsOf(reader, ids), assignees: assigneesOf(reader, ids), codes: codesOf(reader, ids), unchecked: uncheckedOf(reader, ids) };
}

/** Что о попытке сказано сверх её состояния. */
function marksOf(found: Attempt, unproven: boolean, { stopAwaited, now }: Pick<BoardPorts, "stopAwaited" | "now">) {
  const { executionState } = found;
  return {
    ...(unproven ? { stopUnproven: true } : {}),
    ...(executionState === "failed_infra" && found.withdrawn === 1 ? { withdrawn: true } : {}),
    ...(found.modelMismatch === 1 ? { modelMismatch: true } : {}),
    ...(executionState === "dispatching" && found.threadId !== null ? { awaitingAction: true as const } : {}),
    ...(inFlight(found, unproven, now) || awaitedInFlight(found, stopAwaited, now) ? { inFlight: true as const } : {}),
  };
}

function attemptOf(found: Attempt | undefined, ports: Pick<BoardPorts, "stopProven" | "stopAwaited" | "seen" | "now">): BoardRow["attempt"] {
  if (found === undefined) return null;
  const { attemptId, attemptNo, nodeId, hostId } = found;
  const { stopProven } = ports;
  const { executionState, waiting, attention } = effectiveAttempt(found.executionState, ports.seen?.(attemptId));
  const unproven = executionState === "stopped" && stopProven !== undefined && !stopProven(attemptId);
  return {
    attemptNo, executionState, nodeId, hostId, ...marksOf({ ...found, executionState }, unproven, ports),
    ...(waiting === undefined ? {} : { waiting }),
    ...(attention === undefined ? {} : { attention }),
  };
}

/** Дольше этой давности остановку и неясный исход окно не дочитывает при каждом открытии (D1147). */
export const OUTCOME_FRESH_MS = 10 * 60_000;

/**
 * Ждёт ли окно исхода этой попытки. Отправка — пуск в пути либо первое действие исполнителя; ожидающая попытка с выдачей уже
 * пущена, без неё она ждёт нажатия. Остановку и «неизвестно» (сверка ещё может найти тред) — только свежими. Архив — никогда.
 */
function inFlight({ executionState, dispatched, phase, movedAt }: Attempt, unproven: boolean, now: number): boolean {
  if (phase === "archived") return false;
  if (executionState === "dispatching") return true;
  if (executionState === "queued") return dispatched === 1;
  return (unproven || executionState === "stop_requested" || executionState === "unknown") && now - movedAt <= OUTCOME_FRESH_MS;
}

/** Ждущуюся остановку окно тоже дочитывает (T1552): после неё появляется кнопка нового пуска. */
const awaitedInFlight = ({ taskId, phase, movedAt }: Attempt, stopping: BoardPorts["stopAwaited"], now: number): boolean =>
  phase !== "archived" && now - movedAt <= OUTCOME_FRESH_MS && stopping?.(taskId) === true;

interface Answered {
  readonly details: Details;
  readonly events: BoardEvents;
  readonly complete: ReadonlySet<string>;
  readonly reviewed: ReadonlySet<string> | null;
  readonly stopProven: BoardPorts["stopProven"];
  readonly stopAwaited: BoardPorts["stopAwaited"];
  readonly seen: BoardPorts["seen"];
  readonly now: number;
}

const rowOf = (row: TaskRow, projectName: string, { details, events, complete, reviewed, stopProven, stopAwaited, seen, now }: Answered): BoardRow => ({
  taskId: row.id,
  rev: row.rev,
  title: row.title,
  priority: row.priority,
  project: { id: row.project_id, name: projectName },
  campaign: { id: row.campaign_id, title: row.campaignTitle },
  phase: row.phase,
  // Этапы проекта (P3B-14) не слиты: чтения их нет (D509).
  stageName: null,
  availability: row.availability,
  blockReason: row.blockReason,
  assignee: details.assignees.get(row.id) ?? null,
  attempt: attemptOf(details.attempts.get(row.id), { stopProven, stopAwaited, seen, now }),
  reviewComplete: reviewed === null ? (row.phase === "review" ? null : false) : reviewed.has(row.id),
  evidenceComplete: complete.has(row.id),
  ...(details.unchecked.has(row.id) ? { withoutCheck: true as const } : {}),
  lastEvent: events.lastOf(row.id),
  requirementCodes: details.codes.get(row.id) ?? [],
});

/** Узлы попыток ответа; узла без строки реестра в перечне нет — интерфейс покажет связь неизвестной. */
function nodesOf(reader: SqlReader, attempts: Details["attempts"], localNodeId: string | null): BoardNode[] {
  const ids = JSON.stringify([...new Set([...attempts.values()].map((attempt) => attempt.nodeId))]);
  const rows = reader.all<LocalNode>(`${NODE} WHERE node_id IN ${listedIds} ORDER BY node_id`, [ids]);
  return rows.map((row) => {
    const local = row.nodeId === localNodeId;
    return { nodeId: row.nodeId, name: local ? null : row.nodeId, local, admission: row.admission, linkState: row.linkState, confirmedAt: row.confirmedAt };
  });
}

const NODE = "SELECT node_id AS nodeId, admission, link_state AS linkState, last_seen_ts AS confirmedAt FROM cluster_node";

function localNodeOf(reader: SqlReader, access: BoardAccess, nodeId: string | null): LocalNode | null {
  if (nodeId === null || !access.allowsTarget({ node: nodeId })) return null;
  return reader.get<LocalNode>(`${NODE} WHERE node_id = ?`, [nodeId]) ?? null;
}

const count = (reader: SqlReader, sql: string): number => reader.get<{ n: number }>(sql)!.n;

/** Видит ли субъект все проекты; в пустой организации не видит никакого. */
const seesEveryProject = (reader: SqlReader, readable: number): boolean =>
  readable > 0 && readable === count(reader, "SELECT count(*) AS n FROM project");

/** Задача пропавшего проекта не видна по проектам: о ней узнаёт только тот, кто видит все. */
const strayTasks = (reader: SqlReader, seesAll: boolean): number =>
  seesAll ? count(reader, "SELECT count(*) AS n FROM task WHERE project_id NOT IN (SELECT id FROM project)") : 0;

/** `task.view`. Субъект без единого разрешённого проекта получает пустую доску, а не отказ. */
export function readBoard(reader: SqlReader, access: BoardAccess, ports: BoardPorts): ReadResult<BoardView> {
  const seen = readableProjects(reader, access).map((project) => seenIn(reader, project));
  const all = seen.flatMap(({ rows }) => rows);
  const intact = all.filter((row) => row.intact === 1).sort(order);
  const shown = intact.slice(0, BOARD_TASK_LIMIT);
  const ids = shown.map((row) => row.id);
  const listed = JSON.stringify(ids);
  const seesAll = seesEveryProject(reader, seen.length);
  const answered: Answered = {
    details: detailsOf(reader, listed),
    events: readBoardEvents(reader, { shown: listed, visible: new Set(all.map((row) => row.id)), seesAll }),
    complete: ports.evidenceComplete?.(ids) ?? new Set(),
    stopProven: ports.stopProven,
    stopAwaited: ports.stopAwaited,
    seen: ports.seen,
    now: ports.now,
    reviewed: ports.reviewComplete === undefined ? new Set() : ports.reviewComplete(shown.filter((row) => row.phase === "review").map((row) => row.id)),
  };
  const names = new Map(seen.map(({ project }) => [project.id, project.name]));
  return {
    ok: true,
    value: {
      nodes: nodesOf(reader, answered.details.attempts, ports.localNodeId),
      tasks: shown.map((row) => rowOf(row, names.get(row.project_id)!, answered)),
      projects: seen.map(workOf),
      totals: { tasks: { total: intact.length, truncated: intact.length > BOARD_TASK_LIMIT } },
      corrupt: { tasks: all.length - intact.length + strayTasks(reader, seesAll), events: answered.events.damaged },
      localNode: localNodeOf(reader, access, ports.localNodeId),
    },
  };
}
