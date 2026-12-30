// P4-15, выход (4): права формы роли. Сверх шаблона ведомства экран не предлагает; решает всё равно сервер.
import { readRosterOptions, type RosterOptions } from "../../core/application/view/roster-read.ts";

export interface RightRow {
  readonly action: string;
  readonly state: "on" | "off" | "denied";
}

/**
 * Что показать по ведомству: права `base`, которые выдаются агенту (отмечены, пока не сняты), и запрещённые шаблоном.
 * `cleared` — снятые владельцем; порядок доступных — порядок `base`, запрещённые идут после.
 */
export function rightsFor(department: string, cleared: readonly string[], options: RosterOptions = readRosterOptions()): RightRow[] {
  const template = options.departments.find((one) => one.department === department);
  if (template === undefined) return [];
  const denied = new Set<string>(template.denied);
  const forAgent = new Set<string>(options.actions.filter((one) => one.forAgent).map((one) => one.action));
  const offered = template.base.filter((action) => !denied.has(action) && forAgent.has(action));
  return [
    ...offered.map((action): RightRow => ({ action, state: cleared.includes(action) ? "off" : "on" })),
    ...template.denied.map((action): RightRow => ({ action, state: "denied" })),
  ];
}

/** Права будущей роли. Пусто — сохранять нечего. */
export const chosenRights = (rows: readonly RightRow[]): string[] => rows.filter((row) => row.state === "on").map((row) => row.action);
