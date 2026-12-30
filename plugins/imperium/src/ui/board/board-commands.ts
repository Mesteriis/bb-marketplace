// Команды карточки (P4-05): что в пути, чем кончилось и что об этом сказано. Живёт над доской — по порту действий, а не
// в компоненте: уход на другую вкладку и обратно или новое монтирование не открывают отправленную команду заново.
import { isStoredResult } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";
import type { BoardActionsPort, BoardCommand, BoardSnapshot, BoardTask, ConnectionInfo } from "../ports.ts";
import { answerMove, held, loseMove, seeSnapshot, startMove, type Apply, type Move } from "./optimistic-move.ts";

/** Ids are non-empty text of the server; a creation has none. */
export const CREATE = "\u0000create";

/** A key of the ledger that stands for a creation: the command's own, or a message about one. */
export const isCreation = (key: string): boolean => key.startsWith(CREATE);

/** Each creation is told apart by where and what was typed: the same title in another campaign is another one. */
export const creationKey = ({ scope, payload }: Draft): string => `${CREATE}${JSON.stringify([scope, payload])}`;

/** A command as a form or a move makes it: the id is given here. */
export type Draft = Omit<BoardCommand, "commandId">;

/** One clock for commands and reads: a snapshot says something of a command when it was asked for after it. */
let clock = 0;
export const stamp = (): number => ++clock;

/** The same request to the server: it answers it once per id (ADR-0006 §1). */
const printOf = ({ name, scope, expectedRev, payload }: Draft): string => JSON.stringify([name, scope, expectedRev ?? null, payload]);
/** The same wish of the user, whatever revision it was made against. */
const sameWish = (a: Draft, b: Draft): boolean => a.name === b.name && JSON.stringify(a.payload) === JSON.stringify(b.payload);

export interface Tracked extends Move {
  readonly command: BoardCommand;
  /** Sent or last answered at this moment: an older read says nothing of it. */
  readonly after: number;
  readonly reconnects: number;
}

export interface Ledger {
  readonly moves: ReadonlyMap<string, Tracked>;
  /**
   * What did not succeed, per card; it stays until closed, until the same wish succeeds, or — for a move — until
   * another move of the card does. A creation has no card: one that did not succeed is kept by where and what was typed.
   */
  readonly problems: ReadonlyMap<string, Tracked>;
  /** The key whose success or acceptance was told last. */
  readonly last: string | null;
  /** The link was lost when the last command was to go. */
  readonly offline: boolean;
  /** Open windows of a new task: they tell of their creations themselves. */
  readonly creating: number;
  /** Conflicts so far: each asks for a new snapshot. */
  readonly conflicts: number;
}

export interface Request {
  readonly key: string;
  readonly command: Draft;
  /** The row the command starts from; `null` for a creation. */
  readonly row: BoardTask | null;
  readonly apply?: Apply;
  readonly link: ConnectionInfo | null;
  readonly reconnects: number;
}

/**
 * Nothing more goes for a task while its command is on its way or not yet shown by the board. An unknown outcome
 * blocks nothing: the same values go again under the same id.
 */
export const blocks = (move: Tracked | undefined): boolean =>
  move !== undefined && held(move) && move.verdict !== "unconfirmed" && (move.verdict !== "done" || move.command.name !== "task.create");

export interface BoardCommands {
  readonly state: () => Ledger;
  readonly subscribe: (listener: () => void) => () => void;
  /** The command as sent; null: not sent, because one is on its way or the link is lost. */
  readonly send: (request: Request) => BoardCommand | null;
  /** A snapshot of the board that was asked for at `readAt`. */
  readonly see: (data: BoardSnapshot, readAt: number, reconnects: number) => void;
  /** A window of a new task is open until the returned function is called. */
  readonly showCreation: () => () => void;
  /** The window that sent a creation has told its refusal: the board need not. */
  readonly heard: (command: BoardCommand) => void;
  /** Takes back what is said of one card; its overlay, if any, stays. */
  readonly close: (key: string) => void;
  /** Takes back what is said of no card in particular. */
  readonly hush: () => void;
}

const EMPTY: Ledger = { moves: new Map(), problems: new Map(), last: null, offline: false, creating: 0, conflicts: 0 };

/** The row of a task command in a snapshot; `null` for a creation. */
const rowOf = (data: BoardSnapshot, key: string): BoardTask | null | undefined =>
  key === CREATE ? null : data.tasks.find((task) => task.taskId === key);

/** The revision an accepted command named is in the row: that needs no order of requests. */
function proves(move: Tracked, row: BoardTask | null | undefined): boolean {
  const made = move.overlay.edits[0]?.newRev;
  return made !== undefined && row !== null && row !== undefined && row.rev >= made;
}

/** A command with the next snapshot applied, or itself when the snapshot says nothing of it. */
function looked(move: Tracked, key: string, data: BoardSnapshot, readAt: number, reconnects: number): Tracked {
  const row = rowOf(data, key);
  if (readAt <= move.after && !proves(move, row)) return move;
  const next = seeSnapshot(move, row, reconnects > move.reconnects);
  return next === move ? move : { ...move, ...next };
}

const FAILED: readonly Move["verdict"][] = ["refused", "conflict", "unconfirmed"];

const without = <K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> => new Map([...map].filter(([other]) => other !== key));

type Said = Pick<Ledger, "problems" | "last">;

/**
 * A creation that did not succeed is kept until it does; the window that sent it takes back a refusal it has shown.
 * A lost one changes only by an answer that settles it: a temporary refusal or silence leaves it lost.
 */
