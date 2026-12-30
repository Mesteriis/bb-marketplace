// What the step button reads of `view.task` and `view.diagnostics` (P4-14). Both come from outside: a shape that is not
// known gives no facts, never a button.
import type { WaitingRequest } from "../ports.ts";
import type { StepFacts, StepTarget } from "./step-table.ts";

export type CriterionState = "passed" | "failed" | "unchecked";

export interface CriterionRow {
  readonly id: string;
  /** Empty: the text of this criterion is not among the rows of the answer. */
  readonly text: string;
  readonly state: CriterionState;
}

/** The last run of the check as the button shows it: what did not pass, with its command. */
export interface CheckReport {
  readonly runNo: number;
  readonly complete: boolean;
  readonly items: readonly { readonly criterionId: string; readonly command: string | null; readonly reason: string | null }[];
}

/** What the current attempt says of its stop and of its thread. */
function stoppedOf(current: unknown): Pick<TaskSeen, "stopProven" | "threadId" | "waiting" | "withdrawn" | "stopAsked"> {
  const attempt = isObject(current) ? current : {};
  const thread = isObject(attempt["threadRef"]) ? attempt["threadRef"]["threadId"] : undefined;
  const waiting = attempt["executionState"] === "awaiting_input" ? waitingOf(attempt["waiting"]) : undefined;
  const asked = attempt["stopAsked"] === true ? { stopAsked: true } : {};
  return { ...(waiting ? { waiting } : {}), stopProven: attempt["stopProven"] === true, threadId: text(thread) ? thread : null, withdrawn: attempt["withdrawn"] === true, ...asked };
}

const attemptIdOf = (current: unknown): string | null => (isObject(current) && text(current["attemptId"]) ? current["attemptId"] : null);

/** The executor's report: what it says, or that it cannot be read. */
export interface Claim {
  readonly summary: string | null;
  readonly corrupt: boolean;
}

/** The thread of a returned attempt that is still not stopped (D1212). */
export interface PreviousThread {
  readonly threadId: string;
  /** The host refused its stop. */
  readonly refused: boolean;
  /** Its stop has taken longer than an ordinary one does. */
  readonly overdue: boolean;
}

export interface TaskSeen extends Pick<StepFacts, "phase" | "hasCriteria" | "assignment" | "check" | "reviewConfirmed" | "attempt" | "attention" | "previousWorking" | "stopAsked"> {
  /** Absent: there is none. */
  readonly previousThread?: PreviousThread;
  readonly report: CheckReport | null;
  /** The number of the last run of the current attempt; null: there is none or the source does not say. */
  readonly runNo: number | null;
  /** The newest report of the executor of the current attempt; null: it has made none. */
  readonly claim: Claim | null;
  /** Without a report of the current attempt — the newest of an earlier one (T1564); absent: there is none. */
  readonly previousClaim?: Claim;
  /** The current attempt, to name it in a stop; null: there is none. */
  readonly attemptId: string | null;
  /** The host refused the stop of the current attempt and it was not asked again (D1047). */
  readonly stopRefused: boolean;
  /** The stop of the current attempt is confirmed by the host; without it «stopped» is not «stopped by BB». */
  readonly stopProven: boolean;
  /** The thread of the current attempt: the owner stops it in BB when the stop is not confirmed. */
  readonly threadId: string | null;
  readonly waiting?: WaitingRequest;
  /** The launch was withdrawn by the owner before it was sent: not a failure. */
  readonly withdrawn: boolean;
  /** Accepted without an automatic check (D1184). */
  readonly acceptedUnchecked: boolean;
  readonly target: StepTarget;
  readonly title: string;
  /** Why the task is blocked; absent: it is not, or the answer does not say. */
  readonly blockReason?: string;
  /** null: the source of the states is not connected — nothing is claimed about them (D741). */
  readonly criteria: readonly CriterionRow[] | null;
}

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value !== "";

function targetOf(task: unknown): { target: StepTarget; title: string; phase: string } | null {
  if (!isObject(task)) return null;
  const { id, title, phase, rev, projectId, campaignId, shownMark } = task;
  if (!text(id) || typeof title !== "string" || !text(phase) || !Number.isInteger(rev) || !text(projectId) || !text(campaignId)) return null;
  return { target: { id, rev: rev as number, projectId, campaignId, ...(text(shownMark) ? { shownMark } : {}) }, title, phase };
}

