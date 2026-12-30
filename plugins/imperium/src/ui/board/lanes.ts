// Order inside a column and the lanes of the board (card P4-04); where a task stands on the board of four columns and
// what is said of it (D1201).
import type { BoardKey } from "../../core/i18n/keys/board.ts";
import type { Step, StepId } from "../s1/step-table.ts";
import type { BoardTask } from "../ports.ts";

export const GROUPINGS = ["none", "project", "campaign", "assignee"] as const;
export type Grouping = (typeof GROUPINGS)[number];

export interface Lane {
  readonly id: string;
  /** null: no grouping, or the lane of tasks without an assignee. */
  readonly name: string | null;
  readonly tasks: readonly BoardTask[];
}

/** By code units, not by locale: the order of `ORDER BY id`. */
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `priority` descending, then `taskId` ascending. */
export const inColumnOrder = (tasks: readonly BoardTask[]): BoardTask[] =>
  [...tasks].sort((a, b) => b.priority - a.priority || byId(a.taskId, b.taskId));

const LANE_OF: Record<Exclude<Grouping, "none">, (task: BoardTask) => { readonly id: string; readonly name: string } | null> = {
  project: (task) => task.project,
  campaign: (task) => ({ id: task.campaign.id, name: task.campaign.title }),
  // A profile the source cannot name keeps a lane of its own, apart from the unassigned one.
  assignee: (task) => (task.assignee === null ? null : { id: task.assignee.profileId, name: task.assignee.name ?? "" }),
};

/** Named lanes by name in Russian collation, then by id; the unassigned one is last. */
function inLaneOrder(a: Lane, b: Lane): number {
  if (a.name === null || b.name === null) return Number(a.name === null) - Number(b.name === null);
  return a.name.localeCompare(b.name, "ru") || byId(a.id, b.id);
}

export function lanesOf(tasks: readonly BoardTask[], grouping: Grouping): Lane[] {
  if (grouping === "none") return [{ id: "", name: null, tasks }];
  const lanes = new Map<string, { id: string; name: string | null; tasks: BoardTask[] }>();
  for (const task of tasks) {
    const of = LANE_OF[grouping](task);
    const id = of?.id ?? "";
    const lane = lanes.get(id) ?? { id, name: of?.name ?? null, tasks: [] };
    lane.tasks.push(task);
    lanes.set(id, lane);
  }
  return [...lanes.values()].sort(inLaneOrder);
}

/** Left to right. Cancelled and archived tasks are in no column and in no counter: each is a selection of its own. */
export const COLUMNS = ["waiting", "active", "new", "accepted"] as const;
export const SELECTIONS = ["cancelled", "archive"] as const;
export type Place = (typeof COLUMNS)[number] | (typeof SELECTIONS)[number];

export const PLACE_TITLES: Record<Place, BoardKey> = {
  waiting: "board.section.waiting", active: "board.section.active", new: "board.section.new", accepted: "board.section.accepted",
  cancelled: "board.section.cancelled", archive: "board.section.archive",
};

type State = NonNullable<BoardTask["attempt"]>["executionState"];

const CLOSED: ReadonlyMap<string, Place> = new Map([["accepted", "accepted"], ["cancelled", "cancelled"], ["archived", "archive"]]);
/** The launch, the work or the stop is under way. */
const UNDER_WAY: ReadonlySet<string> = new Set<State>(["dispatching", "running", "stop_requested"]);
/** What the owner has to answer or look at, whatever the attempt does. */
const ASKS = { waiting_decision: "board.state.decision", needs_context: "board.state.context", unknown: "board.state.stateUnknown" } as const;

const asksOf = ({ availability }: BoardTask): BoardKey | undefined => (ASKS as Partial<Record<string, BoardKey>>)[availability];

const stateOf = ({ attempt }: BoardTask): State => attempt?.executionState ?? "none";

/**
 * One place for every task, from the board read alone. Only a task that was accepted is among the accepted ones. On
 * review the executor has handed over, so only a stop on its way keeps the task from the owner (D1104).
 */
export function placeOf(task: BoardTask): Place {
  const closed = CLOSED.get(task.phase);
  if (closed !== undefined) return closed;
  if (asksOf(task) !== undefined) return "waiting";
  if (task.phase === "work" && task.attempt?.attention !== undefined) return "waiting";
  return openPlace(task, stateOf(task));
}

