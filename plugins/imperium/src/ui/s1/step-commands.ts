// The commands of the buttons of steps (P4-14): what is on its way and how it ended, per task. Kept per port, above the
// card and the panel, so both see one command and a remount neither sends it twice nor forgets its id (D897, D914; the
// pattern of P4-05).
import { isStoredResult, type ResultError } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import type { Recheck, Sent } from "../owner/command-sender.ts";
import type { StepPort } from "../ports.ts";
import type { StepDraft } from "./step-table.ts";

/** Why a command never left the panel (P4-01c). */
export type NotSentReason = Extract<Sent, { kind: "not_sent" }>["reason"];

/** `phase` and `screen` — what was shown when the command was pressed; `draft` — the request as one string. */
export type StepOutcome = { readonly phase: string; readonly screen: string; readonly draft: string; readonly command: StepDraft["name"] } & (
  | { readonly kind: "sending" | "sent" | "pending" | "conflict" | "unconfirmed" }
  | { readonly kind: "notSent"; readonly reason: NotSentReason }
  | { readonly kind: "refused"; readonly error: ResultError | undefined }
);

export interface StepState {
  readonly outcomes: ReadonlyMap<string, StepOutcome>;
  /** Answers per task, lost ones too: a read asked before the last one is stale. */
  readonly answers: ReadonlyMap<string, number>;
  /** All answers: each asks the board for a new read. */
  readonly answered: number;
  /** Tasks whose acceptance said the last check is of no use: the revision it was refused at. */
  readonly recheck: ReadonlyMap<string, number>;
}

/** What was typed into the form of a criterion: kept until the server takes it. */
export interface CriterionValues {
  readonly text: string;
  readonly path: string;
  readonly kind: string;
  readonly value: string;
}

export interface StepCommands {
  readonly state: () => StepState;
  readonly subscribe: (listener: () => void) => () => void;
  /** One command per task at a time; `phase` — of the task it is sent from; `guarded` — see `SubmitOptions`. */
  readonly send: (draft: StepDraft, phase: string, screen: string, guarded?: boolean, recheck?: Recheck) => void;
  /** The revision a read has just shown: the sender compares it before it sends. */
  readonly see: (taskId: string, rev: number) => void;
  readonly criteria: Map<string, CriterionValues>;
}

/** After these refusals only a new check helps (D1000, D1042). */
const RECHECK: ReadonlySet<string> = new Set(["acceptance_candidate_changed", "acceptance_requires_evidence"]);

type Told =
  | { readonly kind: "sent" | "pending" | "conflict" | "unconfirmed" }
  | { readonly kind: "notSent"; readonly reason: NotSentReason }
  | { readonly kind: "refused"; readonly error: ResultError | undefined };

function answerOf(reply: unknown): Told {
  if (!isStoredResult(reply) || reply.status === "unknown") return { kind: "unconfirmed" };
  if (reply.status === "ok") return { kind: "sent" };
  if (reply.status === "accepted_pending") return { kind: "pending" };
  return reply.error?.code === "rev_conflict" ? { kind: "conflict" } : { kind: "refused", error: reply.error };
}

/** The port is not trusted to keep its type: what is neither of its two shapes confirms nothing. */
function told(sent: unknown): Told {
  const { kind, reason, result } = (sent ?? {}) as { kind?: unknown; reason?: unknown; result?: unknown };
  return kind === "not_sent" ? { kind: "notSent", reason: reason as NotSentReason } : answerOf(kind === "answer" ? result : undefined);
}

function createCommands(port: StepPort | undefined): StepCommands {
  let state: StepState = { outcomes: new Map(), answers: new Map(), answered: 0, recheck: new Map() };
  const listeners = new Set<() => void>();
  const ids = new Map<string, string>();
  const revs = new Map<string, number>();
  const criteria = new Map<string, CriterionValues>();
  const set = (patch: Partial<StepState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  /** The task is to be read again. */
  const stale = (taskId: string): Partial<StepState> => ({
    answers: new Map(state.answers).set(taskId, (state.answers.get(taskId) ?? 0) + 1),
    answered: state.answered + 1,
  });
  const settle = (draft: StepDraft, phase: string, screen: string, print: string, sent: unknown): void => {
    const taskId = draft.scope.task;
    const reply = (sent as { result?: unknown } | undefined)?.result;
    if (isStoredResult(reply) && commandIdSpent(reply)) ids.delete(print);
    const outcome = told(sent);
    if (draft.name === "criteria.modify" && (outcome.kind === "sent" || outcome.kind === "pending")) criteria.delete(taskId);
    const rechecks = outcome.kind === "refused" && RECHECK.has(outcome.error?.code ?? "");
    set({
      outcomes: new Map(state.outcomes).set(taskId, { ...outcome, phase, screen, draft: print, command: draft.name }),
      ...stale(taskId),
      // A new run raises the revision, so the mark stops applying by itself.
      ...(rechecks ? { recheck: new Map(state.recheck).set(taskId, draft.expectedRev) } : {}),
    });
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send(draft, phase, screen, guarded = false, recheck) {
      const taskId = draft.scope.task;
      if (port === undefined || state.outcomes.get(taskId)?.kind === "sending") return;
      const print = JSON.stringify(draft);
      const commandId = ids.get(print) ?? newCommandId();
      ids.set(print, commandId);
      set({ outcomes: new Map(state.outcomes).set(taskId, { kind: "sending", phase, screen, draft: print, command: draft.name }) });
      const options = { current: () => revs.get(taskId) ?? draft.expectedRev, reload: () => set(stale(taskId)), ...(guarded ? { guarded } : {}), ...(recheck ? { recheck } : {}) };
      // Called at once; a throw of the port is a lost reply like a rejected promise.
      new Promise<unknown>((resolve) => resolve(port.submit({ commandId, ...draft }, options))).then(
        (sent) => settle(draft, phase, screen, print, sent),
        () => settle(draft, phase, screen, print, undefined),
      );
    },
    see: (taskId, rev) => void revs.set(taskId, rev),
    criteria,
  };
}

const ledgers = new WeakMap<StepPort, StepCommands>();
/** With no port there is nothing to send. */
const NONE = createCommands(undefined);

export function stepsOf(port: StepPort | undefined): StepCommands {
  if (port === undefined) return NONE;
  let commands = ledgers.get(port);
  if (commands === undefined) ledgers.set(port, (commands = createCommands(port)));
  return commands;
}
