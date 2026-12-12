// «Разбор»: the proposed transfers between the owner's accounts, one at a time
// (docs/specs/2026-12-12-ui-triage-design.md). The queue is the server's; this model keeps only the pass — what was
// passed by, what was decided (to take the last decision back) — and reads the keys. It decides nothing itself.
import type { QueuedTransfer } from "../../core/accounts/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type TriageDecision = "confirmed" | "rejected";
export interface TriageEntry { key: string; decision: TriageDecision; pair: QueuedTransfer }
export interface TriageState {
  /** Pairs passed by in this pass. */
  skipped: readonly string[];
  /** The decisions of this visit, each step as it was made: one pair, or every pair of one confirmation together. */
  done: readonly (readonly TriageEntry[])[];
}
export type TriageAction =
  | { type: "decided"; entries: readonly TriageEntry[] }
  | { type: "skip"; key: string }
  | { type: "again" }
  /** `keep` — what of the step could not be taken back yet: the step shrinks to it. */
  | { type: "undone"; keep?: readonly TriageEntry[] };

export const pairKey = (pair: Pick<QueuedTransfer, "from" | "to">) => `${pair.from.account}/${pair.from.id}>${pair.to.account}/${pair.to.id}`;

export function triageReducer(state: TriageState, action: TriageAction): TriageState {
  if (action.type === "decided") return action.entries.length ? { ...state, done: [...state.done, action.entries] } : state;
  if (action.type === "skip") return state.skipped.includes(action.key) ? state : { ...state, skipped: [...state.skipped, action.key] };
  if (action.type === "again") return { ...state, skipped: [] };
  if (!state.done.length) return state;
  return { ...state, done: action.keep?.length ? [...state.done.slice(0, -1), action.keep] : state.done.slice(0, -1) };
}

/**
 * Takes a step back pair by pair, every pair tried: one that cannot be taken back any more (its decision is gone
 * already) is passed, one whose request failed is kept for another try — the rest of the step does not wait for it.
 */
export async function takeBackEach(entries: readonly TriageEntry[], undo: (entry: TriageEntry) => Promise<"undone" | "gone">) {
  const kept: TriageEntry[] = [];
  let undone = 0, gone = 0;
  let problem: string | undefined;
  for (const entry of entries) {
    try {
      if (await undo(entry) === "gone") gone++;
      else undone++;
    } catch (error) {
      kept.push(entry);
      problem ??= error instanceof Error ? error.message : "Решение не отменено.";
    }
  }
  return { kept, undone, gone, ...problem ? { problem } : {} };
}

/** What the pass shows over the queue as the server has it now. */
export function triageView(queue: readonly QueuedTransfer[], state: TriageState) {
  const decided = state.done.reduce((sum, step) => sum + step.length, 0);
  const at = queue.findIndex(pair => !state.skipped.includes(pairKey(pair)));
  const skipped = queue.filter(pair => state.skipped.includes(pairKey(pair))).length;
  return {
    current: at < 0 ? null : queue[at],
    /** «3 из 17»: the pairs decided in this visit and those before the shown one count as passed. */
    position: decided + (at < 0 ? queue.length : at) + (at < 0 ? 0 : 1),
    total: decided + queue.length,
    skipped,
    last: state.done.length ? state.done[state.done.length - 1] : null,
  };
}

/** Pairs plain enough to confirm together: both sides of one day and nothing holding the pair. */
export function obviousPairs(queue: readonly QueuedTransfer[]): QueuedTransfer[] {
  return queue.filter(pair => pair.from.date === pair.to.date && !pair.held);
}

/** A side as the card reads it: the account, the day, the signed sum, the bank's own words. */
export function sideText(side: QueuedTransfer["from"], minor: string, currency: string, kind: "debit" | "credit", accountTitle: (id: string) => string) {
  return { account: accountTitle(side.account), day: formatDay(side.date), sum: `${kind === "debit" ? "−" : "+"}${amount(minor, currency)}`, words: side.description };
}

export type TriageKey = "confirm" | "reject" | "skip" | "undo" | "help";
/** The screen's one map of keys, as the help shows it. */
export const triageKeys: readonly { keys: string; action: TriageKey; label: string }[] = [
  { keys: "Enter", action: "confirm", label: "Это перевод" },
  { keys: "⌫", action: "reject", label: "Не перевод" },
  { keys: "→", action: "skip", label: "Пропустить" },
  { keys: "Z", action: "undo", label: "Отменить последнее решение" },
  { keys: "?", action: "help", label: "Показать или скрыть клавиши" },
];

/**
 * What a pressed key means on the screen; `null` — nothing: the owner is typing, holds a modifier (the browser's and
 * BB's own shortcuts), or a dialog is open. Enter on a focused button is the button's own.
 */
export function keyAction(press: { key: string; tag: string; editable: boolean; modified: boolean; inDialog: boolean }): TriageKey | null {
  if (press.modified || press.inDialog || press.editable || ["INPUT", "TEXTAREA", "SELECT"].includes(press.tag)) return null;
  if (press.key === "Enter") return ["BUTTON", "A", "SUMMARY"].includes(press.tag) ? null : "confirm";
  if (press.key === "Backspace" || press.key === "Delete") return "reject";
  if (press.key === "ArrowRight" || press.key === "s" || press.key === "S" || press.key === "ы" || press.key === "Ы") return "skip";
  if (press.key === "z" || press.key === "Z" || press.key === "я" || press.key === "Я") return "undo";
  return press.key === "?" ? "help" : null;
}
