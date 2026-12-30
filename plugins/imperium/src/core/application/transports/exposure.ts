// P3B-05: таблица «операция × транспорт» по каталогу ADR-0006 §3 (плюс `reconcile.resolve`, T380). Таблица — не право: право
// решает guard. Операция без строки или из списка ожидающих не доступна ни одному транспорту. CLI (всегда A0) — только
// действия набора A0 (N-07). Что из таблицы подключено, задаёт `connected.ts` (P3C-06).
import { OPERATION_ACTIONS } from "../ops/operation-actions.ts";
import { ACCEPTANCE_ACTIONS, actionClass, actionSubjects, type PermissionAction } from "../permissions/vocab.ts";
import type { Transport } from "./actor-resolution.ts";
import { CONNECTED } from "./connected.ts";

/** `internal` — вызов самой системой, вне транспортов. */
export type Channel = Transport | "internal";

const ALL: readonly Channel[] = ["rpc", "cli", "tool"];
const AGENT: readonly Channel[] = ["rpc", "tool"];
const PANEL: readonly Channel[] = ["rpc"];
const PANEL_CLI: readonly Channel[] = ["rpc", "cli"];
const INTERNAL: readonly Channel[] = ["internal"];

export const EXPOSURE = {
  "freeze_new": ALL, "launch.unfreeze": PANEL, "request_stop": ALL, "revoke_authority": PANEL,
  "task.create": AGENT, "task.update": AGENT, "task.transition": AGENT, "task.assign": AGENT, "task.handoff": AGENT,
  // P7-06b: приёмку в срезе делает только владелец из панели. Вердикт проверки вернулся инструменту (К5, T1575) —
  // исполнителю с поручением проверки. Возврат спрашивает то же право, что подтверждение: у инструмента его код отказа
  // раскрыл бы историю задачи (D985).
  "task.accept": PANEL,
  "task.pause": ALL, "task.resume": AGENT, "task.cancel": AGENT, "task.archive": AGENT, "task.dependency_replace": PANEL,
  // К6 (T1575): связь карточек заявки даёт только политика конвейера — ни одним транспортом.
  "task.dependency_add": INTERNAL,
  "task.estimate.set": AGENT, "task.estimate.get": ALL, "project.bind": PANEL, "project.unbind": PANEL, "project.introduce": PANEL, "project.scheme.compose": PANEL,
  "view.filter": ALL, "view.history": ALL, "view.search": ALL, "context.request": ALL,
  "change.create": PANEL, "change.analyze": PANEL, "change.decide": PANEL, "question.ask": AGENT, "question.answer": PANEL,
  "result.report": AGENT, "review.request": AGENT, "review.verify": AGENT, "review.reject": PANEL,
  "campaign.pause": ALL, "campaign.resume": AGENT, "campaign.finish": AGENT,
  "backup.run": AGENT, "backup.verify": AGENT, "export.run": AGENT,
  "profile.create": PANEL, "profile.clone": PANEL, "profile.edit": PANEL, "profile.validate": PANEL, "profile.publish": PANEL,
  "profile.archive": PANEL, "profile.export": PANEL, "profile.import": PANEL, "profile.trial": PANEL,
  "skill.bind": PANEL, "mcp.bind": PANEL, "mcp.grant": PANEL, "mcp.revoke": PANEL, "mcp.test": PANEL,
  "node.preflight": PANEL, "node.request_admission": PANEL, "node.admit": PANEL, "node.drain": PANEL, "node.revoke": PANEL,
  "node.quarantine_release": PANEL, "controller.transfer_plan": PANEL, "controller.transfer_commit": PANEL,
  "special.assassinorum.propose": PANEL, "special.assassinorum.authorize": PANEL, "special.assassinorum.create": PANEL,
  "upstream.check": PANEL, "upstream.decide": PANEL,
  "reconcile.resolve": PANEL,
  "campaign.create": PANEL, "attempt.start": PANEL, "effects.release": PANEL, "criteria.modify": PANEL, "check.run": PANEL,
  "node.admit_local": PANEL, "role.create": PANEL, "role.resources.set": PANEL, "role.save": PANEL, "role.copy": PANEL,
  "team.limits.set": PANEL, "launch.settings.set": PANEL,
  "pipeline.run.create": PANEL, "pipeline.run.start": PANEL, "pipeline.run.pause": PANEL_CLI, "pipeline.run.resume": PANEL, "pipeline.run.stop": PANEL, "pipeline.run.accept": PANEL, "pipeline.run.choose": PANEL,
  "pipeline.run.return": PANEL, "pipeline.run.repeat": PANEL,
  "pipeline.run.update": PANEL, "pipeline.run.delete": PANEL, "pipeline.run.delete.selected": PANEL,
  "pipeline.create": PANEL, "pipeline.save": PANEL, "pipeline.copy": PANEL, "pipeline.archive": PANEL,
} as const satisfies Readonly<Record<string, readonly Channel[]>>;

