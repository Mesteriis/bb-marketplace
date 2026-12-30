// Вопросы владельцу (P6B-07, R17): открытие, ответ, истечение срока. Каждое изменение строки `question` пишет в той же
// транзакции одно событие `question.changed` с полной строкой — из этих событий строится очередь внимания.
// Истечение срока согласия не даёт никогда. Права, область и пересчёт задач — не здесь (P6B-07b).
import { z } from "zod";
import { canonicalJson } from "./hash-chain.ts";
import { appendEvent, type EventActor } from "./journal.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";
import { questionIdOf, sameQuestion } from "./question-dedupe.ts";
import { cleanerOf } from "./sanitizer.ts";
import { isClosedId } from "./closed-id.ts";
import { noteProductWait } from "./pipeline-wait-clock.ts";
import { productQuestionKind } from "./product-question-read.ts";

/** Время, автора и поля события подаёт вызывающий. */
export interface QuestionContext {
  readonly now: number;
  readonly actor: EventActor;
  readonly originNodeId: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly commandId?: string;
  readonly newId: () => string;
}

export interface QuestionRow {
  readonly id: string;
  readonly campaign_id: string;
  readonly addressee: string;
  readonly text: string;
  readonly options_json: string | null;
  readonly recommendation: string | null;
  readonly blocks_json: string | null;
  readonly status: string;
  readonly expires_policy: string | null;
  readonly rev: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly created_by: string;
}

export const QUESTION_COLUMNS =
  "id, campaign_id, addressee, text, options_json, recommendation, blocks_json, status, expires_policy, rev, created_at, updated_at, created_by";

export type OpenResult =
  | { readonly ok: true; readonly created: boolean; readonly question: QuestionRow }
  | { readonly ok: false; readonly code: "invalid_payload" | "question_conflict" };

export type AnswerResult =
  | { readonly ok: true; readonly outcome: "answered"; readonly question: QuestionRow; readonly decision_id: string }
  /** Срок вышел: вопрос переведён в `expired`, это не согласие и решения нет. */
  | { readonly ok: true; readonly outcome: "expired_rejected"; readonly question: QuestionRow }
  | { readonly ok: false; readonly code: "scope_mismatch" | "invalid_payload" | "question_closed" };

/** Одинокий суррогат SQLite сохранил бы как U+FFFD, и повтор того же входа не совпал бы со строкой. */
const nonBlank = z.string().refine((s) => s.trim() !== "" && !/\p{Cs}/u.test(s));
/** `dedupe_key` и `blocks` входят в идентификатор и связи вопроса буквально (P7-08b). */
const closedId = z.string().refine(isClosedId);
/** Дробное время попало бы в строку и снимок, которые проекция отклоняет вместе со всей очередью. */
const badClock = (ctx: QuestionContext): boolean => !Number.isSafeInteger(ctx.now);
const OptionSchema = z.strictObject({ id: nonBlank, label: nonBlank, consequence: nonBlank });

const OpenSchema = z
  .strictObject({
    campaign_id: nonBlank,
    dedupe_key: closedId,
    text: nonBlank,
    options: z.array(OptionSchema).min(1).refine((options) => new Set(options.map((o) => o.id)).size === options.length),
    recommendation: nonBlank.optional(),
    blocks: z.array(closedId),
    expires_at: z.number().int().nonnegative().optional(),
    kind: z.enum(["routine", "dangerous"]),
    productChoice: z.enum(["requirements", "change"]).optional(),
  })
  .refine((q) => q.recommendation === undefined || q.options.some((o) => o.id === q.recommendation));

/** Вопрос сверки пишет и закрывает оркестрация (`reconcile.resolve`), не эти функции. */
const isSystem = (id: string): boolean => id.startsWith("question:");

export const readQuestion = (reader: SqlReader, id: string): QuestionRow | undefined =>
  reader.get<QuestionRow>(`SELECT ${QUESTION_COLUMNS} FROM question WHERE id = ?`, [id]);

/** Одно событие-снимок на изменение строки; решение входит в него ссылкой. */
export function recordQuestionChange(
  tx: Tx,
  ctx: QuestionContext,
  row: QuestionRow,
  extra: { readonly reason?: string; readonly decisionId?: string; readonly confidence?: "observed" | "reconciled" } = {},
): void {
  appendEvent(tx, {
    id: ctx.newId(),
    originNodeId: ctx.originNodeId,
    sourceTs: ctx.now,
    receivedTs: ctx.now,
    confidence: extra.confidence ?? "observed",
    actor: ctx.actor,
    action: "question.changed",
    reason: extra.reason,
    commandId: ctx.commandId,
    correlationId: ctx.correlationId,
    causationId: ctx.causationId,
    entityRefs: [{ type: "question", id: row.id, rev: row.rev }, ...(extra.decisionId ? [{ type: "decision", id: extra.decisionId, rev: 1 }] : [])],
    result: row.status,
    payload: row,
  });
  if (productQuestionKind(row)) noteProductWait(tx, row.campaign_id, row.status === "open", ctx.now);
}

