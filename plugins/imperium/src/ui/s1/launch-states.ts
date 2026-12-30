// What the header says about the state of the launch (P4-14), from the `start` and `hold` sections of the diagnostics
// (shape agreed with P3C-06). The sections come from outside: a shape that is not known is said to be unknown, never
// taken for «all is well».
import type { UiS1Key } from "../../core/i18n/keys/ui-s1.ts";
import { holdOf } from "./hold-state.ts";

export interface LaunchNote {
  readonly key: UiS1Key;
  readonly params?: Readonly<Record<string, string | number>>;
  /** Catalogue key of the cause, when the server names one. */
  readonly reason?: string;
}

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const OUTCOMES: readonly unknown[] = ["starting", "ready", "quarantined", "safe_mode", "failed"];

const note = (key: UiS1Key, reason?: unknown): LaunchNote => (typeof reason === "string" ? { key, reason } : { key });

/** The write mode of a plugin that did start; before the check of this start «safe» only repeats that. */
function modeNotes({ outcome, storageSafeMode, mode, modeReason, reconciled }: Fields): LaunchNote[] {
  if (typeof storageSafeMode === "string" || outcome === "safe_mode" || outcome === "quarantined") return [note("s1.state.safe")];
  if (mode === "read_only") return [note("s1.state.readOnly", modeReason)];
  return mode === "safe" && reconciled === true ? [note("s1.state.safe", modeReason)] : [];
}

/** A started plugin names its journal check and its write mode; any other value is not «all is well». */
const knownReady = ({ journal, mode }: Fields): boolean => ["ok", "down"].includes(journal as string) && ["normal", "read_only", "safe"].includes(mode as string);

/** `null`: not the shape of the section. */
function startNotes(start: unknown): LaunchNote[] | null {
  if (!isObject(start) || !OUTCOMES.includes(start["outcome"]) || typeof start["reconciled"] !== "boolean") return null;
  if (start["outcome"] === "ready" && !knownReady(start)) return null;
  if (start["outcome"] === "starting") return [note("s1.state.starting")];
  if (start["outcome"] === "failed") return [{ key: "s1.state.failed", params: { step: String(start["step"]) } }];
  return [
    ...(start["journal"] === "down" ? [note("s1.state.journal")] : []),
    ...(start["reconciled"] ? [] : [note("s1.state.reconcile")]),
    ...modeNotes(start),
  ];
}

function holdNotes(hold: unknown): LaunchNote[] | null {
  if (!isObject(hold)) return null;
  const { held, heldCount } = hold;
  // A hold that is on and whose list is not read is said in words: no number stands for it.
  if (holdOf({ hold }) === "unread") return [note("s1.state.heldUnread")];
  if (typeof held !== "boolean" || !Number.isInteger(heldCount) || (heldCount as number) < 0) return null;
  return held || (heldCount as number) > 0 ? [{ key: "s1.state.held", params: { count: heldCount as number } }] : [];
}

/** Both sections answered: with one of them absent nothing can be said about what it would close. */
export function launchConnected(diagnostics: unknown): boolean {
  const { start = null, hold = null } = isObject(diagnostics) ? diagnostics : {};
  return start !== null && hold !== null;
}

/** A section that is not connected says nothing; neither connected: that is said. */
export function launchNotes(diagnostics: unknown): readonly LaunchNote[] {
  const { start = null, hold = null } = isObject(diagnostics) ? diagnostics : {};
  if (start === null && hold === null) return [note("s1.state.unconnected")];
  const said = [start === null ? [] : startNotes(start), hold === null ? [] : holdNotes(hold)];
  return said.some((notes) => notes === null) ? [note("s1.state.unknown")] : said.flatMap((notes) => notes!);
}
