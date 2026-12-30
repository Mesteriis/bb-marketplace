// Замена цели зависимости вручную (P3B-04g, D330): выход из тупика «задача зависит от цели, которую уже не примут».
// Право — `change.decide`: guard отдаёт его только владельцу с подтверждённым `OwnerProof` и проверяет до разбора тела.
// Порядок отказов — таблица карточки. Граф и его версию пишет `rust-task-graph.ts`; закрытие зависимости — правило пересчёта.
import { z } from "zod";
import type { RustCorePort } from "../../domain/dependencies.ts";
import type { TaskPhase } from "../../domain/index.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { OperationError, operationError } from "../errors.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import type { ErrorParams } from "../result.ts";
import { isPipeline } from "../pipeline-gate.ts";
import { graphRevision, recordTaskDependencies, replaceTaskDependency } from "../rust-task-graph.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { recompute, resultAccepted, saveAvailability, type ResumeFacts } from "./recompute.ts";
import { isClosed, loadTask, nonEmpty, parsePayload, type TaskRow } from "./shared.ts";

/** `to` обязателен: пропуск не означает «снять». */
const ReplacePayload = z.object({ from: nonEmpty, to: nonEmpty.nullable() }).strict();

const ABSENT: RustCorePort = {
  call() {
    throw new Error("порт ядра графа не подключён");
  },
};

interface Target {
  readonly id: string;
  readonly phase: TaskPhase;
  readonly campaign_id: string;
}

const readTarget = (reader: SqlReader, id: string) => reader.get<Target>("SELECT id, phase, campaign_id FROM task WHERE id = ?", [id]);

/** Приёмка по тому же правилу, что при пересчёте. Не доказать (нет строки, события, событие повреждено) — отказ. */
function proven(reader: SqlReader, target: Target | undefined) {
  try {
    return resultAccepted(reader, { id: target?.id ?? null, phase: target?.phase ?? null });
  } catch {
    throw new OperationError(operationError("permission_denied", { reason: "snapshot_unavailable" }, { retryable: true }));
  }
}

/** Цель уже не примут: отменена либо ушла в архив не из `accepted`. */
function neverAccepted(reader: SqlReader, target: Target | undefined): boolean {
  if (target?.phase === "cancelled") return true;
  return !proven(reader, target) && target?.phase === "archived";
}

function checkPrevious(reader: SqlReader, task: TaskRow, from: string): void {
  const held = reader.get("SELECT 1 AS x FROM task_dependency WHERE task_id = ? AND depends_on_task_id = ? AND kind = 'blocks'", [task.id, from]);
  if (!held) reject("dependency_not_found");
  if (!neverAccepted(reader, readTarget(reader, from))) reject("dependency_replace_not_allowed");
}

/** Новая цель той же кампании, не сама задача и не уже связанная с ней (в том числе прежняя). */
function checkNext(reader: SqlReader, task: TaskRow, to: string): void {
  const target = readTarget(reader, to);
  const linked = reader.get("SELECT 1 AS x FROM task_dependency WHERE task_id = ? AND depends_on_task_id = ?", [task.id, to]);
  if (to === task.id || target?.campaign_id !== task.campaign_id || linked) reject("dependency_target_invalid");
  if (neverAccepted(reader, target)) reject("dependency_target_invalid");
}

/** Путь цикла — строкой JSON: параметры отказа только скалярные (`ErrorParams`), а id — произвольные строки. */
const cyclePath = (path: string[] = []): ErrorParams => ({ path: JSON.stringify(path) });

/** Отказ записи графа. Код вне перечня — ошибка программы (например, единица открыта без `immediate`). */
function graphRefused({ code, params }: { code: string; params: { path?: string[] } }): never {
  switch (code) {
    case "core_unavailable": return rejectTemporary("core_unavailable");
    case "dependency_cycle": return reject("dependency_cycle", cyclePath(params.path));
    case "task_graph_corrupt": return reject("task_graph_corrupt", cyclePath(params.path));
    case "limit_exceeded": return reject("limit_exceeded");
    case "dependency_target_invalid": return reject("dependency_target_invalid");
    default: throw new Error(`Замена зависимости: отказ графа «${code}» ${JSON.stringify(params)}.`);
  }
}

/** Причина задачи — тем же пересчётом, что при снятии паузы; задача на паузе не пишется (§0a.3 п.1). */
function recomputed(ctx: OperationContext, task: TaskRow, facts: ResumeFacts) {
  const same = { type: "task", id: task.id, rev: task.rev };
  if (task.availability === "paused") return same;
  const next = recompute(ctx, task, facts);
  if (next.availability === task.availability && next.block_reason === task.block_reason) return same;
  return saveAvailability(ctx, task, next);
}

