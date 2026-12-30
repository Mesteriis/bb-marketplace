// Общие помощники операций задач и кампаний: разбор тела, загрузка сущности области команды, чтение журнала.
import { z } from "zod";
import type { TaskAvailability, TaskPhase } from "../../domain/index.ts";
import { proveScope, type ParentLink, type TargetContext } from "./scope.ts";
import { readExecutionLinks } from "./execution-links.ts";
import type { OperationContext } from "../registry.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { reject } from "./codes.ts";

export const nonEmpty = z.string().refine((s) => s.trim().length > 0, { message: "Пустая строка недопустима." });

/** Тело команды по схеме; нарушение — `invalid_payload` с именем первого поля. */
export function parsePayload<S extends z.ZodType>(schema: S, ctx: OperationContext): z.output<S> {
  const parsed = schema.safeParse(ctx.envelope.payload);
  if (!parsed.success) return reject("invalid_payload", { field: parsed.error.issues[0]?.path.join(".") || "payload" });
  return parsed.data;
}

export interface TaskRow extends ParentLink {
  readonly id: string;
  readonly title: string;
  readonly phase: TaskPhase;
  readonly availability: TaskAvailability;
  readonly block_reason: string | null;
  readonly current_assignment_id: string | null;
  readonly current_attempt_id: string | null;
  readonly priority: number;
  readonly rev: number;
  readonly created_by: string;
}
const TASK_COLUMNS = "id, campaign_id, project_id, parent_id, title, phase, availability, block_reason, current_assignment_id, current_attempt_id, priority, rev, created_by";

export const readTask = (reader: SqlReader, id: string): TaskRow | undefined => reader.get<TaskRow>(`SELECT ${TASK_COLUMNS} FROM task WHERE id = ?`, [id]);

export function loadTask(ctx: TargetContext, node?: string): TaskRow {
  const id = proveScope(ctx, { kind: "task", node });
  return readTask(ctx.tx, id) ?? reject("scope_mismatch");
}

export interface CampaignRow {
  readonly id: string;
  readonly project_id: string | null;
  readonly state: string;
  readonly rev: number;
}
export const readCampaign = (reader: SqlReader, id: string): CampaignRow | undefined =>
  reader.get<CampaignRow>("SELECT id, project_id, state, rev FROM campaign WHERE id = ?", [id]);

export function loadCampaign(ctx: TargetContext): CampaignRow {
  const { campaign } = proveScope(ctx, { kind: "campaign" });
  return readCampaign(ctx.tx, campaign) ?? reject("scope_mismatch");
}

/** Закрытая задача: запускать нечего, пересчёт доступности её не пишет (T1176, D322). */
export const isClosed = (phase: TaskPhase): boolean => phase === "accepted" || phase === "archived" || phase === "cancelled";

/**
 * Свой узел в SQL (D322 а): свидетельство из журнала принимается только от него. Нет строки `meta.node_id` — сравнение с NULL
 * не выбирает ничего, и свидетельство остаётся недоказанным. Импорта событий других узлов пока нет; правило источника после
 * переноса controller решается до P31-11.
 */
export const OWN_NODE = "(SELECT value FROM meta WHERE key = 'node_id')";