function openPlace({ phase, attempt }: BoardTask, state: State): Place {
  if (phase === "review") return state === "stop_requested" ? "active" : "waiting";
  if (UNDER_WAY.has(state) || (state === "queued" && attempt?.inFlight === true)) return "active";
  return state === "none" && (phase === "inbox" || phase === "analysis" || phase === "ready") ? "new" : "waiting";
}

export interface Standing {
  readonly place: Place;
  /** One line about the task, a key of the board texts. */
  readonly line: BoardKey;
  /** The button of the step table; null: there is none. */
  readonly next: StepId | null;
}

/** `step` — what the step table chose by the read of the task, where it was read; it sharpens the line. */
export function standingOf(task: BoardTask, step: Step = { kind: "none" }): Standing {
  return { place: placeOf(task), line: lineOf(task, step), next: step.kind === "button" ? step.id : null };
}

function lineOf(task: BoardTask, step: Step): BoardKey {
  if (CLOSED.has(task.phase)) return closedLine(task);
  return asksOf(task) ?? stepLine(step) ?? (task.phase === "review" ? reviewLine(task, step) : attemptLine(task));
}

function closedLine({ phase, withoutCheck }: BoardTask): BoardKey {
  if (phase === "cancelled") return "board.state.cancelled";
  if (phase === "archived") return "board.state.archive";
  return withoutCheck === true ? "board.state.acceptedUnchecked" : "board.state.accepted";
}

/** What only the read of the task knows: the launch is closed by the earlier thread or by the hold. */
function stepLine(step: Step): BoardKey | undefined {
  if (step.kind === "gate" && step.reason === "attempt_still_open") return "board.state.previousThread";
  return step.kind === "held" || step.kind === "launchHeld" ? "board.state.held" : undefined;
}

const REVIEW_STEPS: Partial<Record<StepId, BoardKey>> = {
  check: "board.state.review", recheck: "board.state.reviewFailed", verify: "board.state.reviewConfirm", accept: "board.state.acceptance",
};
/** These are told on review too: the hand-over does not hide them. */
const OVER_REVIEW: ReadonlySet<string> = new Set<State>(["stop_requested", "awaiting_input", "lost", "unknown"]);

function reviewLine(task: BoardTask, step: Step): BoardKey {
  if (OVER_REVIEW.has(stateOf(task)) || task.attempt?.stopUnproven === true) return attemptLine(task);
  const byStep = step.kind === "button" ? REVIEW_STEPS[step.id] : undefined;
  const checked = task.withoutCheck === true || (task.reviewComplete === true && task.evidenceComplete);
  return byStep ?? (checked ? "board.state.acceptance" : "board.state.review");
}

/** Said over the state itself: a thread that may still work, a foreign model, a launch the owner withdrew. */
function markLine(attempt: NonNullable<BoardTask["attempt"]>): BoardKey | undefined {
  if (attempt.stopUnproven === true) return "board.stopUnproven";
  if (attempt.modelMismatch === true) return "board.modelMismatch";
  if (attempt.withdrawn === true) return "board.withdrawn";
  if (attempt.awaitingAction === true) return "board.awaitingAction";
  return attempt.executionState === "queued" && attempt.inFlight === true ? "board.state.launching" : undefined;
}

const STATE_LINES: Record<Exclude<State, "none">, BoardKey> = {
  queued: "board.state.queued", dispatching: "board.state.launching", running: "board.state.running",
  awaiting_input: "board.state.question", stop_requested: "board.state.stopping", stopped: "board.state.stopped",
  finished: "board.state.finished", failed_agent: "board.state.failedAgent", failed_infra: "board.state.failedInfra",
  lost: "board.state.lost", unknown: "board.state.unknown", superseded: "board.state.superseded",
};
const NOT_STARTED: Partial<Record<BoardTask["phase"], BoardKey>> = {
  inbox: "board.state.inbox", analysis: "board.state.analysis", ready: "board.state.ready", work: "board.state.idle",
};

/** A phase or a state the window does not know is said to be unknown. */
function attemptLine({ phase, attempt }: BoardTask): BoardKey {
  if (attempt === null || attempt.executionState === "none") return NOT_STARTED[phase] ?? "board.unknown";
  if (phase === "work" && attempt.attention !== undefined) return attempt.attention === "silent" ? "board.state.silent" : "board.state.threadFailed";
  return markLine(attempt) ?? STATE_LINES[attempt.executionState] ?? "board.unknown";
}