const blockOf = (task: unknown): Pick<TaskSeen, "blockReason"> =>
  isObject(task) && text(task["blockReason"]) ? { blockReason: task["blockReason"] } : {};

/** The states of the mandatory criteria by the last run of the current attempt; `undefined`: not the shape of the port. */
function rowsOf(state: Fields, listed: readonly unknown[]): readonly CriterionRow[] | undefined {
  const { complete, criteria } = state;
  if (typeof complete !== "boolean" || !Array.isArray(criteria)) return undefined;
  // A row that cannot be read is not dropped: the rest would look like the whole list.
  if (!criteria.every(isRow)) return undefined;
  const texts = new Map(listed.filter(isObject).map((row) => [row["id"], row["text"]]));
  return criteria.map(({ criterionId, passed }) => {
    const own = texts.get(criterionId);
    const known: CriterionState = passed ? "passed" : "failed";
    return { id: criterionId, text: typeof own === "string" ? own : "", state: complete ? known : "unchecked" };
  });
}

const isRow = (row: unknown): row is { readonly criterionId: string; readonly passed: boolean } =>
  isObject(row) && text(row["criterionId"]) && typeof row["passed"] === "boolean";

/** By the last run of the current attempt; without the source of the states — by the current check of the task. */
function checkOf(state: unknown, rows: TaskSeen["criteria"], currentCheck: unknown): StepFacts["check"] {
  if (!isObject(state)) return isObject(currentCheck) ? "done" : "none";
  if (state["runNo"] === null) return "none";
  return state["complete"] === true && rows!.every((row) => row.state === "passed") ? "done" : "unsuccessful";
}

/** An answer that does not say names no previous thread. */
const previousOf = (value: unknown): Pick<TaskSeen, "previousThread" | "previousWorking"> =>
  isObject(value) && text(value["threadId"])
    ? { previousThread: { threadId: value["threadId"], refused: value["refused"] === true, overdue: value["overdue"] === true }, previousWorking: true }
    : {};

const orNull = (value: unknown): string | null => (text(value) ? value : null);

function reportOf(run: unknown): CheckReport | null {
  if (!isObject(run)) return null;
  const { runNo, complete, items } = run;
  if (!Number.isInteger(runNo) || typeof complete !== "boolean" || !Array.isArray(items)) return null;
  return {
    runNo: runNo as number, complete,
    items: items.filter(isObject).filter((item) => item["result"] !== "pass").map((item) => ({
      criterionId: String(item["criterionId"]), command: orNull(item["command"]), reason: orNull(item["reason"]),
    })),
  };
}

/** `undefined`: not the shape of an assignment. */
function assignmentOf(assignment: unknown): TaskSeen["assignment"] | undefined {
  if (assignment === null) return null;
  if (!isObject(assignment)) return undefined;
  return { hostId: text(assignment["hostId"]) ? assignment["hostId"] : null };
}

/** The number of mandatory criteria; `undefined`: the answer does not say. */
function mandatoryOf(totals: unknown): number | undefined {
  const criteria = isObject(totals) ? totals["criteria"] : undefined;
  const count = isObject(criteria) ? criteria["mandatory"] : undefined;
  return typeof count === "number" ? count : undefined;
}

/** `rows` null: the source is not connected; `undefined`: not the shape of the port, or fewer rows than are mandatory. */
function stated(criteriaState: unknown, listed: readonly unknown[], mandatory: number): TaskSeen["criteria"] | undefined {
  if (!isObject(criteriaState)) return null;
  const rows = rowsOf(criteriaState, listed);
  return rows === undefined || rows.length < mandatory ? undefined : rows;
}

export function waitingOf(value: unknown): WaitingRequest | undefined {
  if (!isObject(value)) return undefined;
  const { count, kind, subject, reason } = value;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return undefined;
  if (kind !== "approval" && kind !== "question" && kind !== "form") return undefined;
  const known = subject === "command" || subject === "file_change" || subject === "permission" || subject === "plan" || subject === "tool";
  return { kind, count, ...(known ? { subject } : {}), ...(text(reason) ? { reason: reason.slice(0, 200) } : {}) };
}