function toldOfCreation({ problems, last }: Ledger, move: Tracked): Said {
  const at = creationKey(move.command);
  if (move.verdict === "done" || move.verdict === "pending") {
    return problems.has(at) ? { problems: without(problems, at), last: CREATE } : { problems, last };
  }
  const lost = problems.get(at)?.verdict === "unconfirmed";
  if (lost && move.verdict === "refused" && move.error?.retryable !== false) return { problems, last };
  return { problems: new Map(problems).set(at, move), last };
}

/** A success answers the same wish; a move also answers an earlier move, whose words about the stage are then old. */
const answers = (success: BoardCommand, problem: BoardCommand): boolean =>
  sameWish(problem, success) || (problem.name === "task.transition" && success.name === "task.transition");

/** What the outcome of a command changes in what is said. */
function told(state: Ledger, key: string, move: Tracked): Said {
  if (key === CREATE) return toldOfCreation(state, move);
  const { problems, last } = state;
  if (FAILED.includes(move.verdict)) return { problems: new Map(problems).set(key, move), last: last === key ? null : last };
  const problem = problems.get(key);
  const answered = move.verdict === "done" && problem !== undefined && answers(move.command, problem.command);
  return { problems: answered ? without(problems, key) : problems, last: key };
}

/** What a snapshot changes in the ledger; null: nothing. */
function seenAll(state: Ledger, data: BoardSnapshot, readAt: number, reconnects: number): Partial<Ledger> | null {
  let { problems, last } = state;
  let changed = false;
  const moves = new Map([...state.moves].map(([key, move]) => {
    const next = looked(move, key, data, readAt, reconnects);
    changed ||= next !== move;
    // The reconnection took the answer away: that is told as any unknown outcome.
    if (move.verdict === "sending" && next.verdict === "unconfirmed") ({ problems, last } = told({ ...state, problems, last }, key, next));
    return [key, next] as const;
  }));
  return changed ? { moves, problems, last } : null;
}

/** What the answer to one command changes; null: it is not the command of its key any more, or changes nothing. */
function answeredBy(state: Ledger, key: string, sent: BoardCommand, answer: (move: Move) => Move): Partial<Ledger> | null {
  const move = state.moves.get(key)!;
  if (move.command !== sent) return null;
  const next = answer(move);
  if (next === move) return null;
  const settled = { ...move, ...next, after: stamp() };
  const conflicts = state.conflicts + (next.verdict === "conflict" ? 1 : 0);
  return { moves: new Map(state.moves).set(key, settled), conflicts, ...told(state, key, settled) };
}

/** A command that did not leave the panel has no outcome (D914): the card goes back to what was said of it before. */
function unsent(state: Ledger, key: string, sent: BoardCommand, before: Tracked | undefined): Partial<Ledger> | null {
  if (state.moves.get(key)?.command !== sent) return null;
  return { moves: before === undefined ? without(state.moves, key) : new Map(state.moves).set(key, before) };
}


function createCommands(port: BoardActionsPort | undefined): BoardCommands {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  /** Ids of the requests the server has not settled, as far as the board has learnt. */
  const ids = new Map<string, string>();
  const set = (patch: Partial<Ledger> | null): void => {
    if (patch === null) return;
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const settle = (key: string, sent: BoardCommand, reply: unknown): void => {
    const patch = answeredBy(state, key, sent, (current) => answerMove(current, reply));
    // An answer the board did not take (the snapshot had already decided) leaves the id: a repeat gets that answer.
    if (patch !== null && isStoredResult(reply) && commandIdSpent(reply)) ids.delete(printOf(sent));
    set(patch);
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send({ key, command: draft, row, apply = (task) => task, link, reconnects }) {
      if (port === undefined || blocks(state.moves.get(key))) return null;
      const move = startMove({ rev: row?.rev ?? 0, value: row }, apply, link);
      if (move === null) {
        set({ offline: true, last: null });
        return null;
      }
      const print = printOf(draft);
      const command: BoardCommand = { ...draft, commandId: ids.get(print) ?? newCommandId() };
      ids.set(print, command.commandId);
      const before = state.moves.get(key);
      const moves = new Map(state.moves).set(key, { ...move, command, after: stamp(), reconnects });
      set({ moves, offline: false, last: null });
      // Called at once; a throw of the port is a lost reply like a rejected promise.
      new Promise<unknown>((resolve) => resolve(port.submit(command))).then(
        (reply) => settle(key, command, reply),
        (error: unknown) => set(error instanceof NotSent ? unsent(state, key, command, before) : answeredBy(state, key, command, loseMove)),
      );
      return command;
    },
    see: (data, readAt, reconnects) => set(seenAll(state, data, readAt, reconnects)),
    showCreation() {
      set({ creating: state.creating + 1 });
      return () => set({ creating: state.creating - 1 });
    },
    heard(command) {
      const at = creationKey(command);
      if (state.problems.get(at)?.verdict === "refused") set({ problems: without(state.problems, at) });
    },
    close: (key) => set({ problems: without(state.problems, key) }),
    hush: () => set({ last: null, offline: false }),
  };
}

const ledgers = new WeakMap<BoardActionsPort, BoardCommands>();
/** With no port there is nothing to send. */
const NONE = createCommands(undefined);

export function commandsOf(port: BoardActionsPort | undefined): BoardCommands {
  if (port === undefined) return NONE;
  let commands = ledgers.get(port);
  if (commands === undefined) ledgers.set(port, (commands = createCommands(port)));
  return commands;
}