function rowOf(input: z.infer<typeof OpenSchema>, ctx: QuestionContext): QuestionRow {
  return {
    id: questionIdOf(input.campaign_id, input.dedupe_key),
    campaign_id: input.campaign_id,
    addressee: "owner",
    text: input.text,
    options_json: canonicalJson({ v: 1, kind: input.kind, options: input.options,
      ...(input.productChoice === undefined ? {} : { productChoice: input.productChoice }) }),
    recommendation: input.recommendation ?? null,
    blocks_json: JSON.stringify([...new Set(input.blocks)].sort()),
    status: "open",
    expires_policy: input.expires_at === undefined ? null : canonicalJson({ at: input.expires_at }),
    rev: 1,
    created_at: ctx.now,
    updated_at: ctx.now,
    created_by: ctx.actor.id,
  };
}

/** Тексты открытия перед записью (P7-08b): класс «текст». */
function cleanedOpening(tx: Tx, data: z.infer<typeof OpenSchema>): z.infer<typeof OpenSchema> {
  const clean = cleanerOf(tx);
  if (clean === undefined) return data;
  for (const literal of [data.dedupe_key, ...data.blocks]) clean.literal(literal);
  return { ...data, text: clean.text(data.text), options: clean.text(data.options), recommendation: clean.text(data.recommendation) };
}

