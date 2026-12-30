// The protective commands on their way and how they ended (P4-14 (9)(в), (10)). Kept per port, above the components:
// a remount neither sends twice nor forgets the command id (D897, D908).
import type { Result, ResultError } from "../../core/application/result.ts";
import { isStoredResult } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";

export type SafetyOutcome =
  | { readonly kind: "sending" | "done" | "unconfirmed" | "notSent" }
  | { readonly kind: "refused"; readonly error: ResultError | undefined };

export interface SafetyState {
  readonly outcomes: ReadonlyMap<string, SafetyOutcome>;
  /** Answers so far: each asks for a new read. */
  readonly answered: number;
}

export interface SafetyCommands {
  readonly state: () => SafetyState;
  readonly subscribe: (listener: () => void) => () => void;
  /** One command per slot at a time; the same body keeps its id until the server has settled it. */
  readonly send: (slot: string, body: unknown, run: (commandId: string) => Promise<Result>) => void;
}

function outcomeOf(reply: unknown): SafetyOutcome {
  if (!isStoredResult(reply) || reply.status === "unknown" || reply.status === "accepted_pending") return { kind: "unconfirmed" };
  return reply.status === "ok" ? { kind: "done" } : { kind: "refused", error: reply.error };
}

function createCommands(): SafetyCommands {
  let state: SafetyState = { outcomes: new Map(), answered: 0 };
  const listeners = new Set<() => void>();
  const ids = new Map<string, string>();
  const put = (slot: string, outcome: SafetyOutcome, answered = state.answered): void => {
    state = { outcomes: new Map(state.outcomes).set(slot, outcome), answered };
    for (const listener of [...listeners]) listener();
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send(slot, body, run) {
      if (state.outcomes.get(slot)?.kind === "sending") return;
      const print = JSON.stringify([slot, body]);
      const commandId = ids.get(print) ?? newCommandId();
      ids.set(print, commandId);
      put(slot, { kind: "sending" });
      new Promise<unknown>((resolve) => resolve(run(commandId))).then(
        (reply) => {
          if (isStoredResult(reply) && commandIdSpent(reply)) ids.delete(print);
          put(slot, outcomeOf(reply), state.answered + 1);
        },
        (error: unknown) => put(slot, { kind: error instanceof NotSent ? "notSent" : "unconfirmed" }, state.answered + 1),
      );
    },
  };
}

const ledgers = new WeakMap<object, SafetyCommands>();

/** One ledger per port: the safety commands, and those of the own node in «Диагностика» (T1531). */
export function safetyCommandsOf(port: object): SafetyCommands {
  let commands = ledgers.get(port);
  if (commands === undefined) ledgers.set(port, (commands = createCommands()));
  return commands;
}
