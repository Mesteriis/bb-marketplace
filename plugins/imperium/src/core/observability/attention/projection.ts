// Очередь внимания «Требуют решения» (P6B-07, data-schema §7): проекция только из журнала, таблицу `question` не читает.
// Накопление не зависит от порядка и повторов поступления: по каждому ключу побеждает больший `event.seq`, решения
// копятся множеством. Повреждённое тело любого значимого события отклоняет очередь целиком.
// `snapshotQuestions` — догоняющий снимок для строк, записанных без события (сверка); его зовут перед пересборкой.
import { z } from "zod";
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { QUESTION_COLUMNS, recordQuestionChange, type QuestionContext, type QuestionRow } from "./questions.ts";

export interface AttentionEvent {
  readonly seq: number;
  readonly origin_node_id: string;
  readonly action: string;
  readonly payload_json: string | null;
  readonly created_at: number;
}

const int = z.number().int();

/** Наш снимок: ровно все колонки строки. */
const SnapshotSchema = z.strictObject({
  id: z.string(),
  campaign_id: z.string(),
  addressee: z.string(),
  text: z.string(),
  options_json: z.string().nullable(),
  recommendation: z.string().nullable(),
  blocks_json: z.string().nullable(),
  status: z.enum(["open", "answered", "expired", "superseded"]),
  expires_policy: z.string().nullable(),
  rev: int,
  created_at: int,
  updated_at: int,
  created_by: z.string(),
});

/** События сверки (P3D-03e, P3D-03b): перечисленные поля обязательны, добавленные позже не мешают. */
const OpenedSchema = z.object({
  intent_id: z.string().min(1),
  kind: z.enum(["spawn", "send"]),
  attempt_id: z.string().nullable(),
  dispatch_id: z.string().nullable(),
  dispatch_rev: int.nullable(),
  question_id: z.string().nullable(),
  scope: z.object({ project_id: z.string().optional() }),
  candidates: z.array(z.object({ node_id: z.string(), thread_id: z.string(), verdict: z.enum(["owned", "forged", "not_ours", "recorded"]), deleted: z.boolean() })),
});
const ResolvedSchema = z.object({ opened_seq: int });

type Opened = z.infer<typeof OpenedSchema>;

export type AttentionItem =
  | { readonly kind: "question"; readonly id: string; readonly created_at: number; readonly question: QuestionRow }
  | {
      readonly kind: "reconcile";
      readonly id: string;
      readonly created_at: number;
      /** `event.seq` открытия: с ним владелец отвечает (`expected_rev`). */
      readonly round: number;
      readonly intent_kind: Opened["kind"];
      readonly attempt_id: string | null;
      readonly dispatch_id: string | null;
      readonly project_id: string | null;
      readonly candidates: Opened["candidates"];
    };

export type AttentionResult = { readonly ok: true; readonly items: readonly AttentionItem[] } | { readonly ok: false; readonly code: "projection_invalid" };

export interface AttentionState {
  readonly questions: Map<string, { readonly seq: number; readonly row: QuestionRow }>;
  /** Последний раунд сверки по намерению на узле. */
  readonly rounds: Map<string, { readonly event: AttentionEvent; readonly body: Opened }>;
  /** Раунды с решением: узел и `seq` открытия. */
  readonly resolved: Set<string>;
  invalid: boolean;
}

export const emptyAttention = (): AttentionState => ({ questions: new Map(), rounds: new Map(), resolved: new Set(), invalid: false });

const bodyOf = (event: AttentionEvent): unknown => {
  try {
    return JSON.parse(event.payload_json ?? "") as unknown;
  } catch {
    return undefined;
  }
};

