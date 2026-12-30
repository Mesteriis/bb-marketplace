import { cancelProjectMapRefresh } from "../../storage/project-map-refresh.ts";
// P3B-09: операции `project.bind` и `project.unbind` (R03, R25; D358, D369). Все записи в `project` и `project_binding`
// делает только этот файл: событие команды в той же транзакции пишет `execute` (D345). Факты репозитория берутся из снимка
// вызова, а не из тела.
import { z } from "zod";
import { ATTEMPT_TRANSITIONS, EXECUTION_STATES } from "../../domain/index.ts";
import { OperationError, operationError, RevConflictError } from "../errors.ts";
import { reject, rejectTemporary } from "../ops/codes.ts";
import type { OperationDef } from "../ops/register.ts";
import { parsePayload } from "../ops/shared.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import { bindSchema, projectIntent, refusalParams, storedAddress, type RepoFacts, type RepoFactsSlot } from "./repo-facts.ts";
import { isCommitId, readAnchor, repoIdentity, type Anchor } from "./repo-identity.ts";
import { IDEAS_NAME, ideasKey, isIdeasBindingTarget } from "./ideas.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { allowCreatedProject } from "../team/team-limits.ts";

export interface ProjectOperationDeps {
  /** Свой узел: привязка к чужому открывается только подписанными сведениями федерации (P31). */
  readonly nodeId: string;
  readonly snapshots: Pick<RepoFactsSlot, "take">;
  readonly onUnbind?: (tx: Tx, bindingId: string, projectId: string, by: { actor: string; now: number }) => void;
}

const MAX_NAME = 200;
const unbindSchema = z.strictObject({ binding_id: z.string().min(1) });
type BindBody = z.output<typeof bindSchema>;

interface Project {
  readonly id: string;
  readonly rev: number;
}
interface Binding {
  readonly id: string;
  readonly project_id: string;
  readonly state: string;
  readonly rev: number;
}
const BINDING = "SELECT id, project_id, state, rev FROM project_binding WHERE ";

/** Владелец подтверждён только проверенным доказательством этой команды (P3B-05d): вид и уровень субъекта не довод. */
function requireOwner(ctx: OperationContext): void {
  if (ctx.facts?.ownerProof !== undefined) return;
  throw new OperationError(operationError("permission_denied", { reason: "approval_required" }));
}

function requireRev(ctx: OperationContext): void {
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
}

/** Расхождение называет, чью ревизию перечитать: проекта или привязки (D753). */
function requireCurrent(ctx: OperationContext, entity: "project" | "project_binding", actual: number): void {
  const expected = ctx.envelope.expected_rev as number;
  if (expected !== actual) throw new RevConflictError(expected, actual, entity);
  ctx.checkRev(actual);
}

/** Область существующего проекта — он сам и ничего больше; у нового проекта области нет. */
function requireScope(ctx: OperationContext, project: string | undefined): void {
  const keys = Object.keys(ctx.envelope.scope);
  const own = project === undefined ? keys.length === 0 : keys.length === 1 && ctx.envelope.scope.project === project;
  if (!own) reject("scope_mismatch");
}

function requireNode(ctx: OperationContext, nodeId: string, own: string): void {
  if (nodeId !== own) reject("node_not_bindable");
  const row = ctx.tx.get<{ admission: string }>("SELECT admission FROM cluster_node WHERE node_id = ?", [own]);
  if (row !== undefined && row.admission !== "admitted") reject("node_not_bindable");
}

const loadProject = (ctx: OperationContext, id: string): Project =>
  ctx.tx.get<Project>("SELECT id, rev FROM project WHERE id = ?", [id]) ?? reject("project_not_found");

/** Пара «узел, проект BB»: активная занята, снятая возвращается только в свой проект. */
function freePair(ctx: OperationContext, body: BindBody): Binding | undefined {
  const pair = ctx.tx.get<Binding>(`${BINDING}node_id = ? AND bb_project_id = ?`, [body.node_id, body.bb_project_id]);
  if (pair?.state === "active") reject("binding_exists");
  if (pair !== undefined && pair.project_id !== body.project_id) reject("binding_bound_elsewhere");
  return pair;
}

function requireName(name: string | undefined): void {
  if (name !== undefined && (name.trim() === "" || [...name].length > MAX_NAME)) reject("project_name_invalid");
}