/** `expected_rev` и `new_rev` — версия графа кампании, не ревизия задачи. */
export function taskDependencyReplace(core: RustCorePort | undefined, facts: ResumeFacts): OperationHandler {
  return (ctx) => {
    const { from, to } = parsePayload(ReplacePayload, ctx);
    if (ctx.envelope.expected_rev === undefined) return reject("invalid_payload", { field: "expected_rev" });
    const task = loadTask(ctx);
    if (isClosed(task.phase)) return reject("task_closed", { phase: task.phase });
    const revision = graphRevision(ctx.tx, task.campaign_id);
    ctx.checkRev(Number(revision));
    checkPrevious(ctx.tx, task, from);
    if (to !== null) checkNext(ctx.tx, task, to);
    const written = replaceTaskDependency(
      ctx.tx, { campaignId: task.campaign_id, task: task.id, from, to, expectedRev: revision },
      { core: core ?? ABSENT, now: ctx.now, createdBy: ctx.actor.id },
    );
    if (!written.ok) return graphRefused(written.error);
    const { graph_rev_before, graph_rev_after } = written.value;
    return {
      entityRefs: [recomputed(ctx, task, facts)], newRev: graph_rev_after,
      payload: { task_id: task.id, kind: "blocks", from, to, graph_rev_before, graph_rev_after },
    };
  };
}

const AddPayload = z.object({ depends_on: nonEmpty }).strict();

/** Есть ли у задачи блокирующая зависимость, чей результат ещё не принят. */
const openDependency = (reader: SqlReader, taskId: string): boolean => reader.all<{ id: string | null; phase: string | null }>(
  "SELECT t.id, t.phase FROM task_dependency d LEFT JOIN task t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND d.kind IS NOT 'discovered_from'",
  [taskId],
).map((target) => resultAccepted(reader, target)).includes(false);

const setAvailability = (ctx: OperationContext, task: { readonly id: string; readonly rev: number }, availability: string, reason: string | null): void =>
  ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { availability, block_reason: reason, updated_at: ctx.now } });

/**
 * `task.dependency_add` (К6, T1575): связь двух карточек одной заявки. Только политике `pipeline`; что заявка идёт и зависимая —
 * карточка названной заявки, сверяет её слой права в этой же транзакции. Повтор второй записи не заводит.
 */
export function taskDependencyAdd(core: RustCorePort | undefined): OperationHandler {
  return (ctx) => {
    if (!isPipeline(ctx.actor)) throw new OperationError(operationError("permission_denied", { reason: "not_granted" }));
    const { depends_on } = parsePayload(AddPayload, ctx);
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (isClosed(task.phase)) return reject("task_closed", { phase: task.phase });
    const pair = ctx.tx.get(
      "SELECT 1 AS x FROM pipeline_card c JOIN pipeline_card other ON other.campaign_id = c.campaign_id WHERE c.task_id = ? AND other.task_id = ?",
      [task.id, depends_on],
    );
    if (pair === undefined) return reject("dependency_target_invalid");
    const written = recordTaskDependencies(
      ctx.tx, { campaignId: task.campaign_id, edges: [{ task: task.id, dependsOn: depends_on }] },
      { core: core ?? ABSENT, now: ctx.now, createdBy: ctx.actor.id },
    );
    if (!written.ok) return graphRefused(written.error);
    // Пуск читает только доступность задачи: до приёмки предшественницы зависимая заблокирована.
    const hold = task.availability === "runnable" && openDependency(ctx.tx, task.id);
    if (hold) setAvailability(ctx, task, "blocked", "dependency_open");
    const rev = hold ? task.rev + 1 : task.rev;
    return { entityRefs: [{ type: "task", id: task.id, rev }], newRev: rev, payload: { task_id: task.id, depends_on, recorded: written.value.recorded } };
  };
}

/** Предшественница принята: зависимые без других открытых зависимостей снова свободны. */
export function releaseDependents(ctx: OperationContext, acceptedId: string): void {
  const waiting = ctx.tx.all<{ id: string; rev: number }>(
    "SELECT t.id, t.rev FROM task_dependency d JOIN task t ON t.id = d.task_id WHERE d.depends_on_task_id = ? AND t.availability = 'blocked' AND t.block_reason = 'dependency_open'",
    [acceptedId],
  );
  for (const task of waiting.filter((one) => !openDependency(ctx.tx, one.id))) setAvailability(ctx, task, "runnable", null);
}
