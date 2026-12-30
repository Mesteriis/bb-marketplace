// The button of the next step (P4-14, «Таблица кнопки шага»): the first row that fits wins. The table only chooses what to
// show; the server decides whether the command is allowed. Names and bodies are those of the operations.
import type { NewerRevision, StepCommand } from "../ports.ts";
import type { LaunchGate } from "./launch-verdict.ts";

export type StepId = "analyze" | "criterion" | "ready" | "assign" | "launch" | "relaunch" | "check" | "recheck" | "verify" | "accept";

export interface StepFacts {
  /** The owner is set up and his operations are open. */
  readonly ownerReady: boolean;
  readonly phase: string;
  readonly hasCriteria: boolean;
  readonly assignment: { readonly hostId: string | null } | null;
  /** null: the source of the admission is not connected. */
  readonly launchGate: LaunchGate;
  /** The last run of the check of the current attempt: none, failed or interrupted, or passed. */
  readonly check: "none" | "unsuccessful" | "done";
  /** null: the read does not say. */
  readonly reviewConfirmed: boolean | null;
  /** The execution state of the current attempt; null: there is none. */
  readonly attempt: string | null;
  /** The effects are held, or whether they are is not read: nothing is started (D1123). */
  readonly held: boolean;
  /** The thread of the current attempt; null: it has none. */
  readonly threadId: string | null;
  /** A lost attempt was asked to stop, and that is not confirmed yet. */
  readonly stopAsked?: boolean;
  /** The host has confirmed the stop of the current attempt. */
  readonly stopProven?: boolean;
  /** The thread of the returned attempt is not stopped yet (D1212). */
  readonly previousWorking?: boolean;
  readonly attention?: "silent" | "failed";
}

export type Step =
  | { readonly kind: "button"; readonly id: StepId }
  | { readonly kind: "none" | "silent" | "threadFailed" | "working" | "threadStarted" | "launchSent" | "launchHeld" | "held" | "ended" | "spawnLost" | "host" | "gateUnknown" | "previousWorking" }
  /** `reason`: the code of the server's admission; null — it names none. The other fields — see `S1Port.launchGate`. */
  | { readonly kind: "gate"; readonly reason: string | null; readonly provider?: string; readonly profileId?: string; readonly newer?: NewerRevision };

const button = (id: StepId): Step => ({ kind: "button", id });

/** A start of an attempt: only with the host kept and the admission open. */
function start({ assignment, launchGate, held }: StepFacts, id: "launch" | "relaunch"): Step {
  if (assignment === null || assignment.hostId === null) return { kind: "host" };
  if (held) return { kind: "held" };
  if (launchGate === null) return { kind: "gateUnknown" };
  if (launchGate.allowed === true) return button(id);
  const { allowed: _closed, ...why } = launchGate;
  return { kind: "gate", ...why };
}

const ready = (facts: StepFacts): Step => (facts.assignment === null ? button("assign") : start(facts, "launch"));

/** The states of a live attempt: it may be stopped, and nothing is started over it. */
export const WORKING: ReadonlySet<string> = new Set(["dispatching", "running", "awaiting_input"]);

/** A start that has left and has no thread yet: under the hold it will not get one. */
const sent = (facts: StepFacts): Step => ({ kind: facts.held ? "launchHeld" : "launchSent" });

/** A waiting attempt of a return: the admission says whether its start has left already (`attempt_exists`) or is to be asked. */
const queued = (facts: StepFacts): Step =>
  facts.launchGate?.reason === "attempt_exists" ? sent(facts) : start(facts, "relaunch");

/** A confirmed stop is started again as a return is (T1561); without BB's word nothing is started beside the thread. */
const stopped = (facts: StepFacts): Step => (facts.stopProven === true ? start(facts, "relaunch") : { kind: "ended" });

/** «Working» is said only of a live attempt; any other is told by its own state and may be started again (D1046). */
function work(facts: StepFacts): Step {
  if (facts.attempt === "queued") return queued(facts);
  if (facts.attempt === "stopped") return stopped(facts);
  // The answer to the creation of the thread was lost: it may exist, and nothing is started over it.
  if (facts.attempt === "unknown" && facts.threadId === null) return { kind: "spawnLost" };
  // With a thread and no act of the executor yet nothing says it is at work (D1147).
  if (facts.attempt === "dispatching") return facts.threadId === null ? sent(facts) : { kind: "threadStarted" };
  if (facts.attempt !== null && WORKING.has(facts.attempt)) return { kind: "working" };
  // The stop is on its way: nothing is started over it.
  return facts.attempt === "stop_requested" ? { kind: "none" } : start(facts, "relaunch");
}

