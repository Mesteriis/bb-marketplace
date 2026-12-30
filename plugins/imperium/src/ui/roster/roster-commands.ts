// The four commands of the roster screen (P4-15): what is on its way and how it ended. Kept per port, above the
// components, so a remount neither sends twice nor forgets the command id (D897, D908, D914).
import { newCommandId } from "../command-id.ts";
import type { RosterAnswer, RosterPort } from "../ports.ts";

export type Refusal = Extract<RosterAnswer, { ok: false }>;

/** `body` is what was sent: a confirmation is shown from it and checked against what is read now. */
export type Outcome =
  | { readonly kind: "sending" | "unconfirmed" | "cancelled"; readonly body: unknown }
  | { readonly kind: "saved"; readonly body: unknown; readonly id: string }
  | { readonly kind: "refused"; readonly body: unknown; readonly refusal: Refusal };

export interface RosterState {
  readonly outcomes: ReadonlyMap<string, Outcome>;
  /** Answers so far: each asks for a new read. */
  readonly answered: number;
}

export interface RosterCommands {
  readonly state: () => RosterState;
  readonly subscribe: (listener: () => void) => () => void;
  /** One command per slot at a time. The same body keeps its id until the server has settled it. */
  readonly send: <B>(slot: string, body: B, run: (body: B, commandId: string) => Promise<RosterAnswer>) => void;
  /** Drops what is said about a slot; a command on its way stays. */
  readonly forget: (slot: string) => void;
}

const isAnswer = (reply: unknown): reply is RosterAnswer => {
  const answer = reply as { ok?: unknown; code?: unknown } | null | undefined;
  return answer?.ok === true || (answer?.ok === false && typeof answer.code === "string");
};

function outcomeOf(reply: unknown, body: unknown): Outcome {
  if (!isAnswer(reply) || (!reply.ok && reply.code === "unknown")) return { kind: "unconfirmed", body };
  if (reply.ok) return { kind: "saved", body, id: reply.id };
  return reply.code === "cancelled" ? { kind: "cancelled", body } : { kind: "refused", body, refusal: reply };
}

/** The server keeps a success and a final refusal under the id: another attempt needs a new one. */
const spent = (reply: unknown): boolean => isAnswer(reply) && (reply.ok || (reply.retryable === false && reply.code !== "unknown"));

function createCommands(): RosterCommands {
  let state: RosterState = { outcomes: new Map(), answered: 0 };
  const listeners = new Set<() => void>();
  const ids = new Map<string, string>();
  const set = (next: RosterState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const put = (slot: string, outcome: Outcome, answered = state.answered): void => set({ outcomes: new Map(state.outcomes).set(slot, outcome), answered });
  const busy = (slot: string): boolean => state.outcomes.get(slot)?.kind === "sending";
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send(slot, body, run) {
      if (busy(slot)) return;
      const print = JSON.stringify([slot, body]);
      const commandId = ids.get(print) ?? newCommandId();
      ids.set(print, commandId);
      put(slot, { kind: "sending", body });
      const settle = (reply: unknown): void => {
        if (spent(reply)) ids.delete(print);
        put(slot, outcomeOf(reply, body), state.answered + 1);
      };
      // Called at once; a throw of the port is a lost reply like a rejected promise.
      new Promise<unknown>((resolve) => resolve(run(body, commandId))).then(settle, () => settle(undefined));
    },
    forget(slot) {
      if (busy(slot) || !state.outcomes.has(slot)) return;
      const outcomes = new Map(state.outcomes);
      outcomes.delete(slot);
      set({ ...state, outcomes });
    },
  };
}

const ledgers = new WeakMap<RosterPort, RosterCommands>();

export function rosterCommandsOf(port: RosterPort): RosterCommands {
  let commands = ledgers.get(port);
  if (commands === undefined) ledgers.set(port, (commands = createCommands()));
  return commands;
}
