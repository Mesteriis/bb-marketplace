// P4-13 (3): журнал проекта и задачи, а также общая форма ответа чтений среза S1. Только чтение: операции каталога и
// записи нет. Номер строки — порядковый внутри выборки; глобальный `seq` и тело события наружу не выходят.
import { z } from "zod";
import { ref } from "../../domain/vocab.ts";
import { approvalLevel, type OwnerAssuranceLevel } from "../assurance/levels.ts";
import { readableJournalBody, visibleJournalEvent } from "../../storage/journal-visibility.ts";
import type { SqlReader, SqlValue } from "../../storage/sql-port.ts";

export type ReadResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: "not_found" | "invalid_input" };

export const NOT_FOUND = { ok: false, code: "not_found" } as const;
export const INVALID_INPUT = { ok: false, code: "invalid_input" } as const;

/** Разрешённые проекты подаёт вызывающий тем же правилом, что `view.filter`; без множества не разрешён ни один. */
export const mayRead = (allowed: ReadonlySet<string>, projectId: string): boolean => typeof allowed?.has === "function" && allowed.has(projectId);

export interface JournalRow {
  /** Ссылки, тело или автор события не разбираются: поля из неразобранного пусты. */
  readonly corrupt: boolean;
  readonly no: number;
  readonly id: string;
  readonly action: string;
  readonly result: string;
  readonly reason: string | null;
  readonly actor: { readonly kind: string; readonly id: string } | null;
  readonly commandId: string | null;
  readonly originNodeId: string;
  readonly sourceTs: number;
  readonly receivedTs: number;
  readonly confidence: string;
  readonly ownerLevel?: OwnerAssuranceLevel;
  readonly taskIds: readonly string[];
  readonly attemptId: string | null;
}

export interface JournalPage {
  readonly rows: readonly JournalRow[];
  /** `no` последней строки; `null`, когда строк меньше `limit`. */
  readonly nextBefore: number | null;
  /** События всего журнала узла, чьи ссылки не разобрать: в выборку не входят. */
  readonly corruptRows: number;
}

export const DEFAULT_LIMIT = 50;

interface StoredRow {
  readonly seq: number;
  readonly id: string;
  readonly action: string;
  readonly result: string;
  readonly reason: string | null;
  readonly actor_json: string | null;
  readonly command_id: string | null;
  readonly origin_node_id: string;
  readonly source_ts: number;
  readonly received_ts: number;
  readonly confidence: string;
  readonly payload_json: string | null;
  readonly approval_env_mode: string | null;
}

const parsed = <T>(schema: z.ZodType<T>, json: string | null): T | undefined => {
  try {
    return schema.safeParse(JSON.parse(json ?? "")).data;
  } catch {
    return undefined;
  }
};
const ActorSchema = z.object({ kind: z.string(), id: z.string() });
const RefSchema = z.object({ type: z.string(), id: z.string() });
const RefsSchema = z.array(z.unknown());
type Ref = z.infer<typeof RefSchema>;

/** Куда привела ссылка: задача, её проект и попытка, если ссылка называет попытку. */
interface Target {
  readonly taskId: string;
  readonly projectId: string;
  readonly attemptId: string | null;
}

const LISTED = "(SELECT value FROM json_each(?))";
const ofRow = (table: string): string =>
  `SELECT x.id AS key, t.id AS taskId, t.project_id AS projectId, NULL AS attemptId FROM ${table} x JOIN task t ON t.id = x.task_id WHERE x.id IN ${LISTED}`;
const TO_ATTEMPT = "t.id AS taskId, t.project_id AS projectId, a.id AS attemptId";

/** Закрытая таблица ссылок (D641): ссылка иного вида никуда не ведёт. Запрос на вид один, сколько бы ни было событий. */
const LINKS: Readonly<Record<string, string>> = {
  task: `SELECT id AS key, id AS taskId, project_id AS projectId, NULL AS attemptId FROM task WHERE id IN ${LISTED}`,
  execution_attempt: `SELECT a.id AS key, ${TO_ATTEMPT} FROM execution_attempt a JOIN task t ON t.id = a.task_id WHERE a.id IN ${LISTED}`,
  remote_dispatch: `SELECT d.dispatch_id AS key, ${TO_ATTEMPT} FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id
    JOIN task t ON t.id = a.task_id WHERE d.dispatch_id IN ${LISTED}`,
  // Идентификатор `<узел>:<тред>` делится по первому двоеточию, поэтому узел с двоеточием не совпадает ни с чем.
  thread: `SELECT a.thread_node_id || ':' || a.thread_id AS key, ${TO_ATTEMPT} FROM execution_attempt a JOIN task t ON t.id = a.task_id
    WHERE instr(a.thread_node_id, ':') = 0 AND a.thread_node_id || ':' || a.thread_id IN ${LISTED}`,
  assignment: ofRow("assignment"),
  criterion: ofRow("criterion"),
  evidence: ofRow("evidence"),
};