function workStep(facts: StepFacts): Step {
  if (facts.previousWorking === true) return { kind: "previousWorking" };
  if (facts.attention === undefined) return work(facts);
  return { kind: facts.attention === "silent" ? "silent" : "threadFailed" };
}

function review({ hasCriteria, check, reviewConfirmed }: StepFacts): Step {
  // Without a mandatory criterion there is nothing to check: the owner accepts by the report (D1184).
  if (!hasCriteria) return button("accept");
  if (check === "none") return button("check");
  // A failed or interrupted run is run again at once (D1042).
  if (check === "unsuccessful") return button("recheck");
  return button(reviewConfirmed === true ? "accept" : "verify");
}

export function stepOf(facts: StepFacts): Step {
  if (!facts.ownerReady) return { kind: "none" };
  switch (facts.phase) {
    case "inbox": return button("analyze");
    // A criterion is optional (D1187): «Задать критерий» stands beside, not in the way.
    case "analysis": return button("ready");
    case "ready": return ready(facts);
    // Nothing is started beside the thread the return has not stopped yet (D1212).
    case "work": return workStep(facts);
    case "review": return review(facts);
    default: return { kind: "none" };
  }
}

/** The command of each button; `payload` — of those that take no input. */
const COMMANDS = {
  analyze: { name: "task.transition", payload: { to: "analysis" } },
  criterion: { name: "criteria.modify", payload: undefined },
  ready: { name: "task.transition", payload: { to: "ready" } },
  assign: { name: "task.assign", payload: undefined },
  launch: { name: "attempt.start", payload: {} },
  relaunch: { name: "attempt.start", payload: {} },
  check: { name: "check.run", payload: {} },
  recheck: { name: "check.run", payload: {} },
  verify: { name: "review.verify", payload: { result: "pass" } },
  accept: { name: "task.accept", payload: {} },
} as const;

export interface StepTarget {
  readonly id: string;
  readonly projectId: string;
  readonly campaignId: string;
  /** The revision the owner has seen. */
  readonly rev: number;
  /** The mark of what the owner was shown (T1566): a report changes no revision, so acceptance names this too. */
  readonly shownMark?: string;
}

/** A command of a step before it gets its id. */
export type StepDraft = Omit<StepCommand, "commandId">;

export function stepCommand(step: StepId, task: StepTarget, input?: unknown): StepDraft {
  const { name, payload } = COMMANDS[step];
  // The layer of the acceptor's project answers by project and campaign: acceptance names all three (D517).
  const scope = step === "accept" ? { task: task.id, project: task.projectId, campaign: task.campaignId } : { task: task.id };
  const shown = step === "accept" && task.shownMark !== undefined ? { shown_mark: task.shownMark } : undefined;
  return { name, scope, expectedRev: task.rev, payload: shown ?? payload ?? input };
}

const CLOSED_PHASES: ReadonlySet<string> = new Set(["accepted", "cancelled", "archived"]);

/** Остановку уже просили: повторяют только после отказа хоста. Потерянная своего состояния от просьбы не меняет. */
const askedAlready = ({ attempt, stopAsked }: StepFacts): boolean => attempt === "stop_requested" || (attempt === "lost" && stopAsked === true);

/**
 * «Остановить попытку» (D1047): пока попытка действует — в том числе пуск отправлен, а тред ещё не ответил, — и снова после
 * отказа хоста. Закрытую, неизвестную и уже останавливаемую останавливать нечем.
 */
export function canStop(facts: StepFacts, refused: boolean): boolean {
  const { ownerReady, phase, attempt, launchGate } = facts;
  if (!ownerReady || CLOSED_PHASES.has(phase) || attempt === null) return false;
  if (attempt === "queued") return launchGate?.reason === "attempt_exists";
  return askedAlready(facts) ? refused : attempt === "lost" || WORKING.has(attempt);
}

/** The stop of an attempt: of the task, naming the attempt the owner saw. */
export const stopCommand = (target: StepTarget, attemptId: string): StepDraft =>
  ({ name: "request_stop", scope: { task: target.id }, expectedRev: target.rev, payload: { attempt_id: attemptId } });

