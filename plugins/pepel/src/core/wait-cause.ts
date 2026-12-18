/**
 * Why a thread waits for a place and for how long, in words: the code behind a wait reason read back
 * from the text `waitReason` (admission.ts) wrote, the short label the popover shows, and the wait's
 * duration. Pure; no host code.
 */
export type WaitCause = "limit" | "share";

/** The wording `waitReason` (admission.ts) gives each cause; admission.test.mjs pins the texts. */
const LIMIT_PATTERN = /^\d+ of \d+ subthreads running$/;
const SHARE_PATTERN = /^\d+ of \d+ places of this main thread used; a free place is kept for another$/;

/** The inverse of `waitReason`; null for text it did not write. */
export function waitCause(reason: string): WaitCause | null {
  if (LIMIT_PATTERN.test(reason)) return "limit";
  if (SHARE_PATTERN.test(reason)) return "share";
  return null;
}

/** `limit full`, `place kept for another main thread`; an unknown cause shows its text as it came. */
export function causeLabel(cause: WaitCause | null, reason: string): string {
  if (cause === "limit") return "limit full";
  if (cause === "share") return "place kept for another main thread";
  return reason;
}

/** `under a minute`, `4 min`, `1 h 30 min`, `2 h`. */
export function waitedFor(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** `waited 4 min`. */
export function waitedText(since: number, now: number): string {
  return `waited ${waitedFor(since, now)}`;
}
