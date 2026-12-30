// What the button of a step is chosen from: the reads of one task and of the owner (P4-14).
import { useSyncExternalStore } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { NewerRevision, StepPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import type { LaunchGate } from "./launch-verdict.ts";
import { settingsAnswered } from "./setting-commands.ts";
import { stepsOf, type StepCommands, type StepOutcome, type StepState } from "./step-commands.ts";
import { canStop, stepOf, type Step } from "./step-table.ts";
import { launchesHeld, ownerReadyOf, taskSeen, type TaskSeen } from "./task-facts.ts";

/** A command of the header may change the owner state and the admission: both are read again after its answer. */
const useHeaderAnswers = (): number => useSyncExternalStore(settingsAnswered.subscribe, settingsAnswered.count, settingsAnswered.count);

export interface OwnerRead {
  /** The owner is set up and his operations are open; not read yet or not readable is «no». */
  readonly ready: boolean;
  /** The effects are held or this is not read: from the same diagnostics (D1123). */
  readonly held: boolean;
  readonly failed: boolean;
  readonly reload: () => void;
}

export function useOwnerReady(port: StepPort | undefined, key: string): OwnerRead {
  const header = useHeaderAnswers();
  const unasked = useConfirmFree();
  const read = useRead(port === undefined ? undefined : () => port.diagnostics(), `${key}:${header}`, "owner");
  return { ready: !read.failed && ownerReadyOf(read.data, unasked), held: read.failed || launchesHeld(read.data), failed: read.failed, reload: read.load };
}

export interface StepReading {
  /** undefined: not read — yet, or at all (`failed`). */
  readonly seen: TaskSeen | undefined;
  readonly step: Step;
  /** «Остановить попытку» may be pressed (D1047). */
  readonly stoppable: boolean;
  readonly outcome: StepOutcome | undefined;
  /** What is shown now: the button, the attempt and its state. «Sent» lives only while this stays. */
  readonly screen: string;
  /** A command of the task is on its way or its outcome is not read back yet: the button takes no press. */
  readonly busy: boolean;
  readonly failed: boolean;
  readonly reload: () => void;
}

function newerOf(value: unknown): NewerRevision | undefined {
  const { revisionId, nodeId, hostId, canReassign } = (value ?? {}) as { revisionId?: unknown; nodeId?: unknown; hostId?: unknown; canReassign?: unknown };
  if (typeof revisionId !== "string" || typeof nodeId !== "string" || typeof canReassign !== "boolean") return undefined;
  return { revisionId, nodeId, ...(typeof hostId === "string" ? { hostId } : {}), canReassign };
}

/** The admission comes from outside: what is not its shape is «not connected». */
export function gateOf(value: unknown): LaunchGate {
  const { allowed, reason, provider, profileId, newer: offered } = (value ?? {}) as Record<string, unknown>;
  if (typeof allowed !== "boolean") return null;
  const newer = newerOf(offered);
  return {
    allowed, reason: typeof reason === "string" ? reason : null,
    ...(typeof provider === "string" ? { provider } : {}), ...(typeof profileId === "string" ? { profileId } : {}),
    ...(newer === undefined ? {} : { newer }),
  };
}

/** The admission of the launch says something only of a task that may be started. */
const STARTABLE: ReadonlySet<string> = new Set(["ready", "work"]);

/** The reads of one task; `after` — how many answers had come when they were asked. */
async function readTask(port: StepPort, commands: StepCommands, taskId: string) {
  const after = commands.state().answers.get(taskId) ?? 0;
  const seen = taskSeen(await port.task(taskId));
  if (seen === null || seen.target.id !== taskId) throw new Error("task_shape");
  commands.see(taskId, seen.target.rev);
  return { seen, gate: STARTABLE.has(seen.phase) ? gateOf(await port.launchGate(taskId)) : null, after };
}

type TaskRead = Awaited<ReturnType<typeof readTask>>;

/** The row of the table; after an acceptance that said the run of this revision is of no use — a new check. */
function stepFor(data: TaskRead | undefined, { ready: ownerReady, held }: OwnerRead, recheck: StepState["recheck"]): Step {
  if (data === undefined) return { kind: "none" };
  const table = stepOf({ ...data.seen, ownerReady, held, launchGate: data.gate });
  const stale = data.seen.phase === "review" && recheck.get(data.seen.target.id) === data.seen.target.rev;
  return stale && table.kind === "button" ? { kind: "button", id: "recheck" } : table;
}

function screenOf(step: Step, seen: TaskSeen | undefined): string {
  if (seen === undefined) return "";
  const { phase, attemptId, attempt, stopRefused, stopProven, stopAsked, threadId, check, reviewConfirmed, previousThread } = seen;
  return JSON.stringify([step, phase, seen.target.rev, attemptId, attempt, stopRefused, stopProven, stopAsked, threadId !== null, check, reviewConfirmed, previousThread]);
}

/** A command on its way, or an answer the shown data was asked before. */
function busyOf(data: TaskRead | undefined, outcome: StepOutcome | undefined, answered: number): boolean {
  return outcome?.kind === "sending" || (data !== undefined && data.after < answered);
}

/** `taskId` null: nothing to read. `key` — what else makes a new read. */
export function useStepRead(port: StepPort | undefined, taskId: string | null, key: string, owner: OwnerRead): StepReading {
  const commands = stepsOf(port);
  const state = useSyncExternalStore(commands.subscribe, commands.state, commands.state);
  const header = useHeaderAnswers();
  const id = taskId ?? "";
  const answered = state.answers.get(id) ?? 0;
  const read = useRead(
    port === undefined || taskId === null ? undefined : () => readTask(port, commands, taskId),
    `${key}:${answered}:${header}`,
    id,
  );
  const { data } = read;
  const outcome = state.outcomes.get(id);
  const step = stepFor(data, owner, state.recheck);
  return {
    seen: data?.seen,
    step,
    screen: screenOf(step, data?.seen),
    stoppable: data !== undefined && canStop({ ...data.seen, ownerReady: owner.ready, held: owner.held, launchGate: data.gate }, data.seen.stopRefused),
    outcome,
    busy: busyOf(data, outcome, answered),
    failed: read.failed,
    reload: read.load,
  };
}
