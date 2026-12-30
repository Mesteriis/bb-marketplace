import { BLOCK_REASONS_BY_AVAILABILITY, transitionTask, type TaskAvailability, type TaskPhase } from "../../domain/index.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { OperationError, operationError } from "../errors.ts";
import type { OperationContext } from "../registry.ts";
import { readRecomputeLinks } from "./execution-links.ts";
import { BLOCK_ORDER, type BlockState } from "./rules.ts";
import { OWN_NODE, type TaskRow } from "./shared.ts";
import { parseResume, type ResumeSource, type RawResume } from "./resume-source.ts";
import { resumeReasons } from "./resume-rules.ts";

const snapshot = Symbol("resume");
export type ResumeFacts = NonNullable<ReturnType<typeof createResumeFacts>>;

export function hasResumeFacts(port?: ResumeFacts) {
  return typeof port?.[snapshot] === "function";
}

function unavailable(): never {
  throw new OperationError(operationError("permission_denied", { reason: "snapshot_unavailable" }, { retryable: true }));
}

/**
 * Фаза, из которой цель ушла в архив, — по событию `task.archive` своего узла (в `archived` ведёт только эта операция,
 * `payload.from`/`to`). Нет события или оно повреждено — приёмка не доказана. Индекса по сущности нет: чтение линейное (T1189).
 */
function archivedFrom(reader: SqlReader, taskId: string): TaskPhase {
  const row = reader.get<{ payload_json: string | null }>(`
    SELECT payload_json FROM event
    WHERE action = 'task.archive' AND result = 'ok' AND origin_node_id = ${OWN_NODE}
      AND CASE WHEN json_valid(entity_refs_json) THEN EXISTS (SELECT 1 FROM json_each(entity_refs_json) r
        WHERE json_extract(r.value,'$.type') = 'task' AND json_extract(r.value,'$.id') = ?) ELSE 0 END
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.to') = 'archived' ELSE 1 END
    ORDER BY seq DESC LIMIT 1`, [taskId]);
  // Повреждённый JSON бросает разбор — `recompute` переведёт это в тот же отказ.
  const from = (JSON.parse(row?.payload_json ?? "null") as { from?: TaskPhase } | null)?.from;
  return from !== undefined && transitionTask(from, "archived").ok ? from : unavailable();
}

/** data-schema §0a.3 (T1186): результат цели принят — `accepted` либо `archived` из `accepted`. */
export function resultAccepted(reader: SqlReader, target: { id: string | null; phase: string | null }) {
  if (target.id === null) return unavailable();
  if (target.phase === "archived") return archivedFrom(reader, target.id) === "accepted";
  return target.phase === "accepted";
}

// `discovered_from` — происхождение находки, не блокирует (data-schema §2). Любой иной вид блокирует.
function dependencyOpen(reader: SqlReader, taskId: string) {
  const targets = reader.all<{ id: string | null; phase: string | null }>(`
    SELECT t.id, t.phase FROM task_dependency d LEFT JOIN task t ON t.id = d.depends_on_task_id
    WHERE d.task_id = ? AND d.kind IS NOT 'discovered_from'`, [taskId]);
  // Сначала проверяются все цели: недоказанная отменяет пересчёт, даже если другая уже открыта.
  return targets.map(target => resultAccepted(reader, target)).includes(false);
}

// Состояние допуска вне перечня data-schema §1 — повреждённый факт.
function admission(reader: SqlReader, node: string) {
  const row = reader.get<{ admission: string }>("SELECT admission FROM cluster_node WHERE node_id=?", [node]);
  if (!row) return unavailable();
  if (!["pending", "admitted", "draining", "revoked", "quarantined"].includes(row.admission)) return unavailable();
  return row.admission;
}

function readAssignment(reader: SqlReader, task: TaskRow, id?: string) {
  const assignment = id === undefined ? undefined : reader.get<{ assignee_node_id: string; profile_revision_id: string }>(
    "SELECT assignee_node_id,profile_revision_id FROM assignment WHERE id=? AND task_id=?", [id, task.id]);
  if (id !== undefined && !assignment) return unavailable();
  return assignment;
}

