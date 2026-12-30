import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { z } from "zod";
import { EVIDENCE_RESULTS } from "../../domain/index.ts";
import type { AttemptRecord, CardFactSet, CardRecord, TaskEvent } from "./pipeline-facts.ts";

const Report = z.object({ attempt_id: z.string(), result: z.enum(EVIDENCE_RESULTS), summary: z.string().nullish() });
const Return = z.object({ previous_attempt_id: z.string(), new_attempt_id: z.string(), previous_round: z.int().positive(), original_cause: z.string().optional() });

type ReportView = { result: z.infer<typeof Report>["result"]; summary: string | null; late: boolean };
const keyOf = (task: string, attempt: string) => JSON.stringify([task, attempt]);

function returnsOf(events: readonly TaskEvent[]) {
  const rounds = new Map<string, number>();
  const specialists = new Map<string, string>();
  for (const event of events) {
    if (event.action !== "review.reject") continue;
    const parsed = Return.safeParse(JSON.parse(event.payload_json ?? "null"));
    if (!parsed.success) continue;
    const { previous_attempt_id, new_attempt_id, previous_round } = parsed.data;
    rounds.set(keyOf(event.task_id, previous_attempt_id), previous_round);
    const key = keyOf(event.task_id, new_attempt_id);
    rounds.set(key, previous_round + 1);
    if (parsed.data.original_cause !== undefined) specialists.set(key, parsed.data.original_cause);
  }
  return { rounds, specialists };
}

function reportsOf(events: readonly TaskEvent[]) {
  const regular = new Map<string, ReportView>();
  const late = new Map<string, ReportView[]>();
  for (const event of events) {
    if (event.action !== "result.report" && event.action !== "attempt.late_report") continue;
    const parsed = Report.safeParse(JSON.parse(event.payload_json ?? "null"));
    if (!parsed.success) continue;
    const { attempt_id, result, summary } = parsed.data;
    const key = keyOf(event.task_id, attempt_id);
    const value = { result, summary: summary ?? null, late: event.action === "attempt.late_report" };
    if (value.late) late.set(key, [...late.get(key) ?? [], value]);
    else regular.set(key, value);
  }
  return { regular, late };
}

function identityOf(a: AttemptRecord, card: CardRecord, round: number | undefined, attemptNo: number) {
  const threadRef = a.thread_id && a.thread_node_id ? { nodeId: a.thread_node_id, threadId: a.thread_id } : null;
  return {
    attemptId: a.id, taskId: a.task_id, cardId: card.kind === "verify" ? card.subject_task_id : a.task_id,
    stageKey: card.stage_key, kind: card.kind, step: card.step, round: card.kind === "verify" ? card.round : round ?? null,
    attemptNo, state: a.execution_state, startedAt: threadRef === null ? null : a.created_at,
    roleId: a.role_id ?? null, provider: a.provider ?? null, model: a.model ?? null, threadRef,
  };
}

/** Полная история заявки по строкам попыток, включая работы, скрытые на доске исследования. */
export function attemptViews(facts: CardFactSet) {
  const cards = new Map(facts.cards.map((card) => [card.task_id, card]));
  const { rounds, specialists } = returnsOf(facts.events);
  const reports = reportsOf(facts.events);
  return facts.attempts.flatMap((attempt) => {
    const card = cards.get(attempt.task_id);
    if (card === undefined || attempt.attempt_no === undefined) return [];
    const key = keyOf(attempt.task_id, attempt.id);
    return [{
      ...identityOf(attempt, card, rounds.get(key), attempt.attempt_no),
      ...(attempt.role_id === SPECIALIST_ROLE.id ? { specialist: { cause: specialists.get(key) ?? null } } : {}),
      report: reports.regular.get(key) ?? null, lateReports: reports.late.get(key) ?? [],
    }];
  });
}

export type AttemptView = ReturnType<typeof attemptViews>[number];