export type CatalogOperation = keyof typeof EXPOSURE;

/**
 * Операции без обработчика и карточка-владелец (T1252): вместо схемы тела — заглушка, ни один транспорт их не выставляет.
 * Список только сокращается: владелец заменяет заглушку схемой и убирает строку, после чего действуют каналы таблицы.
 */
export const PENDING_OPERATIONS = {
  "revoke_authority": "P3D-05d",
  "task.handoff": "P6B-03",
  "question.ask": "P6B-07",
  "backup.run": "P8-02b", "backup.verify": "P8-02b", "export.run": "P8-03",
  "profile.clone": "P6A-10",
  "profile.export": "P6A-11", "profile.import": "P6A-11",
  "skill.bind": "P6A-10", "mcp.bind": "P6A-10", "mcp.grant": "P6A-10", "mcp.revoke": "P6A-10", "mcp.test": "P6A-10",
  "node.preflight": "P31-04", "node.request_admission": "P31-04", "node.admit": "P31-04", "node.drain": "P31-04",
  "node.revoke": "P31-04", "node.quarantine_release": "P31-04",
  "controller.transfer_plan": "P31-11", "controller.transfer_commit": "P31-11",
  "special.assassinorum.propose": "P6B-08", "special.assassinorum.authorize": "P6B-08", "special.assassinorum.create": "P6B-08",
  "upstream.check": "P8-05", "upstream.decide": "P8-05",
  "reconcile.resolve": "P3D-03b",
} as const satisfies Readonly<Partial<Record<CatalogOperation, string>>>;

export type PendingOperation = keyof typeof PENDING_OPERATIONS;

/** Пара подключена: названа литералом канала и таблицей, у операции есть обработчик. Одна для вызова, выдачи и схем. */
export function isExposed(name: string, transport: Transport): boolean {
  return (CONNECTED[transport] as readonly string[]).includes(name) && !Object.hasOwn(PENDING_OPERATIONS, name)
    && EXPOSURE[name as CatalogOperation].includes(transport);
}

/** Действие может попасть в инструменты агента: выдаётся агенту, не admin и не recovery, govern — только приёмка (§5). */
function offeredToAgent(action: PermissionAction): boolean {
  const cls = actionClass(action);
  if (!actionSubjects(action).includes("agent") || cls === "admin" || cls === "recovery") return false;
  return cls !== "govern" || ACCEPTANCE_ACTIONS.has(action);
}

/** Действия каталога инструментов по правам ревизии профиля; название ведомства здесь не участвует (R20). */
export const toolActions = (allowed: readonly PermissionAction[]): PermissionAction[] => allowed.filter(offeredToAgent);

/** Операции-инструменты для этих прав. У `freeze_new` и `request_stop` действие одноимённое. */
export function toolOperations(allowed: readonly PermissionAction[]): CatalogOperation[] {
  const offered: ReadonlySet<string> = new Set(toolActions(allowed));
  return (Object.keys(EXPOSURE) as CatalogOperation[])
    .filter((name) => isExposed(name, "tool") && offered.has(OPERATION_ACTIONS[name] ?? name));
}
