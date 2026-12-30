// T1552: пункты меню ежедневных действий по состоянию задачи. Что сервер откажет заведомо, не предлагается.
import { TASK_TRANSITIONS } from "../../core/domain/task-machine.ts";
import type { BoardTask } from "../ports.ts";

export type ManageAction = "return" | "cancel" | "archive";

export function manageActions({ phase }: BoardTask, canCancel: boolean): readonly ManageAction[] {
  const next: readonly string[] = (TASK_TRANSITIONS as Partial<Record<string, readonly string[]>>)[phase] ?? [];
  if (phase === "accepted") return ["archive"];
  if (!next.includes("cancelled")) return [];
  return [
    ...(phase === "review" ? ["return" as const] : []),
    ...(canCancel ? ["cancel" as const] : []),
  ];
}