interface ReadRefs {
  readonly refs: readonly Ref[];
  /** Колонка не список ссылок либо в списке есть не ссылка. Пустое (`NULL`) поле порчей не является. */
  readonly damaged: boolean;
}

function readRefs(json: string | null): ReadRefs {
  if (json === null) return { refs: [], damaged: false };
  const list = parsed(RefsSchema, json);
  if (list === undefined) return { refs: [], damaged: true };
  const refs = list.flatMap((item) => RefSchema.safeParse(item).data ?? []);
  return { refs, damaged: refs.length !== list.length };
}

export interface LinkedEvent<E> extends ReadRefs {
  readonly event: E;
  /** По виду ссылки: всё, к чему привели ссылки события, в порядке ссылок. */
  readonly targets: ReadonlyMap<string, readonly Target[]>;
}

function refIds(events: readonly ReadRefs[]): Map<string, Set<string>> {
  const ids = new Map<string, Set<string>>();
  for (const { refs } of events) for (const { type, id } of refs) {
    if (!Object.hasOwn(LINKS, type)) continue;
    const known = ids.get(type);
    if (known) known.add(id);
    else ids.set(type, new Set([id]));
  }
  return ids;
}

function readTargets(reader: SqlReader, idsByType: ReadonlyMap<string, ReadonlySet<string>>) {
  const found = new Map<string, Map<string, Target[]>>();
  for (const [type, ids] of idsByType) {
    const byKey = new Map<string, Target[]>();
    for (const { key, ...target } of reader.all<Target & { key: string }>(LINKS[type]!, [JSON.stringify([...ids])])) {
      const known = byKey.get(key);
      if (known) known.push(target);
      else byKey.set(key, [target]);
    }
    found.set(type, byKey);
  }
  return found;
}

/** Разрешает ссылки одним запросом на присутствующий вид и отдаёт события по очереди. */
export function* linkEvents<E extends { readonly refs: string | null }>(reader: SqlReader, events: readonly E[]): Iterable<LinkedEvent<E>> {
  const read = events.map((event) => ({ event, ...readRefs(event.refs) }));
  const found = readTargets(reader, refIds(read));
  for (const linked of read) {
    const targets = new Map<string, Target[]>();
    for (const { type, id } of linked.refs) {
      const reached = found.get(type)?.get(id);
      if (!reached) continue;
      const list = targets.get(type) ?? [];
      for (const target of reached) list.push(target);
      targets.set(type, list);
    }
    yield { ...linked, targets };
  }
}

/** Задачи проекта, к которым привели ссылки: без повторов, по возрастанию. */
const tasksOf = ({ targets }: LinkedEvent<unknown>, projectId: string): string[] => {
  const ids = new Set<string>();
  for (const list of targets.values()) for (const t of list) if (t.projectId === projectId) ids.add(t.taskId);
  return [...ids].sort();
};

/** Ссылка на попытку, иначе запись диспетчера, иначе тред с единственной попыткой; попытка чужого проекта не называется. */
function attemptOf({ targets }: LinkedEvent<unknown>, projectId: string): string | null {
  for (const type of ["execution_attempt", "remote_dispatch"]) {
    const own = targets.get(type)?.find((t) => t.projectId === projectId);
    if (own) return own.attemptId;
  }
  const byThread = targets.get("thread") ?? [];
  const one = new Set(byThread.map((t) => t.attemptId)).size === 1 ? byThread[0] : undefined;
  return one?.projectId === projectId ? one.attemptId : null;
}

export interface JournalScope {
  readonly projectId: string;
  readonly taskId?: string | undefined;
}

/** Ссылки на кампанию, заявку или сам проект видны в журнале проекта. */
function projectWide(reader: SqlReader, projectId: string): (refs: readonly Ref[]) => boolean {
  const campaigns = reader.all<{ id: string; run: string | null }>(
    "SELECT c.id, r.campaign_id AS run FROM campaign c LEFT JOIN pipeline_run r ON r.campaign_id = c.id WHERE c.project_id = ?", [projectId],
  );
  const ids = new Map<string, ReadonlySet<string>>([
    ["project", new Set([projectId])],
    ["campaign", new Set(campaigns.map(({ id }) => id))],
    ["pipeline_run", new Set(campaigns.flatMap(({ run }) => run === null ? [] : [run]))],
  ]);
  return (refs) => refs.some((r) => ids.get(r.type)?.has(r.id) === true);
}

