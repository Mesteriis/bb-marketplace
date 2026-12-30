// The filter table of the board (card P4-04): keys are «and», values of one key are «or». A key without values or
// outside the table restricts nothing. The project is not a filter: it is `view.projectId`.
import type { BoardTask } from "../ports.ts";
import { isClosed } from "./stage-config.ts";

export type Filters = Readonly<Record<string, readonly string[]>>;

const yesNo = (yes: boolean): string => (yes ? "yes" : "no");

/** What a task offers under each key; null: nothing, so a restricting key does not match. */
const VALUE_OF = {
  campaign: (task: BoardTask) => task.campaign.id,
  agent: (task: BoardTask) => task.assignee?.profileId ?? null,
  phase: (task: BoardTask) => task.phase,
  server: (task: BoardTask) => task.attempt?.nodeId ?? null,
  host: (task: BoardTask) => task.attempt?.hostId ?? null,
  blocked: (task: BoardTask) => yesNo(task.availability === "blocked"),
  decision: (task: BoardTask) => yesNo(task.availability === "waiting_decision"),
} as const;

export type FilterKey = keyof typeof VALUE_OF;

export const FILTER_KEYS = Object.keys(VALUE_OF) as FilterKey[];

export const valueOf = (task: BoardTask, key: FilterKey): string | null => VALUE_OF[key](task);

export const valuesOf = (filters: Filters, key: FilterKey): readonly string[] => (Object.hasOwn(filters, key) ? filters[key]! : []);

/** The keys of the table that restrict now, in the table's order. */
export function activeFilters(filters: Filters): [FilterKey, readonly string[]][] {
  return FILTER_KEYS.map((key): [FilterKey, readonly string[]] => [key, valuesOf(filters, key)]).filter(([, values]) => values.length > 0);
}

export function matchesFilters(task: BoardTask, filters: Filters): boolean {
  // Closed tasks are shown only when the phase key names them.
  if (isClosed(task.phase) && !valuesOf(filters, "phase").includes(task.phase)) return false;
  return activeFilters(filters).every(([key, values]) => {
    const value = valueOf(task, key);
    return value !== null && values.includes(value);
  });
}