function takeFacts(ctx: OperationContext, deps: ProjectOperationDeps, body: BindBody): RepoFacts {
  const facts = deps.snapshots.take(projectIntent(ctx.envelope)) ?? rejectTemporary("repo_facts_unavailable");
  if ("refused" in facts) return rejectTemporary("repo_facts_unavailable", refusalParams(facts));
  if (facts.nodeId !== body.node_id || facts.bbProjectId !== body.bb_project_id) rejectTemporary("repo_facts_stale");
  return facts;
}

/** Отпечаток от названных корней; репозиторий без коммитов и с неполной историей идентичности не имеет. */
function identityOf(facts: RepoFacts, roots: readonly string[]): string {
  // Признаки сверяются по значению: на границе источника типы ничего не гарантируют.
  const known = facts.incomplete === false && isCommitId(facts.objectFormat, facts.headCommit);
  return (known ? repoIdentity(facts.objectFormat, roots) : undefined) ?? reject("repo_identity_unavailable");
}

const firstAnchor = (facts: RepoFacts): Anchor => ({ identity: identityOf(facts, facts.roots), base: (facts.headCommit as string).toLowerCase() });

/**
 * Следующая привязка сверяется с якорем. Опорный коммит обязан быть предком текущего: одного наличия объекта мало — чужой
 * репозиторий получает его `fetch`, ничего не сливая (T1254, D362).
 */
function verifiedAnchor(anchor: Anchor, facts: RepoFacts, relation: "ancestor" | "related" = "ancestor"): Anchor {
  const seen = facts.anchor;
  if (seen === undefined || String(seen.commit).toLowerCase() !== anchor.base.toLowerCase()) return rejectTemporary("repo_facts_stale");
  const current = identityOf(facts, facts.roots);
  if (seen.present !== true || (relation === "ancestor" && seen.ancestor !== true)) {
    return reject(current === anchor.identity ? "base_commit_unavailable" : "repo_mismatch");
  }
  if (relation === "related" && seen.ancestor !== true && seen.commonHistory !== true) return reject("repo_mismatch");
  if (identityOf(facts, seen.roots) !== anchor.identity) return reject("repo_mismatch");
  return anchor;
}

/** Адрес из снимка в разобранной форме; иная форма — отказ без записи, повтор после исправления настроек исполняется. */
function addressOf({ sourceRef }: RepoFacts): string | null {
  if (sourceRef === null) return null;
  return storedAddress(sourceRef) ?? rejectTemporary("repo_facts_unavailable", { reason: "repo_config_not_allowed" });
}

interface Target {
  readonly body: BindBody;
  readonly project: Project | undefined;
  readonly pair: Binding | undefined;
}

/** Имя проекта видно в интерфейсе: класс «текст» (P7-08b). */
const projectName = (ctx: OperationContext, name: string): string => cleanerOf(ctx.tx)?.text(name) ?? name;

/** Строка проекта растёт с новой привязкой; повторная привязка пары меняет только строку привязки. */
function writeProject(ctx: OperationContext, { body, project, pair }: Target): Project {
  if (project === undefined) {
    const id = ctx.newId();
    ctx.tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)", [id, projectName(ctx, body.new_project_name as string), ctx.now, ctx.now, ctx.actor.id]);
    return { id, rev: 1 };
  }
  if (pair !== undefined) return project;
  ctx.tx.run("UPDATE project SET rev = rev + 1, updated_at = ? WHERE id = ?", [ctx.now, project.id]);
  return { id: project.id, rev: project.rev + 1 };
}