interface Picked {
  readonly no: number;
  readonly linked: LinkedEvent<{ seq: number; refs: string | null }>;
  readonly taskIds: readonly string[];
}

/** Считаем номера и повреждения по всему журналу, сохраняем только записи нужной страницы. */
function pick(reader: SqlReader, { projectId, taskId }: JournalScope, before: number, limit: number) {
  const events = reader.all<{ seq: number; refs: string | null }>(`SELECT seq, entity_refs_json AS refs FROM event WHERE ${visibleJournalEvent("event")} ORDER BY seq`);
  const wide = taskId === undefined ? projectWide(reader, projectId) : () => false;
  const picked: Picked[] = [];
  let corruptRows = 0;
  let no = 0;
  for (const linked of linkEvents(reader, events)) {
    if (linked.damaged && linked.refs.length === 0) corruptRows += 1;
    const taskIds = tasksOf(linked, projectId);
    const own = taskId === undefined ? taskIds.length > 0 : taskIds.includes(taskId);
    if (!own && !wide(linked.refs)) continue;
    no += 1;
    if (no < before) picked[(no - 1) % limit] = { no, linked, taskIds };
  }
  return { shown: picked.sort((a, b) => b.no - a.no), corruptRows };
}

function rowOf({ no, linked, taskIds }: Picked, row: StoredRow, projectId: string): JournalRow {
  const actor = parsed(ActorSchema, row.actor_json) ?? null;
  const mode = row.approval_env_mode;
  const badActor = row.actor_json !== null && actor === null;
  const badPayload = row.payload_json !== null && parsed(z.unknown(), row.payload_json) === undefined;
  return {
    no,
    id: row.id,
    action: row.action,
    result: row.result,
    reason: row.reason,
    actor,
    commandId: row.command_id,
    originNodeId: row.origin_node_id,
    sourceTs: row.source_ts,
    receivedTs: row.received_ts,
    confidence: row.confidence,
    ...(mode === "P" || mode === "G" ? { ownerLevel: approvalLevel(mode) } : {}),
    taskIds,
    attemptId: attemptOf(linked, projectId),
    corrupt: linked.damaged || badActor || badPayload,
  };
}

export function journalPage(
  reader: SqlReader,
  target: JournalScope,
  before: number = Number.MAX_SAFE_INTEGER,
  limit: number = DEFAULT_LIMIT,
): JournalPage {
  const { shown, corruptRows } = pick(reader, target, before, limit);
  const stored = reader.all<StoredRow>(
    `SELECT seq, id, action, result,
       CASE WHEN ${readableJournalBody("event")} THEN reason END AS reason,
       actor_json, command_id, origin_node_id, source_ts, received_ts, confidence,
       CASE WHEN ${readableJournalBody("event")} THEN payload_json END AS payload_json,
            CASE WHEN action = 'task.accept' THEN (
              SELECT env_mode FROM approval WHERE approval.command_id = event.command_id AND outcome = 'ok'
            ) END AS approval_env_mode
     FROM event WHERE seq IN ${LISTED}`,
    [JSON.stringify(shown.map((p) => p.linked.event.seq))],
  );
  const bySeq = new Map(stored.map((row) => [row.seq, row]));
  const rows = shown.map((p) => rowOf(p, bySeq.get(p.linked.event.seq) as StoredRow, target.projectId));
  return { rows, nextBefore: rows.length === limit ? (rows[rows.length - 1] as JournalRow).no : null, corruptRows };
}

const InputSchema = z.strictObject({
  projectId: ref,
  taskId: ref.optional(),
  before: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(DEFAULT_LIMIT),
});

const exists = (reader: SqlReader, sql: string, params: SqlValue[]): boolean => reader.get(sql, params) !== undefined;

/** `journal.view`, с `taskId` — `history.view`. Порядок отказов — таблица исходов P4-13. */
export function readJournal(reader: SqlReader, allowed: ReadonlySet<string>, input: unknown): ReadResult<JournalPage> {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  const { projectId, taskId, before, limit } = request.data;
  if (!mayRead(allowed, projectId) || !exists(reader, "SELECT 1 AS x FROM project WHERE id = ?", [projectId])) return NOT_FOUND;
  if (taskId !== undefined && !exists(reader, "SELECT 1 AS x FROM task WHERE id = ? AND project_id = ?", [taskId, projectId])) return NOT_FOUND;
  return { ok: true, value: journalPage(reader, { projectId, taskId }, before, limit) };
}
