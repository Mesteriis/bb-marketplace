// Columns of the board and the stage of a card (card P4-04). A project's own stage name is kept as a second label.
import type { BoardKey } from "../../core/i18n/keys/board.ts";
import { PHASES, type Phase } from "../../core/i18n/index.ts";
import type { StatusKey } from "../../core/i18n/keys/status.ts";
import type { BoardTask } from "../ports.ts";

const OPEN: readonly Phase[] = ["inbox", "analysis", "ready", "work", "review", "accepted"];
/** Hidden until the phase filter names them. */
const CLOSED: readonly Phase[] = ["archived", "cancelled"];

export const isClosed = (phase: Phase): boolean => CLOSED.includes(phase);

/** A phase outside the dictionary has a column of its own: the card must not disappear. */
export type ColumnId = Phase | "unknown";

export const columnOf = (phase: Phase): ColumnId => (PHASES.includes(phase) ? phase : "unknown");

export function columnsFor(filters: Readonly<Record<string, readonly string[]>>, tasks: readonly Pick<BoardTask, "phase">[] = []): ColumnId[] {
  const named = Object.hasOwn(filters, "phase") ? filters["phase"]! : [];
  const extra: ColumnId[] = tasks.some((task) => columnOf(task.phase) === "unknown") ? ["unknown"] : [];
  return [...OPEN, ...CLOSED.filter((phase) => named.includes(phase)), ...extra];
}

/** The column of cancelled tasks is named in the plural, unlike the phase itself. */
export function columnTitleKey(column: ColumnId): StatusKey | BoardKey {
  if (column === "unknown") return "board.column.unknown";
  return column === "cancelled" ? "board.column.cancelled" : `status.phase.${column}`;
}

export type Stage = { readonly name: string } | { readonly key: StatusKey | BoardKey; readonly hint?: string };

/** On a project board the own name is the stage; on the common one it is the hint over the group. */
export function stageOf({ phase, stageName }: Pick<BoardTask, "phase" | "stageName">, projectBoard: boolean): Stage {
  const key: StatusKey | BoardKey = columnOf(phase) === "unknown" ? "board.column.unknown" : `status.phase.${phase}`;
  if (stageName === null) return { key };
  return projectBoard ? { name: stageName } : { key, hint: stageName };
}
