import type { WaitChange, WaitWindow } from "../../storage/pipeline-wait-events.ts";
import type { AttemptRecord, CardFactSet, CardRecord, StageBody } from "../view/pipeline-facts.ts";
import type { TaskObservation } from "./pipeline-observations.ts";

type Interval = { readonly since: number; readonly until: number | null; readonly uncertain?: boolean };
type Closed = { readonly since: number; readonly until: number };
const dated = (wait: Interval): wait is Closed => wait.until !== null;

/** Объединение полуоткрытых интервалов. Неизвестный конец внутри работы исключает образец. */
export function measuredDuration(start: number, end: number, waits: readonly Interval[]): number | null {
  if (end < start || waits.some(wait => uncertainOverlap(wait, start, end))) return null;
  let covered = start;
  let remaining = end - start;
  for (const wait of waits.filter(dated).slice().sort((a, b) => a.since - b.since)) {
    const left = Math.max(covered, wait.since);
    const right = Math.min(end, wait.until);
    if (left >= right) continue;
    remaining -= right - left;
    covered = right;
  }
  return remaining;
}

function uncertainOverlap(wait: Interval, start: number, end: number): boolean {
  return (wait.until === null || wait.uncertain === true) && overlaps(wait, start, end);
}

function overlaps(wait: Interval, start: number, end: number): boolean {
  return Math.max(start, wait.since) < Math.min(end, wait.until ?? Infinity);
}

export interface StepFact {
  readonly kind: "author" | "review" | "test" | "commands" | "quality" | "finish";
  readonly taskId: string;
  readonly attemptId: string | null;
  readonly step: number | null;
  readonly round: number | null;
  readonly role: string | null;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly prestartMs: number | null;
  readonly prestartReason: "unknown" | "bb_queue" | "seat_queue" | null;
  readonly calendarMs: number | null;
  readonly measuredMs: number | null;
  readonly outcome: "pass" | "fail" | "preexisting" | null;
}

type StepBounds = Pick<StepFact, "kind" | "taskId" | "attemptId" | "step" | "round" | "role" | "createdAt" | "startedAt" | "endedAt" | "outcome">;
const difference = (begin: number | null, end: number | null): number | null =>
  begin === null || end === null || end < begin ? null : end - begin;

const sameWait = (open: WaitWindow | null, other: WaitWindow | null): boolean =>
  open?.since === other?.since && open?.reason === other?.reason && open?.until === other?.until;

/** У каждой дорожки ожиданий своя открытая граница. Новое начало не закрывает потерянный интервал. */
function paired(changes: readonly WaitChange[], liveAt?: number): Interval[] {
  const windows: Interval[] = [];
  let open: WaitWindow | null = null;
  for (const { before, after, at, gapSince } of changes) {
    const matched = sameWait(open, before);
    if (gapSince !== undefined) windows.push({ since: gapSince, until: at, uncertain: true });
    else if (!matched && open !== null && !sameWait(open, after)) windows.push(open);
    if (before !== null) windows.push(closedWait(before, matched, at));
    open = after;
  }
  if (liveAt === undefined) return open === null ? windows : [...windows, open];
  const confirmed = windows.filter(window => window.until !== null && !window.uncertain);
  if (open !== null) confirmed.push({
    since: open.since, until: Math.min(liveAt, open.until ?? liveAt), uncertain: open.reason === "permission_unread",
  });
  return confirmed;
}

function closedWait(before: WaitWindow, matched: boolean, at: number): Interval {
  return { since: before.since, until: matched ? Math.min(at, before.until ?? at) : before.until, uncertain: before.reason === "permission_unread" };
}

function ownerWait(wait: WaitChange, task: string): wait is Extract<WaitChange, { scope: "card" }> {
  return wait.scope === "card" && wait.kind === "owner" && (wait.workId ?? wait.cardId) === task;
}

function intervals(changes: readonly WaitChange[], bounds: StepBounds, liveAt?: number): Interval[] {
  const queued = changes.filter(wait => wait.scope === "attempt" && wait.attemptId === bounds.attemptId);
  const owner = changes.filter(wait => ownerWait(wait, bounds.taskId) && wait.round === bounds.round);
  return [...paired(queued, liveAt), ...paired(owner, liveAt)];
}

function elapsed(bounds: StepBounds, waits: readonly WaitChange[], asOf?: number): number | null {
  const { startedAt } = bounds;
  const end = bounds.endedAt ?? asOf;
  if (startedAt === null || end === undefined) return null;
  const liveAt = bounds.endedAt === null ? asOf : undefined;
  const observed = intervals(waits, bounds, liveAt).filter(wait => overlaps(wait, startedAt, end));
  if (observed.length === 0 && liveAt === undefined) return null;
  return measuredDuration(startedAt, end, observed);
}

function prestart(bounds: StepBounds, waits: readonly WaitChange[]): StepFact["prestartReason"] {
  if (bounds.startedAt === null || bounds.startedAt <= bounds.createdAt) return null;
  const evidenced = waits.some(wait => wait.kind === "seat_queue" && wait.cardId === bounds.taskId
    && wait.before !== null && wait.before.since <= bounds.createdAt && wait.at >= bounds.startedAt!);
  return evidenced ? "seat_queue" : "unknown";
}

function stepOf(bounds: StepBounds, waits: readonly WaitChange[], asOf?: number): StepFact {
  return { ...bounds, prestartMs: difference(bounds.createdAt, bounds.startedAt), prestartReason: prestart(bounds, waits),
    calendarMs: difference(bounds.startedAt, bounds.endedAt), measuredMs: elapsed(bounds, waits, asOf) };
}

