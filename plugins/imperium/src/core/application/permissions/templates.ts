// Шаблоны прав по ведомствам (`permissions.md` §3) и правило роста прав ревизии профиля (§5, ADR-0006 §5).
// Шаблон — данные для слоя «роль»: права живут в ревизии профиля, название ведомства прав не даёт (код не сравнивает названия ролей).
import type { InvariantClass, PermissionLayer, RightEntry } from "./effective.ts";
import { isPermissionAction, type PermissionAction } from "./vocab.ts";

export const DEPARTMENTS = ["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum"] as const;
export type Department = (typeof DEPARTMENTS)[number];

export interface DepartmentTemplate {
  readonly base: readonly PermissionAction[];
  readonly denied: readonly PermissionAction[];
  readonly invariantClass: InvariantClass;
}

export const DEPARTMENT_TEMPLATES: Readonly<Record<Department, DepartmentTemplate>> = {
  hq: {
    base: [
      "task.view", "task.create", "task.update", "task.assign", "task.handoff", "task.pause", "task.resume",
      "change.create", "change.decide", "question.ask", "question.answer",
      "campaign.view", "campaign.pause", "campaign.finish", "special.assassinorum.authorize",
    ],
    denied: ["release.publish", "credential.connect", "grant.expand"],
    invariantClass: "ordinary",
  },
  administratum: {
    base: ["task.view", "task.create", "change.create", "context.request", "campaign.view", "history.view"],
    denied: ["workspace.write", "criteria.modify", "command.run"],
    invariantClass: "ordinary",
  },
  free_traders: {
    base: ["task.view", "context.request", "comment.add", "history.view", "journal.view"],
    denied: ["workspace.write", "task.assign"],
    invariantClass: "ordinary",
  },
  mechanicus: {
    base: ["task.view", "workspace.write", "command.run", "thread.send"],
    denied: ["acceptance.record", "criteria.modify"],
    invariantClass: "ordinary",
  },
  inquisition: {
    base: ["task.view", "history.view", "journal.view", "review.verify", "acceptance.record"],
    denied: ["workspace.write", "change.decide"],
    invariantClass: "ordinary",
  },
  commissariat: {
    base: ["task.view", "question.ask", "context.request", "comment.add", "change.create"],
    denied: ["criteria.modify", "criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"],
    invariantClass: "supervision",
  },
  munitorum: {
    base: ["node.view", "campaign.view", "export.run", "backup.run"],
    denied: ["budget.raise", "release.publish"],
    invariantClass: "ordinary",
  },
  assassinorum: {
    base: [
      "task.view", "campaign.view", "history.view", "comment.add", "context.request", "change.create", "question.ask", "result.report",
      "workspace.write", "command.run",
    ],
    denied: ["secret.read", "criteria.modify", "criteria.weaken", "task.assign", "budget.raise", "pause.override", "retry.unbounded"],
    invariantClass: "assassinorum",
  },
};

/**
 * Начальное наполнение ревизии профиля (слоя «роль») из шаблона: `base` разрешено, `denied` запрещено явно. Шаблон — только начальное
 * наполнение ревизии, не источник прав при исполнении. Только для создания
 * ревизии: во время исполнения права берутся из опубликованной ревизии, а не из названия ведомства (R20).
 */
export function seedRevisionFromTemplate(department: Department): PermissionLayer {
  const t = DEPARTMENT_TEMPLATES[department];
  const entry = (action: PermissionAction): RightEntry => ({ action });
  return { allow: t.base.map(entry), deny: t.denied.map(entry) };
}

export type RevisionCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "unknown_action" | "grant_expand_required"; readonly actions: readonly string[] };

/** Решение владельца `grant.expand`: идентификатор принимается, только если решение подтверждено (проверку даёт P3B-03). */
export interface GrantExpandDecision {
  readonly id?: string;
  readonly isApproved: (id: string) => boolean;
}

type Scope = NonNullable<RightEntry["scope"]>;
const scopeKeys = (s: Scope | undefined): [string, string][] => Object.entries(s ?? {}).filter((e): e is [string, string] => typeof e[1] === "string");
/** Запись `wide` не уже записи `narrow` по области: каждое ограничение `wide` есть и у `narrow`. */
const scopeNotNarrower = (wide: Scope | undefined, narrow: Scope | undefined): boolean =>
  scopeKeys(wide).every(([k, v]) => (narrow as Record<string, string> | undefined)?.[k] === v);
const untilAtLeast = (a: number | undefined, b: number | undefined): boolean => a === undefined || (b !== undefined && a >= b);

/** Разрешение `next` покрыто разрешением `prev` (не шире него по области и сроку). */
const allowCovered = (prev: RightEntry, next: RightEntry): boolean =>
  prev.action === next.action && scopeNotNarrower(prev.scope, next.scope) && untilAtLeast(prev.not_after, next.not_after);
/** Запрет `prev` сохранён запретом `next` (не уже него по области и сроку). */
const denyKept = (prev: RightEntry, next: RightEntry): boolean =>
  prev.action === next.action && scopeNotNarrower(next.scope, prev.scope) && untilAtLeast(next.not_after, prev.not_after);

/**
 * Права новой ревизии против предыдущей: любое расширение — новое разрешение, более широкая область или срок, снятый или
 * суженный запрет, слой «all» вместо списка — требует подтверждённого решения `grant.expand`. Записи сравниваются целиком.
 * Неизвестное действие отклоняется всегда.
 */
export function checkRevisionRights(previous: PermissionLayer, next: PermissionLayer, decision: GrantExpandDecision): RevisionCheck {
  const nextAllow = next.allow === "all" ? "all" : next.allow;
  const entries = [...(nextAllow === "all" ? [] : nextAllow), ...(next.deny ?? [])];
  const unknown = entries.filter((e) => !isPermissionAction(e.action)).map((e) => String(e.action));
  if (unknown.length > 0) return { ok: false, code: "unknown_action", actions: unknown };

  const widened: string[] = [];
  if (nextAllow === "all") {
    if (previous.allow !== "all") widened.push("*");
  } else if (previous.allow !== "all") {
    for (const e of nextAllow) if (!previous.allow.some((p) => allowCovered(p, e))) widened.push(e.action);
  }
  for (const p of previous.deny ?? []) if (!(next.deny ?? []).some((n) => denyKept(p, n))) widened.push(p.action);
  const actions = [...new Set(widened)];
  if (actions.length === 0) return { ok: true };
  const approved = decision.id !== undefined && decision.id.trim() !== "" && decision.isApproved(decision.id);
  return approved ? { ok: true } : { ok: false, code: "grant_expand_required", actions };
}
