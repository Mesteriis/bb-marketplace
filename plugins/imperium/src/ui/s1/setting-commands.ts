// The two settings commands of the header (P4-14): what is on its way and how it ended. Kept per port, above the
// component, so a remount neither sends twice nor forgets the command id (D897, D908; the pattern of P4-05).
import { isStoredResult, type Result, type ResultError } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";
import type { LaunchValues, S1Port, TeamView } from "../ports.ts";

export type SettingName = "team" | "launch";

export type SettingOutcome =
  | { readonly kind: "sending" | "checking" | "pending" | "unconfirmed" | "conflict" | "notSent" }
  /**
   * The server said ok to `sent`; `answer` is its number: only a read asked after it can confirm the values. Once a
   * read has confirmed them, a later change by someone else does not take «Сохранено» back.
   */
  | { readonly kind: "saved"; readonly sent: string; readonly answer: number; readonly confirmed?: true }
  | { readonly kind: "refused"; readonly error: ResultError | undefined };

/** The values of one setting as one string, so two states can be compared; lists in one order. */
function shapeOf(name: SettingName, values: unknown): string {
  if (name === "team") {
    const { executors, reviewers } = values as { executors: number | null; reviewers: number | null };
    return JSON.stringify([executors, reviewers]);
  }
  const { permissionMode, allowedProjects, attestedProviders } = values as LaunchValues;
  return JSON.stringify([permissionMode, [...allowedProjects].sort(), [...attestedProviders].sort()]);
}

const storedShape = (name: SettingName, team: TeamView): string =>
  shapeOf(name, name === "team" ? { executors: team.executors.limit, reviewers: team.reviewers.limit } : team.launch);

/** The last read of the team: what it shows, how many answers it was asked after, and whether the latest try failed. */
export interface TeamRead {
  readonly team: TeamView | undefined;
  readonly after: number;
  readonly failed: boolean;
}

/** «Сохранено» is said only for values a read asked after the answer shows (D979). */
export function confirmedBy(name: SettingName, outcome: SettingOutcome | undefined, { team, after, failed }: TeamRead): SettingOutcome | undefined {
  if (outcome?.kind !== "saved" || outcome.confirmed) return outcome;
  if (team !== undefined && after >= outcome.answer) return storedShape(name, team) === outcome.sent ? outcome : { kind: "unconfirmed" };
  return { kind: failed ? "unconfirmed" : "checking" };
}

export interface Settled {
  readonly outcomes: Readonly<Partial<Record<SettingName, SettingOutcome>>>;
  /** Answers so far: each asks for a new read. */
  readonly answered: number;
  /** The limits the server named in the last conflict. */
  readonly conflict: ResultError["params"] | null;
}

export interface SettingCommands {
  readonly state: () => Settled;
  readonly subscribe: (listener: () => void) => () => void;
  /** Sends one command per name at a time; `body` identifies the request, `conflict` is the code of «changed elsewhere». */
  readonly send: (name: SettingName, body: { readonly expected: unknown }, conflict: string, run: (commandId: string) => Promise<Result>) => void;
  /**
   * What an accepted read showed, `after` as in `TeamRead`: a kept id whose command expected another state is
   * forgotten, and the values a saved command asked for are confirmed.
   */
  readonly observe: (team: TeamView, after: number) => void;
}

interface Sent {
  readonly print: string;
  readonly commandId: string;
  /** The state the command was made from, and the state it asks for. */
  readonly expected: string;
  readonly wanted: string;
}

function outcomeOf(reply: unknown, conflict: string, sent: Sent, answer: number): SettingOutcome {
  if (!isStoredResult(reply) || reply.status === "unknown") return { kind: "unconfirmed" };
  if (reply.status === "ok") return { kind: "saved", sent: sent.wanted, answer };
  if (reply.status === "accepted_pending") return { kind: "pending" };
  return reply.error?.code === conflict ? { kind: "conflict" } : { kind: "refused", error: reply.error };
}

/**
 * The id of the last request of each setting, while the server has not settled it (D897, D908, D979): it goes again
 * only with the same body and only while the state it was made from is still what is read.
 */
function requestIds() {
  const kept = new Map<SettingName, Sent>();
  return {
    requestOf(name: SettingName, body: { readonly expected: unknown }): Sent {
      const print = JSON.stringify(body);
      const before = kept.get(name);
      const commandId = before?.print === print ? before.commandId : newCommandId();
      const sent = { print, commandId, expected: shapeOf(name, body.expected), wanted: shapeOf(name, body) };
      kept.set(name, sent);
      return sent;
    },
    settled(name: SettingName, reply: unknown): void {
      if (isStoredResult(reply) && commandIdSpent(reply)) kept.delete(name);
    },
    observe(team: TeamView): void {
      for (const [name, sent] of kept) if (storedShape(name, team) !== sent.expected) kept.delete(name);
    },
  };
}

function createCommands(): SettingCommands {
  let state: Settled = { outcomes: {}, answered: 0, conflict: null };
  const listeners = new Set<() => void>();
  const ids = requestIds();
  const set = (patch: Partial<Settled>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const settle = (name: SettingName, sent: Sent, conflict: string, reply: unknown): void => {
    ids.settled(name, reply);
    answeredAll += 1;
    const answered = state.answered + 1;
    const outcome = outcomeOf(reply, conflict, sent, answered);
    set({
      outcomes: { ...state.outcomes, [name]: outcome },
      answered,
      conflict: outcome.kind === "conflict" && isStoredResult(reply) ? (reply.error?.params ?? null) : null,
    });
    for (const listener of [...watching]) listener();
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    observe(team, after) {
      ids.observe(team);
      for (const name of ["team", "launch"] as const) {
        const outcome = state.outcomes[name];
        if (outcome?.kind !== "saved" || outcome.confirmed || after < outcome.answer || storedShape(name, team) !== outcome.sent) continue;
        set({ outcomes: { ...state.outcomes, [name]: { ...outcome, confirmed: true } } });
      }
    },
    send(name, body, conflict, run) {
      if (state.outcomes[name]?.kind === "sending") return;
      const sent = ids.requestOf(name, body);
      set({ outcomes: { ...state.outcomes, [name]: { kind: "sending" } }, conflict: null });
      // Called at once; a throw of the port is a lost reply like a rejected promise.
      new Promise<unknown>((resolve) => resolve(run(sent.commandId))).then(
        (reply) => settle(name, sent, conflict, reply),
        (error: unknown) => {
          // A command that did not leave the panel is not a lost reply: nothing is unconfirmed about it.
          if (error instanceof NotSent) set({ outcomes: { ...state.outcomes, [name]: { kind: "notSent" } } });
          else settle(name, sent, conflict, undefined);
        },
      );
    },
  };
}

let answeredAll = 0;
const watching = new Set<() => void>();

/** Answers to the commands of the header so far: what they change — the admission, the owner — is read again. */
export const settingsAnswered = {
  count: (): number => answeredAll,
  subscribe(listener: () => void): () => void {
    watching.add(listener);
    return () => void watching.delete(listener);
  },
};

const ledgers = new WeakMap<S1Port, SettingCommands>();

export function settingsOf(port: S1Port): SettingCommands {
  let commands = ledgers.get(port);
  if (commands === undefined) ledgers.set(port, (commands = createCommands()));
  return commands;
}