/**
 * Без строки cluster установка одноузловая (ADR-0001): controller — сам этот узел. Так записана `standalone` без
 * `cluster_id`; участник кластера, которому строка ещё не пришла, controller не знает.
 */
function soleNode(reader: SqlReader, controller: RawResume["controller"]) {
  const own = reader.get(`SELECT 1 AS x FROM meta n JOIN meta r ON r.key = 'role' AND r.value = 'standalone'
    WHERE n.key = 'node_id' AND n.value = ? AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'cluster_id')`, [controller.id]);
  return own !== undefined && controller.role === "controller";
}

/**
 * Роль узла из cluster_node порт не перекрывает; узел, которого локально нет, по ней сверить не с чем. Сам controller
 * обязан быть доказан: назван в cluster (расхождение и пустое значение не доказывают, D322 г) либо это одиночный узел.
 */
function checkController(reader: SqlReader, controller: RawResume["controller"]) {
  const row = reader.get<{ role: string }>("SELECT role FROM cluster_node WHERE node_id=?", [controller.id]);
  if (row && row.role !== controller.role) return unavailable();
  const named = reader.all<{ node: string | null }>("SELECT controller_node_id AS node FROM cluster");
  const proven = named.length === 0 ? soleNode(reader, controller) : named.every(cluster => cluster.node === controller.id);
  if (!proven) return unavailable();
}

/** Узел попытки сверяется только с её собственным назначением: после переназначения он вправе отличаться. */
function checkExecutor(attempt: { assignment_id: string; node_id: string | null } | null, assignment?: string, assigned?: string) {
  if (attempt !== null && attempt.assignment_id === assignment && attempt.node_id !== assigned) return unavailable();
}

function localTarget(reader: SqlReader, task: TaskRow, data: RawResume) {
  const links = readRecomputeLinks(reader, task);
  if (!links) return unavailable();
  const id = task.current_assignment_id ?? links.attempt?.assignment_id;
  const assignment = readAssignment(reader, task, id);
  const assigned = assignment?.assignee_node_id;
  checkExecutor(links.attempt, id, assigned);
  if (data.node?.id !== assigned || data.required.revision !== (assignment?.profile_revision_id ?? null)) return unavailable();
  checkController(reader, data.controller);
  return {
    admission: assigned === undefined ? undefined : admission(reader, assigned),
    unknown: links.attempt?.state === "unknown",
  };
}

export function resumeAvailability(active: readonly string[]): BlockState {
  const block_reason = BLOCK_ORDER.find(key => active.includes(key));
  if (!block_reason) return { availability: "runnable", block_reason: null };
  for (const [group, reasons] of Object.entries(BLOCK_REASONS_BY_AVAILABILITY)) {
    if (reasons.some(reason => reason === block_reason)) return { availability: group as TaskAvailability, block_reason };
  }
  return unavailable();
}

/** T996. Поставщик читает исходные данные в той же Tx, локальные факты проверяются здесь. */
export function createResumeFacts(source: ResumeSource) {
  function read(reader: SqlReader, task: TaskRow, now: number) {
    const data = parseResume(source(reader, { ...task }, now), task, now);
    if (!data) return unavailable();
    const target = localTarget(reader, task, data);
    // Вход в разрешённую на запись Tx уже исключил safe_mode.
    return {
      ...resumeReasons(data, target.admission),
      unknown_attempt_state: target.unknown,
      dependency_open: dependencyOpen(reader, task.id),
    };
  }
  return typeof source === "function" ? Object.freeze({ [snapshot]: read }) : undefined;
}

export function recompute(ctx: OperationContext, task: TaskRow, load: ResumeFacts): BlockState {
  try {
    const flags = load[snapshot](ctx.tx, task, ctx.now);
    return resumeAvailability(Object.entries(flags).filter(([, value]) => value).map(([key]) => key));
  } catch {
    return unavailable();
  }
}

export function saveAvailability(ctx: OperationContext, task: TaskRow, restored: BlockState) {
  ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev,
    set: { availability: restored.availability, block_reason: restored.block_reason, updated_at: ctx.now } });
  return { type: "task", id: task.id, rev: task.rev + 1 };
}
