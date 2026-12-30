// The search of the board (card P4-04): id, title and requirement codes. The string is not a view setting (D335).
import type { BoardTask } from "../ports.ts";

const normalize = (text: string): string => text.toLocaleLowerCase("ru").replaceAll("ё", "е");

/** A blank query restricts nothing. */
export function matchesSearch(task: Pick<BoardTask, "taskId" | "title" | "requirementCodes">, query: string): boolean {
  const wanted = normalize(query.trim());
  return [task.taskId, task.title, ...task.requirementCodes].some((field) => normalize(field).includes(wanted));
}
