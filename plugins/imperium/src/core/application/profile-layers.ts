// Порт слоёв прав (P6A-12; D425, пункты 1, 4, 6 и решение B). Источник — основание, установленное границей субъекта: порт
// ничего не определяет сам, ни тело, ни область команды не читает, только читает базу тем же читателем, что и команда.
// Слои статические: под область команды не вычисляются. Основания нет — значения нет, и слой роли пуст.
import type { SqlReader } from "../storage/sql-port.ts";
import { AUTOMATION_POLICIES, isAutomationPolicy, policyLayer } from "./automation-policies.ts";
import { pipelineAllows } from "./pipeline-gate.ts";
import type { GuardRequest } from "./execute.ts";
import type { ProfileLayers } from "./ops/snapshot.ts";
import type { InvariantClass, PermissionLayers, RightEntry } from "./permissions/effective.ts";
import { isPermissionAction, PERMISSION_ACTIONS, type PermissionAction } from "./permissions/vocab.ts";
import { provenReviewTasks } from "./review-grant.ts";

/** Проверенное чтение опубликованной ревизии; подаёт композиция (`organization/published-authority.ts`). */
export type ReadAuthority = (reader: SqlReader, revisionId: string) =>
  { readonly profileId: string; readonly kind: string; readonly actions: readonly string[] } | undefined;

export interface ProfileLayersDeps {
  /** Не подана — у исполнителя слоёв нет. */
  readonly readAuthority?: ReadAuthority;
}

/** Цель слоя задачи: своя задача попытки, без области (границу даёт слой проекта) или задачи поручения. */
type TaskRule = "own" | "any" | "review";

/** Действия, которого здесь нет, слой задачи не разрешает (закрытая сторона); `task.cancel` и `task.archive` — нет намеренно (D422). */
const TASK_RULES: Readonly<Partial<Record<PermissionAction, TaskRule>>> = Object.freeze({
  "task.update": "own", "review.request": "own", "result.report": "own", "task.estimate.set": "own", "task.handoff": "own", "question.ask": "own",
  "thread.send": "own", "command.run": "own", "workspace.write": "own", "mcp.call": "own",
  "task.view": "any", "campaign.view": "any", "history.view": "any", "journal.view": "any", "node.view": "any", "comment.add": "any",
  "context.request": "any", "change.create": "any", "question.answer": "any",
  "task.pause": "any", "campaign.pause": "any", "freeze_new": "any", "request_stop": "any",
  "task.create": "any", "task.assign": "any", "task.resume": "any", "campaign.finish": "any",
  "change.decide": "any", "requirement.modify": "any", "special.assassinorum.authorize": "any",
  "backup.run": "any", "export.run": "any",
  "review.verify": "review", "acceptance.record": "review",
});

/** Действие слой задачи разрешает исполнителю только над своей задачей — экран говорит это у перечня подписи (P4-15). */
export const limitedToOwnTask = (action: PermissionAction): boolean => TASK_RULES[action] === "own";

/** Предмет — установка: у слоя проекта запись без области. */
const INSTALLATION: ReadonlySet<PermissionAction> = new Set(["backup.run", "export.run"]);

const CLASS_OF_KIND: ReadonlyMap<string, InvariantClass> = new Map([["commissar", "supervision"], ["assassin_specialist", "assassinorum"]]);

function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

const ALL = Object.freeze({ allow: "all" } as const);
const OPEN: PermissionLayers = frozen({ organization: ALL, project: ALL, role: ALL, task: ALL, platform: ALL });

interface Target {
  readonly taskId: string;
  readonly projectId: string;
  readonly campaignId: string;
  readonly reviewTasks: readonly string[];
}

/** По словарю, а не по ревизии: иначе «не выдано ролью» было бы неотличимо от «чужой проект». */
const projectEntries = ({ taskId, projectId, campaignId }: Target): RightEntry[] => PERMISSION_ACTIONS.flatMap((action) =>
  INSTALLATION.has(action) ? [{ action }] : [{ action, scope: { project: projectId, campaign: campaignId } }, { action, scope: { task: taskId } }]);

function taskEntries(action: PermissionAction, { taskId, reviewTasks }: Target): RightEntry[] {
  const rule = Object.hasOwn(TASK_RULES, action) ? TASK_RULES[action] : undefined;
  if (rule === undefined) return [];
  if (rule === "any") return [{ action }];
  return (rule === "own" ? [taskId] : reviewTasks).map((task) => ({ action, scope: { task } }));
}