/** Обработчик возвращает `false`, если тело не по форме. */
const APPLY: Readonly<Record<string, (state: AttentionState, event: AttentionEvent, body: unknown) => boolean>> = {
  "question.changed": (state, event, body) => {
    const row = SnapshotSchema.safeParse(body);
    if (!row.success) return false;
    const known = state.questions.get(row.data.id);
    if (!known || known.seq < event.seq) state.questions.set(row.data.id, { seq: event.seq, row: row.data });
    return true;
  },
  "reconcile.opened": (state, event, body) => {
    const opened = OpenedSchema.safeParse(body);
    if (!opened.success) return false;
    const key = canonicalJson([event.origin_node_id, opened.data.intent_id]);
    const known = state.rounds.get(key);
    if (!known || known.event.seq < event.seq) state.rounds.set(key, { event, body: opened.data });
    return true;
  },
  "reconcile.resolve": (state, event, body) => {
    const resolved = ResolvedSchema.safeParse(body);
    if (resolved.success) state.resolved.add(canonicalJson([event.origin_node_id, resolved.data.opened_seq]));
    return resolved.success;
  },
};

export function applyAttentionEvent(state: AttentionState, event: AttentionEvent): void {
  const apply = Object.hasOwn(APPLY, event.action) ? APPLY[event.action] : undefined;
  if (apply && !apply(state, event, bodyOf(event))) state.invalid = true;
}

function questionItems(state: AttentionState): AttentionItem[] {
  const open = [...state.questions.values()].filter((q) => q.row.status === "open");
  return open.map(({ row }) => ({ kind: "question", id: row.id, created_at: row.created_at, question: row }));
}

/** Раунд без вопроса и без решения. */
function reconcileItems(state: AttentionState): AttentionItem[] {
  const waiting = [...state.rounds.values()].filter(
    ({ event, body }) => body.question_id === null && !state.resolved.has(canonicalJson([event.origin_node_id, event.seq])),
  );
  return waiting.map(({ event, body }) => ({
    kind: "reconcile",
    id: body.intent_id,
    created_at: event.created_at,
    round: event.seq,
    intent_kind: body.kind,
    attempt_id: body.attempt_id,
    dispatch_id: body.dispatch_id,
    project_id: body.scope.project_id ?? null,
    candidates: body.candidates,
  }));
}

const compare = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);
const roundOf = (item: AttentionItem): number => (item.kind === "reconcile" ? item.round : 0);

/** `created_at`, затем идентификатор; остальное только делает порядок полным. */
const byAge = (a: AttentionItem, b: AttentionItem): number =>
  compare(a.created_at, b.created_at) || compare(a.id, b.id) || compare(a.kind, b.kind) || compare(roundOf(a), roundOf(b));

export function attentionQueue(state: AttentionState): AttentionResult {
  if (state.invalid) return { ok: false, code: "projection_invalid" };
  return { ok: true, items: [...questionItems(state), ...reconcileItems(state)].sort(byAge) };
}

/** Значимые события журнала по возрастанию локального `seq`. */
export const attentionEvents = (reader: SqlReader): AttentionEvent[] =>
  reader.all<AttentionEvent>(
    "SELECT seq, origin_node_id, action, payload_json, created_at FROM event WHERE action IN ('question.changed', 'reconcile.opened', 'reconcile.resolve') ORDER BY seq",
  );

export function rebuildAttention(reader: SqlReader): AttentionResult {
  const state = emptyAttention();
  for (const event of attentionEvents(reader)) applyAttentionEvent(state, event);
  return attentionQueue(state);
}

/** Тело последнего снимка каждого вопроса в канонической записи. */
function lastSnapshots(reader: SqlReader): Map<string, string> {
  const last = new Map<string, string>();
  for (const event of attentionEvents(reader)) {
    if (event.action !== "question.changed") continue;
    const row = SnapshotSchema.safeParse(bodyOf(event));
    if (row.success) last.set(row.data.id, canonicalJson(row.data));
  }
  return last;
}

/** Пишет снимок каждой строке без события либо с отличием от последнего; возвращает число записанных. */
export function snapshotQuestions(tx: Tx, ctx: QuestionContext): number {
  const last = lastSnapshots(tx);
  const stale = tx
    .all<QuestionRow>(`SELECT ${QUESTION_COLUMNS} FROM question ORDER BY id`)
    .filter((row) => last.get(row.id) !== canonicalJson(row));
  for (const row of stale) recordQuestionChange(tx, ctx, row, { confidence: "reconciled" });
  return stale.length;
}
