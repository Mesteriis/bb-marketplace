// Просмотр (P3B-04): view.filter, view.history, view.search. Результат команды — ссылки на сущности (`Result.entity_refs`),
// ограниченные областью субъекта: просмотр требует хотя бы одного из ключей project, campaign или task.
// Чистые функции чтения принимают `SqlReader`: ими же пользуются RPC чтения (P3C-06) без записи в журнал.
import { z } from "zod";
import { BLOCK_REASONS, TASK_AVAILABILITY, TASK_PHASES } from "../../domain/index.ts";
import type { SqlReader, SqlValue } from "../../storage/sql-port.ts";
import type { CommandScope } from "../envelope.ts";
import type { EntityRef } from "../result.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { listedFor } from "../pipeline-gate.ts";
import { reject } from "./codes.ts";
import { TASK_RELATIONS, proveScope, type ParentLink } from "./scope.ts";
import { loadTask, nonEmpty, parsePayload } from "./shared.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";

const LIMIT = z.number().int().min(1).max(200).default(50);
const SearchPayload = z.object({ query: nonEmpty, limit: LIMIT }).strict();
const FilterPayload = z.object({
  phase: z.enum(TASK_PHASES).optional(), availability: z.enum(TASK_AVAILABILITY).optional(), block_reason: z.enum(BLOCK_REASONS).optional(), limit: LIMIT,
}).strict();
const HistoryPayload = z.object({ limit: LIMIT }).strict();

export interface TaskFilter {
  readonly phase?: string;
  readonly availability?: string;
  readonly block_reason?: string;
}

interface Found {
  readonly id: string;
  readonly title: string;
  readonly rev: number;
}

type Visible = (row: ParentLink & { id: string }) => boolean;
const withoutParent: Visible = (row) => row.parent_id === null;

// Сведения о родителе нужны только проверке. Возвращаем прежнюю форму результата.
function visibleTasks(rows: (Found & ParentLink)[], visible: Visible, limit: number, matches?: (row: Found) => boolean): Found[] {
  const allowed = rows.filter(visible);
  const hits = matches ? allowed.filter(matches) : allowed;
  return hits.slice(0, limit).map(({ id, title, rev }) => ({ id, title, rev }));
}

/** Условие области: проект, кампания и задача команды — каждая заданная ключом сужает выборку; без них область не задана и просмотр запрещён. */
function scopeClause(scope: CommandScope): { sql: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  if (scope.project !== undefined) (parts.push("project_id = ?"), params.push(scope.project));
  if (scope.campaign !== undefined) (parts.push("campaign_id = ?"), params.push(scope.campaign));
  if (scope.task !== undefined) (parts.push("id = ?"), params.push(scope.task));
  if (scope.node !== undefined) reject("scope_mismatch");
  if (parts.length === 0) return reject("scope_required", { key: "project" });
  parts.push(TASK_RELATIONS);
  return { sql: parts.join(" AND "), params };
}

export function filterTasks(reader: SqlReader, scope: CommandScope, filter: TaskFilter, limit: number, visible: Visible = withoutParent): Found[] {
  const area = scopeClause(scope);
  // По умолчанию закрытые фазы скрыты (data-schema §0): явно выбранная фаза показывается как есть.
  const parts = filter.phase === undefined ? [area.sql, "phase NOT IN ('archived', 'cancelled')"] : [area.sql];
  const params = [...area.params];
  for (const key of ["phase", "availability", "block_reason"] as const) {
    const value = filter[key];
    if (value !== undefined) (parts.push(`${key} = ?`), params.push(value));
  }
  const rows = reader.all<Found & ParentLink>(`SELECT id, title, rev, parent_id, campaign_id, project_id FROM task WHERE ${parts.join(" AND ")} ORDER BY priority DESC, id`, params);
  return visibleTasks(rows, visible, limit);
}

/** Поиск по подстроке имени и идентификатора без учёта регистра. Сравнение в коде: `LIKE` SQLite не различает регистр только у ASCII, «ТЗ» и «тз» разошлись бы. */
export function searchTasks(reader: SqlReader, scope: CommandScope, query: string, limit: number, visible: Visible = withoutParent): Found[] {
  const area = scopeClause(scope);
  const needle = query.trim().toLocaleLowerCase("ru");
  const rows = reader.all<Found & ParentLink>(`SELECT id, title, rev, parent_id, campaign_id, project_id FROM task WHERE ${area.sql} ORDER BY id`, area.params);
  return visibleTasks(rows, visible, limit, (r) => r.title.toLocaleLowerCase("ru").includes(needle) || r.id.toLocaleLowerCase("ru").includes(needle));
}

const taskRefs = (rows: readonly Found[]): EntityRef[] => rows.map((r) => ({ type: "task", id: r.id, rev: r.rev }));

export function viewFilter(): OperationHandler {
  return (ctx) => {
    const { limit, ...filter } = parsePayload(FilterPayload, ctx);
    return { entityRefs: taskRefs(filterTasks(ctx.tx, ctx.envelope.scope, filter, limit, listedFor(ctx.tx, ctx.actor, ctx.envelope.scope, proveScope(ctx, { kind: "list" })))), payload: { filter } };
  };
}

export function viewSearch(): OperationHandler {
  return (ctx) => {
    const p = parsePayload(SearchPayload, ctx);
    return { entityRefs: taskRefs(searchTasks(ctx.tx, ctx.envelope.scope, p.query, p.limit, listedFor(ctx.tx, ctx.actor, ctx.envelope.scope, proveScope(ctx, { kind: "list" })))), payload: { query: cleanerOf(ctx.tx)?.text(p.query) ?? p.query } };
  };
}

export function viewHistory(): OperationHandler {
  return (ctx: OperationContext) => {
    const p = parsePayload(HistoryPayload, ctx);
    const task = loadTask(ctx);
    // Номер внутри истории задачи вычисляется до ограничения страницы. Глобальный seq наружу не выходит.
    const events = ctx.tx.all<EntityRef>(`
      SELECT 'event' AS type, id, row_number() OVER (ORDER BY seq) AS rev
      FROM event WHERE EXISTS (
        SELECT 1 FROM json_each(event.entity_refs_json) ref
        WHERE json_extract(ref.value, '$.type') = 'task' AND json_extract(ref.value, '$.id') = ?
      ) ORDER BY seq DESC LIMIT ?`, [task.id, p.limit]);
    return { entityRefs: events, payload: { task: task.id } };
  };
}
