// The reflog of HEAD as rows, and what of it can be undone. Pure: the adapter reads the log and runs the reset.
import { visibleControls } from "./bidi.ts";

/** One line of the HEAD log: the head before (null when there was none), the head after, when, and Git's own message. */
export type RawEntry = {old: string | null; hash: string; time: number; message: string};
export type ReflogKind = "commit" | "commit-initial" | "amend" | "reset" | "switch" | "merge" | "rebase" | "pull" | "cherry-pick" | "revert" | "clone" | "branch" | "other";
/** How an undo moves HEAD: `soft` keeps the changes staged, `keep` refuses to touch local edits, `switch` returns to the previous branch. */
export type UndoHow = "soft" | "keep" | "switch";
export type UndoReason = "no-change" | "not-latest" | "first-commit" | "not-current" | "rebase-step" | "rebase-incomplete" | "not-reversible" | "unknown" | "sequence" | "dirty";
export type ReflogRow = {
  selector: string; id: string; hash: string; previous: string | null; kind: ReflogKind; subject: string; time: string;
  undoable: boolean; reason?: UndoReason; how?: UndoHow; target?: string; switchTo?: string; note?: "reset-may-have-lost-work";
};
/** The copy as it stands, which decides whether an entry can be undone now. */
export type ReflogContext = {head: string | null; branch: string | null; sequence: boolean; dirty: boolean};

const ZERO = /^0+$/;
const HASH = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
/** `<old> <new> <committer> <time> <zone>\t<message>`: the committer's name and email are not read. */
export function parseLogLine(line: string): RawEntry | null {
  const tab = line.indexOf("\t");
  const head = tab < 0 ? line : line.slice(0, tab);
  const message = tab < 0 ? "" : line.slice(tab + 1);
  const match = /^([a-f0-9]{40}(?:[a-f0-9]{24})?) ([a-f0-9]{40}(?:[a-f0-9]{24})?) .* (\d{1,12}) [+-]\d{4}$/.exec(head);
  if (!match) return null;
  const [, old, hash, time] = match;
  return {old: ZERO.test(old!) ? null : old!, hash: hash!, time: Number(time), message};
}

export type Classified = {kind: ReflogKind; part?: "start" | "finish" | "step" | "abort"; from?: string; to?: string};
/** The stage of a rebase from the words Git puts first, never from the text of a commit message that follows. */
const partOf = (message: string): Classified["part"] => {
  const stage = /^(?:rebase|pull)(?: -{1,2}[A-Za-z-]+)* \(([a-z]+)\)/.exec(message)?.[1];
  return stage === "start" || stage === "finish" || stage === "abort" ? stage : "step";
};
/** The kind of an entry from Git's message, which does not change with the language. */
export function classify(message: string): Classified {
  if (/^commit \(initial\)/.test(message)) return {kind: "commit-initial"};
  if (/^commit \(amend\)/.test(message)) return {kind: "amend"};
  if (/^commit \(merge\)/.test(message)) return {kind: "merge"};
  if (/^commit \(cherry-pick\)/.test(message)) return {kind: "cherry-pick"};
  if (/^commit\b/.test(message)) return {kind: "commit"};
  if (/^reset:/.test(message)) return {kind: "reset"};
  const moved = /^checkout: moving from (\S+) to (\S+)$/.exec(message);
  if (moved) return {kind: "switch", from: moved[1]!, to: moved[2]!};
  if (/^merge\b/.test(message)) return {kind: "merge"};
  if (/^rebase\b/.test(message)) return {kind: "rebase", part: partOf(message)};
  if (/^pull\b/.test(message)) return /^pull --rebase\b|^pull -r\b/.test(message) ? {kind: "pull", part: partOf(message)} : {kind: "pull"};
  if (/^cherry-pick\b/.test(message)) return {kind: "cherry-pick"};
  if (/^revert\b/.test(message)) return {kind: "revert"};
  if (/^clone\b/.test(message)) return {kind: "clone"};
  if (/^branch\b/.test(message)) return {kind: "branch"};
  return {kind: "other"};
}

const cut = (text: string, max: number) => { const chars = [...text]; return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text; };
const SUBJECT_MAX = 200;
type Plan = {undoable: true; how: UndoHow; target?: string; switchTo?: string; note?: "reset-may-have-lost-work"} | {undoable: false; reason: UndoReason};