function insertQuestion(tx: Tx, row: QuestionRow): void {
  tx.run(`INSERT INTO question (${QUESTION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    row.id, row.campaign_id, row.addressee, row.text, row.options_json, row.recommendation, row.blocks_json, row.status,
    row.expires_policy, row.rev, row.created_at, row.updated_at, row.created_by,
  ]);
}

/** Повтор того же ключа с тем же входом и автором возвращает прежний вопрос и ничего не пишет. */
export function openQuestion(tx: Tx, ctx: QuestionContext, input: unknown): OpenResult {
  const parsed = OpenSchema.safeParse(input);
  if (!parsed.success || badClock(ctx)) return { ok: false, code: "invalid_payload" };
  const row = rowOf(cleanedOpening(tx, parsed.data), ctx);
  const existing = readQuestion(tx, row.id);
  // Прежняя строка могла лечь до того, как значение стало известным: сравнивается её нынешняя очистка.
  if (existing) return sameOpening(cleanerOf(tx)?.text(existing) ?? existing, row, parsed.data.productChoice)
    ? { ok: true, created: false, question: existing } : { ok: false, code: "question_conflict" };
  insertQuestion(tx, row);
  recordQuestionChange(tx, ctx, row);
  return { ok: true, created: true, question: row };
}

function sameOpening(existing: QuestionRow, row: QuestionRow, kind: "requirements" | "change" | undefined): boolean {
  if (sameQuestion(existing, row)) return true;
  if (!kind || productQuestionKind(existing) !== kind) return false;
  const options = parsedJson(existing.options_json);
  if (!options || typeof options !== "object" || Object.hasOwn(options, "productChoice")) return false;
  return sameQuestion({ ...existing, options_json: canonicalJson({ ...options, productChoice: kind }) }, row);
}

const parsedJson = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "") as unknown;
  } catch {
    return undefined;
  }
};

/** Срок вопроса; `null` — срока нет; `unreadable` — сохранённое значение не разобрать (ответ по нему не принимается). */
function deadlineOf(row: QuestionRow): number | null | "unreadable" {
  if (row.expires_policy === null) return null;
  const policy = z.strictObject({ at: z.number().int() }).safeParse(parsedJson(row.expires_policy));
  return policy.success ? policy.data.at : "unreadable";
}

const isPast = (deadline: ReturnType<typeof deadlineOf>, now: number): boolean => typeof deadline === "number" && now >= deadline;

function optionIds(row: QuestionRow): string[] {
  const options = z.object({ options: z.array(z.object({ id: z.string() })) }).safeParse(parsedJson(row.options_json));
  return options.success ? options.data.options.map((o) => o.id) : [];
}

/** Условное изменение статуса по ревизии: при чужой ревизии единица работы откатывается конфликтом. */
function moveTo(tx: Tx, ctx: QuestionContext, id: string, status: "answered" | "expired" | "superseded", rev: number): QuestionRow {
  tx.updateByRev({ table: "question", key: { column: "id", value: id }, rev, set: { status, updated_at: ctx.now } });
  return readQuestion(tx, id) as QuestionRow;
}

export function supersedeOpenQuestion(tx: Tx, ctx: QuestionContext, campaignId: string, id: string, reason: string): void {
  const prior = readQuestion(tx, id);
  if (prior?.campaign_id !== campaignId || prior.status !== "open") return;
  recordQuestionChange(tx, ctx, moveTo(tx, ctx, id, "superseded", prior.rev), { reason });
}

function expire(tx: Tx, ctx: QuestionContext, id: string, rev: number): QuestionRow {
  const question = moveTo(tx, ctx, id, "expired", rev);
  recordQuestionChange(tx, ctx, question, { reason: "expired_rejected" });
  return question;
}

function accept(tx: Tx, ctx: QuestionContext, id: string, optionId: string, rev: number, selections?: readonly string[]): AnswerResult {
  const question = moveTo(tx, ctx, id, "answered", rev);
  const decisionId = ctx.newId();
  const subject = { question_id: id, option_id: optionId, ...(selections === undefined ? {} : { selections }) };
  tx.run(
    "INSERT INTO decision (id, campaign_id, kind, subject_json, authorized_by, affected_json, decided_at, created_at, updated_at, created_by) VALUES (?, ?, 'question.answer', ?, 'user', ?, ?, ?, ?, ?)",
    [decisionId, question.campaign_id, canonicalJson(cleanerOf(tx)?.text(subject) ?? subject), question.blocks_json, ctx.now, ctx.now, ctx.now, ctx.actor.id],
  );
  recordQuestionChange(tx, ctx, question, { decisionId });
  return { ok: true, outcome: "answered", question, decision_id: decisionId };
}

const TargetSchema = z.object({ campaign_id: nonBlank, question_id: nonBlank });
const AnswerSchema = z.strictObject({ campaign_id: nonBlank, question_id: nonBlank, option_id: nonBlank, expected_rev: z.number().int() });

type Answerable = { readonly question: QuestionRow; readonly optionId: string; readonly rev: number } | { readonly code: "scope_mismatch" | "invalid_payload" | "question_closed" };

/** Строки 1–3 таблицы исходов по порядку; побеждает первая подходящая. */
function answerable(tx: Tx, input: unknown): Answerable {
  const target = TargetSchema.safeParse(input);
  if (!target.success) return { code: "invalid_payload" };
  const question = readQuestion(tx, target.data.question_id);
  if (!question || question.campaign_id !== target.data.campaign_id || isSystem(question.id)) return { code: "scope_mismatch" };
  const answer = AnswerSchema.safeParse(input);
  if (!answer.success || !optionIds(question).includes(answer.data.option_id) || deadlineOf(question) === "unreadable") {
    return { code: "invalid_payload" };
  }
  if (question.status !== "open") return { code: "question_closed" };
  return { question, optionId: answer.data.option_id, rev: answer.data.expected_rev };
}

export function answerQuestion(tx: Tx, ctx: QuestionContext, input: unknown, selections?: readonly string[]): AnswerResult {
  if (badClock(ctx)) return { ok: false, code: "invalid_payload" };
  const found = answerable(tx, input);
  if ("code" in found) return { ok: false, code: found.code };
  const { question, optionId, rev } = found;
  // Строка 4 (чужая ревизия) — внутри обоих переходов: первый же их оператор условный.
  if (isPast(deadlineOf(question), ctx.now)) return { ok: true, outcome: "expired_rejected", question: expire(tx, ctx, question.id, rev) };
  return accept(tx, ctx, question.id, optionId, rev, selections);
}

/** Переводит в `expired` все открытые вопросы кампании с вышедшим сроком; вызывает планировщик перед выбором. */
export function expireQuestions(tx: Tx, ctx: QuestionContext, campaignId: string): string[] {
  const open = tx.all<QuestionRow>(`SELECT ${QUESTION_COLUMNS} FROM question WHERE campaign_id = ? AND status = 'open' ORDER BY id`, [campaignId]);
  const due = open.filter((q) => !isSystem(q.id) && isPast(deadlineOf(q), ctx.now));
  for (const question of due) expire(tx, ctx, question.id, question.rev);
  return due.map((q) => q.id);
}

/** Вопрос изменения закрывает уже принятое решение о применении или отказе. */
export function closeByDecision(tx: Tx, ctx: QuestionContext, campaignId: string, id: string, decisionId: string): boolean {
  const prior = readQuestion(tx, id);
  if (!prior || prior.campaign_id !== campaignId || prior.status !== "open") return false;
  const question = moveTo(tx, ctx, id, "answered", prior.rev);
  recordQuestionChange(tx, ctx, question, { decisionId });
  return true;
}