export interface StoredEvent {
  readonly seq: number;
  readonly id: string;
  readonly action: string;
  readonly actor: Readonly<Record<string, unknown>>;
  readonly payload: Readonly<Record<string, unknown>>;
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const record = (json: string | null): Record<string, unknown> => {
  if (json === null) return {};
  const value: unknown = JSON.parse(json);
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
};

/** События журнала по сущности, новые первыми. Отбор по тексту ссылок грубый, точное совпадение типа и идентификатора проверяется разбором. */
export interface EventFilter {
  /** Подстрока `payload_json`, которая должна быть. */
  readonly payloadHas?: string;
  /** Подстрока `payload_json`, которой быть не должно: отсев до предела выборки, чтобы повторы не вытесняли нужное событие. */
  readonly payloadLacks?: string;
  readonly limit?: number;
}

export function eventsFor(reader: SqlReader, type: string, id: string, actions: readonly string[] = [], opts: EventFilter = {}): StoredEvent[] {
  const filter = (actions.length === 0 ? "" : `action IN (${actions.map(() => "?").join(", ")}) AND `)
    + (opts.payloadHas === undefined ? "" : "payload_json LIKE ? ESCAPE '\\' AND ")
    + (opts.payloadLacks === undefined ? "" : "(payload_json IS NULL OR payload_json NOT LIKE ? ESCAPE '\\') AND ");
  const rows = reader.all<{ seq: number; id: string; action: string; actor_json: string | null; payload_json: string | null; entity_refs_json: string | null }>(
    `SELECT seq, id, action, actor_json, payload_json, entity_refs_json FROM event WHERE ${filter}entity_refs_json LIKE ? ESCAPE '\\' ORDER BY seq DESC LIMIT ?`,
    [
      ...actions, ...(opts.payloadHas === undefined ? [] : [`%${likeEscape(opts.payloadHas)}%`]),
      ...(opts.payloadLacks === undefined ? [] : [`%${likeEscape(opts.payloadLacks)}%`]), `%${likeEscape(`"id":${JSON.stringify(id)}`)}%`, opts.limit ?? 500,
    ],
  );
  return rows
    .filter((r) => (JSON.parse(r.entity_refs_json ?? "[]") as { type: string; id: string }[]).some((e) => e.type === type && e.id === id))
    .map((r) => ({ seq: r.seq, id: r.id, action: r.action, actor: record(r.actor_json), payload: record(r.payload_json) }));
}

/** Идентичность для сверки независимости (`permissions.md` §5): субъект, профиль и попытка; заданные поля — непустые строки. */
export interface AuthorIdentity {
  readonly actor_id?: string;
  readonly profile_id?: string;
  readonly attempt_id?: string;
}

/** Попытка автора может быть исторической. Проверяем её собственное назначение. */
/**
 * Попытка, чью работу доказывает принятая команда (D1047): только своя и только засвидетельствованная. У `claimed` привязка
 * к треду не проверена, и его команда состояния попытки не меняет (`permissions.md` §5а).
 */
export function witnessedAttempt(ctx: OperationContext): string | undefined {
  return ctx.actor.assurance === "A1attested" ? ctx.actor.attempt_id : undefined;
}

export function authorOf(ctx: OperationContext, task: TaskRow, profileId: string | undefined): AuthorIdentity {
  const attempt = ctx.attemptId;
  // P3B-13: агент сдаёт только задачу своей попытки; автор-агент без попытки обрушил бы сбор истории авторов.
  if (attempt === undefined && ctx.actor.kind === "agent") return reject("attempt_mismatch", { task: task.id });
  if (attempt !== undefined && !readExecutionLinks(ctx.tx, {
    id: task.id, current_assignment_id: null, current_attempt_id: attempt,
  })) return reject("attempt_mismatch", { task: task.id });
  return {
    actor_id: ctx.actor.id,
    ...(profileId === undefined ? {} : { profile_id: profileId }),
    ...(attempt === undefined ? {} : { attempt_id: attempt }),
  };
}

/** Действующая постановка паузы: последнее событие, которое пауза изменила; повторы без изменений («unchanged») отсеяны до предела выборки. */
export function pauseOrigin(reader: SqlReader, type: "task" | "campaign", id: string): StoredEvent | undefined {
  const action = `${type}.pause`;
  // Точное совпадение до LIMIT, включая регистр. Повреждённое свидетельство
  // для этого ID не должно открывать доступ к более старой постановке.
  const row = reader.get<{ seq: number; id: string; action: string; actor_json: string | null; payload_json: string | null; entity_refs_json: string }>(
    `SELECT seq, id, action, actor_json, payload_json, entity_refs_json FROM event
     WHERE action IN (?, ?) AND origin_node_id = ${OWN_NODE} AND CASE WHEN json_valid(entity_refs_json)
         THEN EXISTS (SELECT 1 FROM json_tree(entity_refs_json) WHERE key = 'id' AND atom = ?)
         ELSE instr(entity_refs_json, ?) > 0 END
       AND CASE WHEN json_valid(payload_json)
         THEN json_type(payload_json, '$.unchanged') IS NOT 'true' ELSE 1 END
     ORDER BY seq DESC LIMIT 1`, [action, `${type}.resume`, id, JSON.stringify(id)]);
  if (!row || row.action !== action) return undefined;
  const refs: unknown = JSON.parse(row.entity_refs_json);
  if (!Array.isArray(refs) || refs.length !== 1) return undefined;
  // Неполная ссылка — повреждённое свидетельство. Ревизия не сверяется с текущей: после постановки сущность меняется.
  const ref = refs[0];
  if (ref?.type !== type || ref.id !== id || !Number.isSafeInteger(ref.rev) || ref.rev < 1) return undefined;
  return { seq: row.seq, id: row.id, action, actor: record(row.actor_json), payload: record(row.payload_json) };
}
