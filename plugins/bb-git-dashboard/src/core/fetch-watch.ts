// Background fetch of the attached copies: the setting, the pause rules and the "branch fell behind" notice. No I/O;
// time comes in as an argument. Written for this plugin; the idea (fetch on a timer, tell when the branch fell
// behind) is the common one.
import { z } from "zod";
import { clip } from "./bidi.ts";
import { parseRemote } from "./forge/remote-url.ts";
import { format, type Language } from "./i18n/language.ts";
import { ago } from "./i18n/time.ts";

/** Off until the owner turns it on; only the owner's settings section writes it. */
export const autoFetchMinutes = z.number().int().min(5).max(240);
export const autoFetchSettings = z.object({
  enabled: z.boolean().default(false),
  minutes: autoFetchMinutes.default(15),
}).strict();
export type AutoFetchSettings = z.infer<typeof autoFetchSettings>;

/** The longest wait after failures: a broken copy is tried again at least this often. */
export const MAX_PAUSE_MS = 6 * 60 * 60_000;
/** A cycle stops starting new copies after this long; the rest wait for the next cycle. */
export const CYCLE_CEILING_MS = 10 * 60_000;
/** One copy's fetch and status together. */
export const COPY_TIMEOUT_MS = 100_000;
/** How often a switched-off service looks at the setting again. */
export const IDLE_CHECK_MS = 60_000;

/** What is remembered about one copy between cycles. */
export type FetchMemo = {branch: string | null; behind: number; failures: number; nextAt: number; lastOkAt: number | null};
/** What a cycle leaves for the settings line. */
export type FetchSummary = {lastAt: number; errors: number; fetched: number};

/** The wait after the `failures`-th failure in a row (1 or more): twice the interval each time, up to MAX_PAUSE_MS. */
export const failurePause = (failures: number, intervalMs: number) => Math.min(intervalMs * 2 ** Math.min(Math.max(failures, 1), 12), MAX_PAUSE_MS);

/** A copy never seen, or whose pause has ended, is due. */
export const isDue = (memo: FetchMemo | undefined, now: number) => memo === undefined || memo.nextAt <= now;

/**
 * Whether this fetch earns a notice: `behind` grew since the last cycle on the same branch, this run already took its
 * baseline for the copy, and the branch has an upstream (not detached).
 */
export function behindNotice(prev: FetchMemo | undefined, baselined: boolean,
  seen: {branch: string | null; upstream: string | null; behind: number}): boolean {
  if (!baselined || !prev || seen.branch === null || seen.upstream === null) return false;
  return prev.branch === seen.branch && seen.behind > prev.behind;
}

/** The notice: names are untrusted, so controls and direction marks show as code points and the length is capped. */
export function behindText(project: string, branch: string, behind: number, language: Language): {title: string; body: string} {
  return {title: "Makosh Git", body: format(language, "fw.behind", {project: clip(project, 80), branch: clip(branch, 80), n: behind})};
}

export function statusLine(summary: FetchSummary | null, language: Language, now: number): string {
  if (!summary) return format(language, "fw.never");
  return format(language, "fw.status", {ago: ago(language, now, new Date(summary.lastAt).toISOString()), n: summary.errors});
}

/** The account whose server an HTTPS origin is on (its username goes to the credential helper); null for SSH, a local path or a server no account is for. */
export function httpsAccountFor<T extends {origin: string}>(origin: string, accounts: T[]): T | null {
  const remote = parseRemote(origin);
  if (!remote || remote.transport !== "https") return null;
  return accounts.find(account => {
    try { return new URL(account.origin).hostname.replace(/^api\./, "") === remote.host; } catch { return false; }
  }) ?? null;
}