function attentionOf(current: unknown): Pick<StepFacts, "attention"> {
  const attention = isObject(current) ? current["attention"] : undefined;
  return attention === "silent" || attention === "failed" ? { attention } : {};
}

const attemptOf = (current: unknown): string | null => (isObject(current) && text(current["executionState"]) ? current["executionState"] : null);

const runOf = (state: unknown): number | null => (isObject(state) && Number.isInteger(state["runNo"]) ? (state["runNo"] as number) : null);

const claimOf = (report: Fields): Claim => ({ summary: orNull(report["summary"]), corrupt: report["corrupt"] === true });

/** A report of an earlier attempt is never taken for the current one's: it is told apart, and only without the latter. */
function claimsOf(reports: unknown): Pick<TaskSeen, "claim" | "previousClaim"> {
  const rows = Array.isArray(reports) ? reports.filter(isObject) : [];
  const own = rows.find((report) => report["previousAttempt"] !== true);
  if (own !== undefined) return { claim: claimOf(own) };
  return { claim: null, ...(rows[0] === undefined ? {} : { previousClaim: claimOf(rows[0]) }) };
}

/** The newest record of the acceptance, the first of the list, says whether there was a check behind it. */
function uncheckedOf(acceptance: unknown): boolean {
  const newest: unknown = Array.isArray(acceptance) ? acceptance[0] : undefined;
  return isObject(newest) && newest["withoutCheck"] === true;
}

export function taskSeen(details: unknown): TaskSeen | null {
  if (!isObject(details)) return null;
  const { criteria, totals, criteriaState, currentCheck, reviewComplete } = details;
  const head = targetOf(details["task"]);
  const counted = mandatoryOf(totals);
  const assignment = assignmentOf(details["assignment"]);
  if (head === null || !Array.isArray(criteria) || counted === undefined || assignment === undefined) return null;
  const rows = stated(criteriaState, criteria, counted);
  if (rows === undefined) return null;
  return {
    ...head,
    ...blockOf(details["task"]),
    hasCriteria: counted > 0,
    assignment,
    check: checkOf(criteriaState, rows, currentCheck),
    report: reportOf(details["checkRun"]),
    attempt: attemptOf(details["currentAttempt"]),
    ...attentionOf(details["currentAttempt"]),
    attemptId: attemptIdOf(details["currentAttempt"]),
    stopRefused: details["stopRefused"] === true,
    ...stoppedOf(details["currentAttempt"]),
    runNo: runOf(criteriaState),
    ...claimsOf(details["reports"]),
    ...previousOf(details["previousThread"]),
    acceptedUnchecked: uncheckedOf(details["acceptance"]),
    reviewConfirmed: typeof reviewComplete === "boolean" ? reviewComplete : null,
    criteria: rows,
  };
}

/** Held unless the diagnostics says it is not: what is not read is not taken for released (D1123). */
export function launchesHeld(diagnostics: unknown): boolean {
  const hold = isObject(diagnostics) ? diagnostics["hold"] : undefined;
  return !isObject(hold) || hold["held"] !== false;
}

/**
 * The owner is set up and his operations are open: otherwise there is no button of a step. `unasked` — the server asks no
 * confirmation (D1181), so there is nothing to set up.
 */
export function ownerReadyOf(diagnostics: unknown, unasked = false): boolean {
  if (!isObject(diagnostics) || diagnostics["ownerProofEnabled"] !== true) return false;
  if (unasked) return true;
  const owner = diagnostics["owner"];
  return isObject(owner) && owner["state"] === "configured";
}

/** The reason beside the button on review: a criterion that did not pass or was not checked; null — none to name. */
export function criteriaReason(rows: TaskSeen["criteria"]): "failed" | "unchecked" | "unconnected" | null {
  if (rows === null) return "unconnected";
  if (rows.some((row) => row.state === "unchecked")) return "unchecked";
  return rows.some((row) => row.state === "failed") ? "failed" : null;
}
