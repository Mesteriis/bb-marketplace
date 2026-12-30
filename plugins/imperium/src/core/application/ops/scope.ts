import type { SqlReader } from "../../storage/sql-port.ts";
// D148. Форма области зависит только от запроса. До допуска читаются только связи.
import type { CommandScope } from "../envelope.ts";
import type { OperationContext } from "../registry.ts";
import { OperationError, operationError } from "../errors.ts";
import { reject } from "./codes.ts";
import { EXECUTION_JOINS, EXECUTION_VALID } from "./execution-links.ts";

export interface TargetContext extends OperationContext {
  readonly allowsTarget?: (scope: CommandScope) => boolean;
  /**
   * Проверка связи — родителя (P6A-12, решение B): те же слои без разрешения слоя задачи, запреты прежние. Не подана —
   * родитель проверяется первой функцией, это строже.
   */
  readonly allowsRelated?: (scope: CommandScope) => boolean;
}

interface ScopeContext extends Pick<TargetContext, "allowsTarget" | "allowsRelated"> {
  readonly tx: SqlReader;
  readonly envelope: Pick<OperationContext["envelope"], "name" | "scope" | "expected_rev">;
}

export interface ParentLink {
  readonly campaign_id: string;
  readonly project_id: string;
  readonly parent_id: string | null;
}

type TaskLink = ParentLink & { id: string };
type NewTask = { project_id?: string; parent_id?: string };
type Proof = { kind: "task"; node?: string } | { kind: "campaign" } | { kind: "create"; body: NewTask } | { kind: "list" };

export const TASK_RELATIONS = `
  EXISTS (SELECT 1 FROM campaign c WHERE c.id = task.campaign_id
    AND (c.project_id IS NULL OR c.project_id = task.project_id))
  AND (task.parent_id IS NULL OR EXISTS (SELECT 1 FROM task parent
    WHERE parent.id = task.parent_id AND parent.project_id = task.project_id AND parent.campaign_id = task.campaign_id))`;

function matches(scope: CommandScope, target: CommandScope) {
  return (scope.project === undefined || scope.project === target.project)
    && (scope.campaign === undefined || scope.campaign === target.campaign);
}

function permitted(ctx: ScopeContext, target: CommandScope, parent: string | null) {
  const childAllowed = ctx.allowsTarget?.(target) === true;
  const related = ctx.allowsRelated ?? ctx.allowsTarget;
  const parentAllowed = parent === null || related?.({ ...target, task: parent }) === true;
  return childAllowed && parentAllowed && matches(ctx.envelope.scope, target);
}

function visible(ctx: ScopeContext, row: TaskLink, node?: string) {
  return permitted(ctx, {
    task: row.id, project: row.project_id, campaign: row.campaign_id, ...(node === undefined ? {} : { node }),
  }, row.parent_id);
}

function mayDisclose(ctx: ScopeContext, parent?: string) {
  return parent === undefined && Object.keys(ctx.envelope.scope).length === 1 && ctx.allowsTarget?.({}) === true;
}

// T760. После проверки формы, до любых свидетельств. У выдачи нет одной ревизии.
function checkViewRevision(ctx: ScopeContext) {
  if (ctx.envelope.expected_rev !== undefined) throw new OperationError(operationError("rev_unchecked"));
}

function proveTask(ctx: ScopeContext, node?: string) {
  const id = ctx.envelope.scope.task ?? reject("scope_required", { key: "task" });
  if (ctx.envelope.name === "view.history") checkViewRevision(ctx);
  const disclose = mayDisclose(ctx);
  const cancel = ctx.envelope.name === "task.cancel";
  const row = ctx.tx.get<TaskLink & { related: number }>(`
    SELECT task.id, task.campaign_id, task.project_id, task.parent_id,
      (${TASK_RELATIONS} ${cancel ? "AND " + EXECUTION_VALID : ""}) AS related
    FROM task ${cancel ? EXECUTION_JOINS : ""} WHERE task.id = ?`, [id]);
  if (!row && disclose) return reject("task_not_found", { id });
  if (!row || !visible(ctx, row, node) || !row.related) return reject("scope_mismatch");
  return id;
}