/** Снятая пара возвращается той же строкой: `base_commit` и отпечаток не переписываются. */
function writeBinding(ctx: OperationContext, { body, pair }: Target, projectId: string, anchor: Anchor, sourceRef: string | null): { id: string; rev: number } {
  if (pair !== undefined) {
    ctx.tx.run("UPDATE project_binding SET state = 'active', source_ref = ?, ref_state = 'ok', ref_note = NULL, rev = rev + 1, updated_at = ? WHERE id = ?", [sourceRef, ctx.now, pair.id]);
    return { id: pair.id, rev: pair.rev + 1 };
  }
  const id = ctx.newId();
  ctx.tx.run(
    `INSERT INTO project_binding (id, project_id, node_id, bb_project_id, source_ref, base_commit, repo_identity_hash, state, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [id, projectId, body.node_id, body.bb_project_id, sourceRef, anchor.base, anchor.identity, ctx.now, ctx.now, ctx.actor.id],
  );
  return { id, rev: 1 };
}

function outcome(project: Project, binding: { id: string; rev: number }, newRev: number, state: "active" | "unbound"): OperationOutcome {
  return {
    entityRefs: [{ type: "project", id: project.id, rev: project.rev }, { type: "project_binding", id: binding.id, rev: binding.rev }],
    newRev, payload: { project_id: project.id, binding_id: binding.id, state },
  };
}

/** Всё, что решается без фактов репозитория: тело, версия, область, узел, проект и пара. */
function bindTarget(ctx: OperationContext, own: string, body: BindBody): Target {
  requireRev(ctx);
  requireScope(ctx, body.project_id);
  requireNode(ctx, body.node_id, own);
  if (isIdeasBindingTarget(ctx.tx, own, body.bb_project_id, body.project_id)) reject("project_not_found");
  const project = body.project_id === undefined ? undefined : loadProject(ctx, body.project_id);
  const pair = freePair(ctx, body);
  requireName(body.new_project_name);
  if (pair !== undefined) requireCurrent(ctx, "project_binding", pair.rev);
  else requireCurrent(ctx, "project", project?.rev ?? 0);
  return { body, project, pair };
}

const knownAnchor = (ctx: OperationContext, project: Project | undefined): Anchor | undefined =>
  project === undefined ? undefined : readAnchor(ctx.tx, project.id) ?? reject("project_anchor_invalid");

function recordBinding(ctx: OperationContext, target: Target, known: Anchor | undefined, facts: RepoFacts): OperationOutcome {
  const anchor = known === undefined ? firstAnchor(facts) : verifiedAnchor(known, facts);
  const address = addressOf(facts);
  const project = writeProject(ctx, target);
  const binding = writeBinding(ctx, target, project.id, anchor, address);
  return outcome(project, binding, target.pair === undefined ? project.rev : binding.rev, "active");
}

function bind(deps: ProjectOperationDeps): OperationHandler {
  return (ctx) => {
    requireOwner(ctx);
    const target = bindTarget(ctx, deps.nodeId, parsePayload(bindSchema, ctx));
    return recordBinding(ctx, target, knownAnchor(ctx, target.project), takeFacts(ctx, deps, target.body));
  };
}

/** Первая привязка знакомства в той же транзакции, что и пожелания владельца. */
export function bindIntroducedProject(ctx: OperationContext, nodeId: string, body: BindBody, facts: RepoFacts): OperationOutcome {
  requireOwner(ctx);
  const target = bindTarget(ctx, nodeId, body);
  if (facts.nodeId !== body.node_id || facts.bbProjectId !== body.bb_project_id) rejectTemporary("repo_facts_stale");
  return recordBinding(ctx, target, knownAnchor(ctx, target.project), facts);
}

/** Повторное знакомство проверяет якорь уже известной привязки, даже если его коммит остался в другой ветке. */
export function verifyIntroducedProject(ctx: OperationContext, nodeId: string, projectId: string, facts: RepoFacts): void {
  requireNode(ctx, facts.nodeId, nodeId);
  verifiedAnchor(readAnchor(ctx.tx, projectId) ?? reject("project_anchor_invalid"), facts, "related");
}

/** Служебная привязка следует правилам project.bind и записывается вместе с первой заявкой. */
export function bindIdeasProject(ctx: OperationContext, nodeId: string, facts: RepoFacts): string {
  requireOwner(ctx);
  requireNode(ctx, facts.nodeId, nodeId);
  const key = ideasKey(nodeId, facts.bbProjectId);
  if (!ctx.tx.get("SELECT 1 FROM meta WHERE key = ?", [key])) return rejectTemporary("repo_facts_stale");
  const body = { node_id: nodeId, bb_project_id: facts.bbProjectId, new_project_name: IDEAS_NAME };
  const pair = managedPair(ctx, nodeId, facts.bbProjectId);
  if (pair?.state === "active") {
    const anchor = readAnchor(ctx.tx, pair.project_id) ?? reject("project_anchor_invalid");
    verifiedAnchor(anchor, facts);
    return pair.project_id;
  }
  const project = pair === undefined ? undefined : loadProject(ctx, pair.project_id);
  return recordBinding(ctx, { body, project, pair }, knownAnchor(ctx, project), facts).entityRefs[0]!.id;
}

const managedPair = (ctx: OperationContext, nodeId: string, bbProjectId: string) =>
  ctx.tx.get<Binding>(`${BINDING}node_id = ? AND bb_project_id = ?`, [nodeId, bbProjectId]);

/** Продукт привязывается только вместе с дочерней заявкой. Чужая привязка считается занятием пары. */
export function bindProductProject(ctx: OperationContext, nodeId: string, name: string, facts: RepoFacts): string {
  requireOwner(ctx);
  requireNode(ctx, facts.nodeId, nodeId);
  requireName(name);
  if (managedPair(ctx, nodeId, facts.bbProjectId) !== undefined) reject("binding_exists");
  const body = { node_id: nodeId, bb_project_id: facts.bbProjectId, new_project_name: name };
  allowCreatedProject(ctx.tx, facts.bbProjectId, { now: ctx.now, actorId: ctx.actor.id });
  return recordBinding(ctx, { body, project: undefined, pair: undefined }, undefined, facts).entityRefs[0]!.id;
}

/** Чужая и несуществующая привязки неразличимы: отказ области идёт раньше всего, что раскрыло бы состояние. */
function ownBinding(ctx: OperationContext, id: string): Binding {
  const { scope } = ctx.envelope;
  const row = ctx.tx.get<Binding>(`${BINDING}id = ?`, [id]);
  if (row === undefined || row.project_id !== scope.project) return reject("scope_mismatch");
  requireScope(ctx, row.project_id);
  return row;
}

/** Конечные состояния попытки — из таблицы переходов; очередь и неизвестный исход конечными не являются (D800). */
const FINAL_STATES = EXECUTION_STATES.filter((state) => ATTEMPT_TRANSITIONS[state].length === 0);

function requireIdle(ctx: OperationContext, projectId: string): void {
  const open = ctx.tx.get(
    `SELECT 1 FROM execution_attempt a JOIN task t ON t.id = a.task_id
     WHERE t.project_id = ? AND a.execution_state NOT IN (${FINAL_STATES.map(() => "?").join(", ")}) LIMIT 1`,
    [projectId, ...FINAL_STATES],
  );
  if (open !== undefined) reject("project_busy");
}

const unbind = (deps: ProjectOperationDeps): OperationHandler => (ctx) => {
  requireOwner(ctx);
  const { binding_id } = parsePayload(unbindSchema, ctx);
  requireRev(ctx);
  const row = ownBinding(ctx, binding_id);
  if (row.state !== "active") reject("binding_not_active");
  requireCurrent(ctx, "project_binding", row.rev);
  requireIdle(ctx, row.project_id);
  cancelProjectMapRefresh(ctx.tx, row.project_id);
  ctx.tx.run("UPDATE project_binding SET state = 'unbound', rev = rev + 1, updated_at = ? WHERE id = ?", [ctx.now, row.id]);
  deps.onUnbind?.(ctx.tx, row.id, row.project_id, { actor: ctx.actor.id, now: ctx.now });
  return outcome(loadProject(ctx, row.project_id), { id: row.id, rev: row.rev + 1 }, row.rev + 1, "unbound");
};

const COMMON = ["permission_denied", "invalid_payload", "scope_mismatch"] as const;

export const PROJECT_BIND_ERRORS = [
  ...COMMON, "project_not_found", "project_anchor_invalid", "binding_exists", "binding_bound_elsewhere", "node_not_bindable",
  "repo_facts_unavailable", "repo_facts_stale", "repo_identity_unavailable", "repo_mismatch", "base_commit_unavailable", "project_name_invalid",
] as const;

export function createProjectOperations(deps: ProjectOperationDeps): OperationDef[] {
  return [
    {
      name: "project.bind", handler: bind(deps),
      errors: PROJECT_BIND_ERRORS,
    },
    { name: "project.unbind", handler: unbind(deps), errors: [...COMMON, "binding_not_active", "project_busy"] },
  ];
}
