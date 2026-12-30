// Поручение приёмщику (P6A-12; D384, D425 п. 6): форма тела, запись в `authority_json` и доказательство чтения. Запись в
// строке назначения сама ничего не доказывает — перечень признаётся, только если его выдала команда `task.assign`.
import { z } from "zod";
import type { SqlReader } from "../storage/sql-port.ts";

const taskIds = z.array(z.string().refine((value) => value !== "")).min(1).refine((ids) => new Set(ids).size === ids.length);

/** Полномочия в теле `task.assign`. */
export const AuthorityBody = z.strictObject({ review_tasks: taskIds.optional() });

const Stored = z.strictObject({ review_tasks: taskIds, granted_by_command: z.string() });

/** `granted_by_command` пишет только обработчик — из конверта команды. */
export const storedAuthority = (reviewTasks: readonly string[] | undefined, commandId: string): string =>
  JSON.stringify(reviewTasks === undefined ? {} : { review_tasks: reviewTasks, granted_by_command: commandId });

export interface GrantedAssignment {
  readonly id: string;
  readonly authorityJson: string;
  readonly projectId: string;
  readonly campaignId: string;
}

function parsed(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return undefined;
  }
}

/**
 * Данные события выдачи: назначение или явная замена модели с исходом `ok`; оба чтения по ключам. Строка команды
 * читается здесь, а не `findCommand`: повреждённый JSON — это «целей нет», а не исключение каждой команды приёмщика.
 */
function grantedPayload(reader: SqlReader, commandId: string): unknown {
  const command = reader.get<{ name: string; outcome_json: string | null }>("SELECT name, outcome_json FROM command_log WHERE command_id = ?", [commandId]);
  if (command?.name !== "task.assign" && command?.name !== "pipeline.run.repeat") return undefined;
  const result = (parsed(command.outcome_json) as { result?: { status?: unknown; event_id?: unknown } } | null | undefined)?.result;
  if (result?.status !== "ok" || typeof result.event_id !== "string") return undefined;
  const event = reader.get<{ action: string; payload_json: string }>("SELECT action, payload_json FROM event WHERE id = ?", [result.event_id]);
  return event?.action === command.name ? parsed(event.payload_json) : undefined;
}

function sameGrant(payload: unknown, assignmentId: string, list: readonly string[]): boolean {
  const event = payload as { assignment_id?: unknown; review_tasks?: unknown } | undefined;
  const named = event?.review_tasks;
  return event?.assignment_id === assignmentId && Array.isArray(named) && named.length === list.length && named.every((id, i) => id === list[i]);
}

const inScope = (reader: SqlReader, taskId: string, at: GrantedAssignment): boolean =>
  reader.get("SELECT 1 AS x FROM task WHERE id = ? AND project_id = ? AND campaign_id = ?", [taskId, at.projectId, at.campaignId]) !== undefined;

/** Доказанный перечень задач поручения; не выполнено хоть одно условие — ни одной задачи. */
export function provenReviewTasks(reader: SqlReader, assignment: GrantedAssignment): readonly string[] {
  const stored = Stored.safeParse(parsed(assignment.authorityJson));
  if (!stored.success) return [];
  const { review_tasks: list, granted_by_command: command } = stored.data;
  if (!sameGrant(grantedPayload(reader, command), assignment.id, list)) return [];
  return list.every((id) => inScope(reader, id, assignment)) ? list : [];
}