function campaignId(ctx: ScopeContext, body?: NewTask) {
  const scope = ctx.envelope.scope;
  if (scope.task !== undefined) return reject("scope_mismatch");
  if (body?.project_id !== undefined && scope.project !== undefined && body.project_id !== scope.project) return reject("scope_mismatch");
  return scope.campaign ?? reject("scope_required", { key: "campaign" });
}

function proveCampaign(ctx: ScopeContext, body?: NewTask) {
  const id = campaignId(ctx, body);
  const disclose = mayDisclose(ctx, body?.parent_id);
  const parent = body?.parent_id ?? null;
  const row = ctx.tx.get<{ project: string | null; related: number }>(`
    SELECT c.project_id AS project, (? IS NULL OR
      (p.campaign_id = c.id AND p.project_id = COALESCE(c.project_id, ?))) AS related
    FROM campaign c LEFT JOIN task p ON p.id = ? WHERE c.id = ?`,
  [parent, body?.project_id ?? null, parent, id]);
  if (!row) return disclose ? reject("campaign_not_found", { id }) : reject("scope_mismatch");
  return campaignTarget(ctx, id, row, disclose, body);
}

function resolveProject(campaignProject: string | null, disclose: boolean, body?: NewTask) {
  const project = campaignProject ?? body?.project_id;
  if (body && project === undefined) {
    return disclose ? reject("invalid_payload", { field: "project_id" }) : reject("scope_mismatch");
  }
  return project;
}

function campaignTarget(ctx: ScopeContext, campaign: string, row: { project: string | null; related: number }, disclose: boolean, body?: NewTask) {
  const project = resolveProject(row.project, disclose, body);
  const target = project === undefined ? { campaign } : { campaign, project };
  const allowed = permitted(ctx, target, body?.parent_id ?? null);
  const consistent = body?.project_id === undefined || body.project_id === project;
  if (!allowed || !consistent || !row.related) return reject("scope_mismatch");
  return { campaign, project };
}

function listPredicate(ctx: ScopeContext) {
  const scope = ctx.envelope.scope;
  if (!scope.project && !scope.campaign && !scope.task) return reject("scope_required", { key: "project" });
  checkViewRevision(ctx);
  return (row: TaskLink) => visible(ctx, row);
}

export function proveScope(ctx: ScopeContext, proof: { kind: "task"; node?: string }): string;
export function proveScope(ctx: ScopeContext, proof: { kind: "list" }): (row: TaskLink) => boolean;
export function proveScope(ctx: ScopeContext, proof: { kind: "campaign" } | { kind: "create"; body: NewTask }): { campaign: string; project: string | undefined };
export function proveScope(ctx: ScopeContext, proof: Proof) {
  const scope = ctx.envelope.scope;
  const node = proof.kind === "task" && ctx.envelope.name === "task.assign" ? proof.node : undefined;
  if (scope.node !== undefined && scope.node !== node) return reject("scope_mismatch");
  if (proof.kind === "list") return listPredicate(ctx);
  if (proof.kind === "task") return proveTask(ctx, node);
  return proveCampaign(ctx, proof.kind === "create" ? proof.body : undefined);
}

// До чтения состояния кампании доказываем область сразу всех затронутых задач.
export function resumeMembers(ctx: ScopeContext): string[] {
  if (ctx.envelope.scope.node !== undefined) return reject("scope_mismatch");
  const id = campaignId(ctx);
  const disclose = mayDisclose(ctx);
  const row = ctx.tx.get<{ project: string | null; members: string }>(`
    SELECT c.project_id AS project, (SELECT json_group_array(json_object(
      'id',task.id,'project_id',task.project_id,'campaign_id',task.campaign_id,
      'parent_id',task.parent_id,'related',(${TASK_RELATIONS})))
      FROM task WHERE task.campaign_id=c.id) AS members FROM campaign c WHERE c.id=?`, [id]);
  if (!row) return disclose ? reject("campaign_not_found", { id }) : reject("scope_mismatch");
  campaignTarget(ctx, id, { project: row.project, related: 1 }, disclose);
  const tasks: (TaskLink & { related: number })[] = JSON.parse(row.members);
  if (!tasks.every(task => visible(ctx, task) && task.related)) return reject("scope_mismatch");
  return tasks.map(task => task.id).sort();
}