/** Задача назначения и доказанное поручение этого назначения. */
function targetOf(reader: SqlReader, assignmentId: string, taskId: string): Target | undefined {
  const row = reader.get<{ project_id: string; campaign_id: string; authority_json: string }>(
    `SELECT t.project_id, t.campaign_id, s.authority_json FROM task t
       JOIN assignment s ON s.task_id = t.id WHERE s.id = ? AND t.id = ?`,
    [assignmentId, taskId],
  );
  if (row === undefined) return undefined;
  const assignment = { id: assignmentId, authorityJson: row.authority_json, projectId: row.project_id, campaignId: row.campaign_id };
  return { taskId, projectId: row.project_id, campaignId: row.campaign_id, reviewTasks: provenReviewTasks(reader, assignment) };
}

export interface ExecutorSource {
  readonly taskId: string;
  readonly assignmentId: string;
  /** Проверенное чтение ревизии назначения; нет его — слоёв нет. */
  readonly authority: ReturnType<ReadAuthority>;
}

export interface ExecutorProfile {
  readonly profile: ProfileLayers;
  /** Область своей задачи. */
  readonly scope: { readonly task: string; readonly project: string; readonly campaign: string };
  /** Действия ревизии. */
  readonly actions: readonly string[];
}

/** Слои исполнителя назначения над его задачей: одни и те же для команды его попытки и для снимка пуска. */
export function executorLayers(reader: SqlReader, { taskId, assignmentId, authority }: ExecutorSource): ExecutorProfile | undefined {
  const target = targetOf(reader, assignmentId, taskId);
  if (target === undefined || authority === undefined) return undefined;
  const layers: PermissionLayers = {
    organization: ALL,
    project: { allow: projectEntries(target) },
    role: { allow: authority.actions.filter(isPermissionAction).map((action) => ({ action })) },
    task: { allow: PERMISSION_ACTIONS.flatMap((action) => taskEntries(action, target)) },
    platform: ALL,
  };
  return {
    profile: { layers: frozen(layers), invariantClass: CLASS_OF_KIND.get(authority.kind) ?? "ordinary", profileId: authority.profileId },
    scope: { task: taskId, project: target.projectId, campaign: target.campaignId },
    actions: authority.actions,
  };
}

function attemptLayers({ readAuthority }: ProfileLayersDeps, { facts, reader }: GuardRequest): ProfileLayers | undefined {
  const basis = facts?.basis;
  if (basis?.type !== "attempt" || readAuthority === undefined) return undefined;
  const attempt = reader.get<{ assignment_id: string }>("SELECT assignment_id FROM execution_attempt WHERE id = ? AND task_id = ?", [basis.id, basis.taskId]);
  if (attempt === undefined) return undefined;
  return executorLayers(reader, { taskId: basis.taskId, assignmentId: attempt.assignment_id, authority: readAuthority(reader, basis.profileRevisionId) })?.profile;
}

/** Шаг конвейера вправе не на всё из перечня: вне своих карточек и вне нужного состояния заявки слой пуст (К6, T1575). */
const pipelineLayer = ({ scope, reader, name }: GuardRequest) =>
  ({ allow: AUTOMATION_POLICIES.pipeline.actions.filter((action) => pipelineAllows(reader, scope, name, action)).map((action) => ({ action })) });

function automationLayers(request: GuardRequest): ProfileLayers | undefined {
  const name = request.actor.id;
  if (!isAutomationPolicy(name)) return undefined;
  const role = name === "pipeline" ? pipelineLayer(request) : policyLayer(name);
  return { layers: frozen({ ...OPEN, role }), invariantClass: AUTOMATION_POLICIES[name].invariantClass };
}

/**
 * Пользователя ограничивают словарь, уровень и разделение обязанностей, поэтому его слои открыты. Узлу слоёв не отдаёт
 * никто до P31-03: уровень A3 области не устанавливает. Основания иных видов добавляют P3B-07d и P3B-11.
 */
export function createProfileLayers(deps: ProfileLayersDeps): (request: GuardRequest) => ProfileLayers | undefined {
  return (request) => {
    switch (request.actor.kind) {
      case "user":
        return { layers: OPEN, invariantClass: "ordinary" };
      case "automation":
        return automationLayers(request);
      case "agent":
        return attemptLayers(deps, request);
      default:
        return undefined;
    }
  };
}