const notAfter = (time: number | null, asOf: number): number | null => time !== null && time <= asOf ? time : null;

function attemptsOf(facts: CardFactSet, task: string, asOf: number): AttemptRecord[] {
  return facts.attempts.filter(attempt => attempt.task_id === task && attempt.created_at <= asOf);
}

function roundWitness(attempt: AttemptRecord, wait: WaitChange, end: number): number | undefined {
  if (wait.after === null || wait.at < attempt.created_at || wait.at >= end) return undefined;
  if (ownerWait(wait, attempt.task_id)) return wait.round;
  return wait.scope === "attempt" && wait.attemptId === attempt.id ? wait.round : undefined;
}

function authorRound(card: CardRecord, first: boolean, returned: ReadonlySet<string>, attempt: AttemptRecord, end: number, waits: readonly WaitChange[]): number | null {
  if (!first && !returned.has(attempt.id)) return null;
  const rounds = new Set(waits.flatMap(wait => roundWitness(attempt, wait, end) ?? []));
  if (rounds.size > 1) return null;
  if (rounds.size === 1) return rounds.values().next().value!;
  if (first && (card.round === 1 || (card.round === 2 && returned.size === 1))) return 1;
  return returned.has(attempt.id) && card.round === 2 ? 2 : null;
}

function authorSteps(card: CardRecord, stage: StageBody | undefined, facts: CardFactSet,
  events: readonly TaskObservation[], waits: readonly WaitChange[], asOf: number): StepFact[] {
  const attempts = attemptsOf(facts, card.task_id, asOf);
  const returned = new Set(events.flatMap(event => event.nextAttemptId === undefined ? [] : [event.nextAttemptId]));
  const submissions = events.filter(event => event.kind === "submitted");
  return attempts.map((attempt, i) => {
    const next = attempts[i + 1]?.created_at ?? Infinity;
    const previous = attempts[i - 1]?.created_at;
    const end = previous === attempt.created_at ? undefined : submissions.find(event => event.at >= attempt.created_at && event.at < next);
    const round = authorRound(card, i === 0, returned, attempt, end?.at ?? next, waits);
    return stepOf({ kind: "author", taskId: card.task_id, attemptId: attempt.id, step: null, round,
      role: card.role ?? stage?.roles?.[0]?.role ?? null, createdAt: card.task_created, startedAt: attempt.created_at,
      endedAt: end?.at ?? null, outcome: end === undefined ? null : "pass" }, waits, asOf);
  });
}

function reviewerStep(work: CardRecord, stage: StageBody | undefined, facts: CardFactSet,
  waits: readonly WaitChange[], asOf: number): StepFact {
  const endedAt = notAfter(work.verdict_at, asOf);
  const attempts = attemptsOf(facts, work.task_id, endedAt ?? asOf);
  const last = attempts.at(-1);
  const prior = attempts.at(-2);
  const start = last?.created_at === prior?.created_at ? undefined : last;
  const earlier = stage?.verify?.slice(0, work.step ?? 0).some(entry => entry.kind === "agent");
  const check = stage?.verify?.[work.step ?? -1];
  return stepOf({ kind: earlier ? "test" : "review", taskId: work.task_id, attemptId: start?.id ?? null,
    step: work.step, round: work.round, role: work.role ?? (check?.kind === "agent" ? check.role : null),
    createdAt: work.task_created, startedAt: start?.created_at ?? null, endedAt, outcome: endedAt === null ? null : work.verdict }, waits, asOf);
}

function commandSteps(card: CardRecord, stage: StageBody | undefined, facts: CardFactSet, waits: readonly WaitChange[], asOf: number): StepFact[] {
  return facts.checks.filter(check => check.task_id === card.task_id && check.started_at <= asOf).map(check => {
    const endedAt = notAfter(check.finished_at, asOf);
    return stepOf({ kind: stage?.verify?.[check.step]?.kind === "quality" ? "quality" : "commands", taskId: card.task_id, attemptId: null,
      role: null, step: check.step, round: check.round, createdAt: check.started_at, startedAt: check.started_at, endedAt,
      outcome: endedAt === null ? null : check.command_previous === 1 ? "preexisting" : check.outcome }, endedAt === null ? waits : [], asOf);
  });
}

function finishStep(card: CardRecord, steps: readonly StepFact[], accepted: number | null): StepFact | undefined {
  if (accepted === null) return undefined;
  const done = steps.filter(step => step.round === card.round && step.endedAt !== null);
  const last = done.length === 0 ? null : Math.max(...done.map(step => step.endedAt!));
  return stepOf({ kind: "finish", taskId: card.task_id, attemptId: null, role: null, step: null, round: card.round,
    createdAt: card.task_created, startedAt: last, endedAt: accepted, outcome: "pass" }, []);
}

export function cardSteps(card: CardRecord, stage: StageBody | undefined, facts: CardFactSet,
  events: readonly TaskObservation[], waits: readonly WaitChange[], asOf: number): StepFact[] {
  const steps = authorSteps(card, stage, facts, events.filter(event => event.taskId === card.task_id), waits, asOf);
  for (const work of facts.cards) {
    if (work.kind === "verify" && work.subject_task_id === card.task_id && work.task_created <= asOf && !["cancelled", "archived"].includes(work.phase)) {
      steps.push(reviewerStep(work, stage, facts, waits, asOf));
    }
  }
  steps.push(...commandSteps(card, stage, facts, waits, asOf));
  const finish = finishStep(card, steps, notAfter(facts.accepted.get(card.task_id) ?? null, asOf));
  return finish === undefined ? steps : [...steps, finish];
}
