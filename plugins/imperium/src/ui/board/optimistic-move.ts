// Наложение одной команды карточки поверх снимка доски (P4-05): что ответил порт и что решает следующий снимок.
// Само наложение — из P4-02 (`state/optimistic.ts`); здесь только правила карточки. Чистые функции.
import { isStoredResult, type Result, type ResultError } from "../../core/application/result.ts";
import type { BoardTask, ConnectionInfo } from "../ports.ts";
import { applySnapshot, beginEdit, createOptimistic, settleEdit, type OptimisticState, type Snapshot } from "../state/optimistic.ts";

export type Verdict = "sending" | "done" | "pending" | "refused" | "conflict" | "unconfirmed";

/** `null` value: a creation, which has no row yet. */
export interface Move {
  readonly overlay: OptimisticState<BoardTask | null>;
  readonly verdict: Verdict;
  readonly error?: ResultError | undefined;
}

export type Apply = (task: BoardTask | null) => BoardTask | null;

const EDIT = "command";

/** D872: with nothing known about the link a command may go; only a lost one stops it. */
const UNKNOWN_LINK: ConnectionInfo = { state: "stale", lastConfirmedAt: null };

export function startMove(base: Snapshot<BoardTask | null>, apply: Apply, link: ConnectionInfo | null): Move | null {
  const overlay = beginEdit(createOptimistic(base), { id: EDIT, apply }, link ?? UNKNOWN_LINK);
  return overlay === null ? null : { overlay, verdict: "sending" };
}

/** The command still has its mark on the board. */
export const held = (move: Move): boolean => move.overlay.edits.length > 0;

export const shownRow = (move: Move, row: BoardTask): BoardTask =>
  move.overlay.edits.reduce<BoardTask | null>((value, edit) => edit.apply(value), row) ?? row;

const VERDICTS: Record<Result["status"], Verdict> = {
  ok: "done", accepted_pending: "pending", rejected: "refused", conflict: "conflict", unknown: "unconfirmed",
};

function settled(move: Move, reply: Pick<Result, "status" | "new_rev" | "error">): Move {
  // The snapshot has already decided what the card shows: a late answer changes nothing.
  if (!held(move)) return move;
  return { overlay: settleEdit(move.overlay, EDIT, reply), verdict: VERDICTS[reply.status], error: reply.error };
}

/** The reply did not come: the command may have run. */
export const loseMove = (move: Move): Move => settled(move, { status: "unknown" });

/** The port's reply is data from outside: anything but a command result says nothing about the command. */
export const answerMove = (move: Move, reply: unknown): Move => (isStoredResult(reply) ? settled(move, reply) : loseMove(move));

const without = (move: Move, row: Snapshot<BoardTask | null>): OptimisticState<BoardTask | null> =>
  ({ ...move.overlay, confirmed: row, edits: [] });

/** An accepted command leaves with the snapshot that holds the revision it made. */
function applied(move: Move, rev: number): boolean {
  const edit = move.overlay.edits[0]!;
  return move.verdict === "pending" && rev >= (edit.newRev ?? edit.baseRev + 1);
}

/**
 * The next snapshot of the board. `row`: the task in it; `null` for a creation, `undefined` for a task it no longer
 * holds, which leaves nothing to draw over and nothing to decide.
 */
export function seeSnapshot(move: Move, row: BoardTask | null | undefined, reconnected: boolean): Move {
  if (row === undefined || !held(move)) return move;
  const next = { rev: row === null ? 0 : row.rev, value: row };
  // A creation has no revision to watch: once answered, any snapshot shows how it ended.
  if (row === null) return move.verdict === "sending" ? move : { ...move, overlay: without(move, next) };
  if (applied(move, row.rev)) return { ...move, overlay: without(move, next) };
  const overlay = applySnapshot(move.overlay, next, { reconnected });
  const answerLost = move.verdict === "sending" && overlay.edits.length === 0;
  return { ...move, overlay, verdict: answerLost ? "unconfirmed" : move.verdict };
}
