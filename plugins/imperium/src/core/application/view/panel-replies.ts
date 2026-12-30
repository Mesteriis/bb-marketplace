// P4-06b: что правая панель берёт из ответов `view.task`, `view.journal` и `view.attention` — поля, которые она показывает
// или по которым решает. Ответ не той формы — отказ чтения: пустым, неполным или брошенным в рендере он не становится.
// Лишние поля отбрасываются. Здесь, а не в `ui`: zod интерфейсу не разрешён, а расхождение с типами чтений ловит tsc.
import { attemptRoleVersion } from "../../domain/role-versions.ts";
import { attemptRoleObservation } from "../../domain/role-observation.ts";
import { z } from "zod";
import { EXECUTION_STATES } from "../../domain/vocab.ts";
import type { AttentionRead } from "./attention-read.ts";
import type { JournalPage } from "./journal-read.ts";
import type { TaskDetails } from "./task-details-read.ts";

const text = z.string();
const whole = z.int().min(0);
/** Больше этого `Date` не хранит: такое время уронило бы форматирование. */
const moment = z.number().min(0).max(8.64e15);

const journalRow = z.object({
  no: whole, originNodeId: text, actor: z.object({ kind: text, id: text }).nullable(), action: text, reason: text.nullable(),
  sourceTs: moment, receivedTs: moment, confidence: text, ownerLevel: z.enum(["advisory", "owner_secret"]).optional(), corrupt: z.boolean(),
});
export const journalReply = z.object({ rows: z.array(journalRow), nextBefore: whole.nullable(), corruptRows: whole });

const executionState = text.refine((state): state is (typeof EXECUTION_STATES)[number] => (EXECUTION_STATES as readonly string[]).includes(state));
const total = z.object({ truncated: z.boolean() });

/** `taskId` — спрошенная задача: ответ о другой за неё не показывается. */
export const taskReply = (taskId: string) =>
  z.object({
    task: z.object({ id: z.literal(taskId), rev: whole, title: text, projectId: text }),
    assignment: z.object({ state: text, profileId: text.nullable(), profileName: text.nullable() }).nullable(),
    attempts: z.array(z.object({
      attemptId: text, attemptNo: whole, roleVersion: attemptRoleVersion.optional(), roleObservation: attemptRoleObservation.optional(),
      executionState, nodeId: text, hostId: text.nullable(),
      threadRef: z.object({ nodeId: text.nullable(), threadId: text }).nullable(), current: z.boolean(), stopProven: z.boolean().optional(), withdrawn: z.boolean().optional(),
    })),
    requirements: z.array(z.object({ id: text, code: text, text, status: text })),
    reports: z.array(z.object({ evidenceId: text, result: text, summary: text.nullable(), executor: text.nullable(), at: moment, corrupt: z.boolean(), previousAttempt: z.boolean().optional() })),
    checks: z.array(z.object({ evidenceId: text, level: text, applicability: text, result: text, command: text.nullable(), executor: text.nullable(), previousAttempt: z.boolean().optional() })),
    events: journalReply,
    totals: z.object({ attempts: total, criteria: total, reports: total, checks: total }),
  });

export const attentionReply = z
  .object({
    items: z.array(z.object({
      id: text, dedupeKey: text, rev: whole, kind: z.enum(["question", "reconcile", "pipeline"]), text,
      options: z.array(z.object({ id: text, label: text, consequence: text })), recommendedOptionId: text.nullable(),
      blockedTaskIds: z.array(text), dangerous: z.boolean(), source: text,
      reconcile: z.object({
        intentId: text, intentKind: z.enum(["spawn", "send"]), openedSeq: whole,
        candidates: z.array(z.object({ nodeId: text, threadId: text })), advisory: z.boolean(),
      }).nullable(),
      pipeline: z.object({
        runId: text, cardId: text.nullable(), reason: text, params: z.record(text, z.union([text, z.number()])), since: moment, actions: z.array(text),
      }).optional(),
    })),
    total: whole,
    truncated: z.boolean(),
  })
  // Строк меньше, чем всего, ровно тогда, когда очередь обрезана.
  .refine((queue) => queue.truncated === queue.total > queue.items.length);

export type TaskReply = z.output<ReturnType<typeof taskReply>>;
export type JournalReply = z.output<typeof journalReply>;

type Frozen<T> = T extends readonly (infer Row)[] ? readonly Frozen<Row>[] : T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T;
type Fits<Schema extends z.ZodType, Reply extends Frozen<z.input<Schema>>> = Reply;
/** Только типы: ответ настоящего чтения схема принимает. Переименованное на сервере поле не соберётся. */
export type ServerReplies = [Fits<typeof journalReply, JournalPage>, Fits<ReturnType<typeof taskReply>, TaskDetails>, Fits<typeof attentionReply, AttentionRead>];