function planOf(entries: RawEntry[], index: number, context: ReflogContext): Plan {
  const entry = entries[index]!;
  const kind = classify(entry.message);
  const refuse = (reason: UndoReason): Plan => ({undoable: false, reason});
  if (kind.kind === "clone" || kind.kind === "branch") return refuse("not-reversible");
  if (kind.kind === "other") return refuse("unknown");
  const rebase = kind.kind === "rebase" || (kind.kind === "pull" && kind.part !== undefined);
  let target: string | null = entry.old;
  if (rebase) {
    // A rebase leaves many entries; only its end undoes all of it, to where its start left from.
    if (kind.part === "abort") return refuse("not-reversible");
    if (kind.part !== "finish") return refuse("rebase-step");
    const later = entries.slice(index + 1);
    const at = later.findIndex(next => ["start", "finish", "abort"].includes(classify(next.message).part ?? ""));
    const found = at < 0 ? undefined : later[at]!;
    if (!found || classify(found.message).part !== "start" || !found.old) return refuse("rebase-incomplete");
    target = found.old;
  } else {
    const moved = entry.old !== entry.hash || (kind.kind === "switch" && kind.from !== kind.to);
    if (!moved) return refuse("no-change");
    if (!target) return refuse("first-commit");
  }
  // Only the latest real entry: what came after it would be undone with it.
  const above = entries.slice(0, index).every(next => {
    const parsed = classify(next.message);
    return next.old === next.hash && !(parsed.kind === "switch" && parsed.from !== parsed.to);
  });
  if (!above) return refuse("not-latest");
  if (context.sequence) return refuse("sequence");
  if (context.head !== entry.hash) return refuse("not-current");
  switch (kind.kind) {
    case "switch":
      if (context.branch !== null && context.branch !== kind.to) return refuse("not-current");
      if (context.dirty) return refuse("dirty");
      return {undoable: true, how: "switch", switchTo: kind.from!, ...(target ? {target} : {})};
    case "commit": case "amend": case "cherry-pick": case "revert":
      return {undoable: true, how: "soft", target: target!};
    case "reset":
      return {undoable: true, how: "keep", target: target!, note: "reset-may-have-lost-work"};
    default:
      return {undoable: true, how: "keep", target: target!};
  }
}

/** The plan to undo the entry with this id, on the copy as it stands; null when no entry has it. */
export function undoPlan(entries: RawEntry[], id: string, context: ReflogContext) {
  const index = entries.findIndex(entry => entryId(entry) === id);
  return index < 0 ? null : {entry: entries[index]!, plan: planOf(entries, index, context)};
}

export const entryId = (entry: RawEntry) => entry.time + ":" + entry.hash + ":" + (entry.old ?? "0".repeat(entry.hash.length));
export {HASH as reflogHash};

/** A page of the log, newest first. `entries` is the whole log read, newest first. */
export function reflogRows(entries: RawEntry[], context: ReflogContext, offset: number, limit: number): {rows: ReflogRow[]; more: boolean} {
  const rows = entries.slice(offset, offset + limit).map((entry, position): ReflogRow => {
    const index = offset + position;
    const plan = planOf(entries, index, context);
    return {
      selector: "HEAD@{" + index + "}", id: entryId(entry), hash: entry.hash, previous: entry.old, kind: classify(entry.message).kind,
      subject: cut(visibleControls(entry.message), SUBJECT_MAX), time: new Date(entry.time * 1000).toISOString(), ...plan,
    };
  });
  return {rows, more: offset + limit < entries.length};
}

/** Why an entry cannot be undone, for the detail of a refusal. */
export const undoReasonText: Record<UndoReason, string> = {
  "no-change": "The entry moved nothing.", "not-latest": "Later entries came after it: only the latest change can be undone.",
  "first-commit": "There is nothing before the first commit to go back to.", "not-current": "HEAD is no longer where the entry left it.",
  "rebase-step": "This is a step of a rebase: undo the whole rebase from its last entry.", "rebase-incomplete": "The start of this rebase is not in the log.",
  "not-reversible": "This kind of entry (a clone, a new branch, an abort) cannot be undone.", unknown: "Makosh Git does not know this kind of entry.",
  sequence: "A merge, rebase or cherry-pick is in progress: finish or abort it first.", dirty: "The working copy has changes: save or commit them before switching back.",
};
