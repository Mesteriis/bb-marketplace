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
export type FetchMemo = {branch: string | null; behind: number; failures: number; nextAt: number; lastOkAt: number | null;
  /** Why the copy is left out (a code of `unsuitableCodes`); absent while it is fetched. */
  unsuitable?: string;
  /** Left out until the owner returns it by hand (its config changed while it was fetched). */
  blocked?: boolean};
/** What a cycle leaves for the settings line. */
export type FetchSummary = {lastAt: number; errors: number; fetched: number};

/** The wait after the `failures`-th failure in a row (1 or more): twice the interval each time, up to MAX_PAUSE_MS. */
export const failurePause = (failures: number, intervalMs: number) => Math.min(intervalMs * 2 ** Math.min(Math.max(failures, 1), 12), MAX_PAUSE_MS);

/** A copy never seen, or whose pause has ended, is due. */
export const isDue = (memo: FetchMemo | undefined, now: number) => memo === undefined || (!memo.blocked && memo.nextAt <= now);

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

/** The hosts the owner's accounts are for, lower-cased, with the ssh hosts the forges use (Azure DevOps has its own). */
export function forgeHosts(accounts: {kind: string; origin: string}[]): string[] {
  const hosts = new Set<string>();
  for (const account of accounts) {
    let host: string;
    try { host = new URL(account.origin).hostname.replace(/^api\./, "").toLowerCase(); } catch { continue; }
    hosts.add(host);
    if (account.kind === "azure") { hosts.add("ssh.dev.azure.com"); hosts.add("vs-ssh.visualstudio.com"); }
  }
  return [...hosts];
}

/**
 * Whether a URL may be fetched in the background: https, ssh or scp form (never a local path, a helper such as `ext::` or
 * a URL with credentials), on a host one of the owner's accounts is for. Returns how to reach it.
 */
export function backgroundRemote(url: string, hosts: string[]): {transport: "https" | "ssh"; host: string} | null {
  // The string itself goes to Git, so it must be the string that was read: no space or newline around it.
  const remote = url === url.trim() ? parseRemote(url) : null;
  if (!remote || !hosts.some(host => host.toLowerCase() === remote.host)) return null;
  return {transport: remote.transport, host: remote.host};
}

/** The one refspec the plugin fetches, and the only configured one a copy may have for the background fetch. */
export const STANDARD_REFSPEC = "+refs/heads/*:refs/remotes/origin/*";
/** Whether `remote.origin.fetch` is exactly the standard refspec (a leading `+` and surrounding space do not matter). */
export const standardRefspec = (values: string[]) => values.length === 1 && values[0]!.trim().replace(/^\+/, "") === STANDARD_REFSPEC.slice(1);

/** Why a copy is left out of the background fetch, in the codes the status lists. */
export const unsuitableCodes = ["UNSUITABLE_FETCH_REFSPEC", "UNSUITABLE_GITDIR", "UNSUITABLE_ALTERNATES", "UNSUITABLE_REMOTE", "UNSUITABLE_CONFIG_CHANGED",
  "OUTSIDE_PROJECTS", "NO_ORIGIN", "NO_ACCOUNT", "ACCOUNT_TRANSPORT_REQUIRED", "CREDENTIAL_HELPER_UNAVAILABLE"] as const;
export type UnsuitableCode = typeof unsuitableCodes[number];
export const isUnsuitable = (code: string): code is UnsuitableCode => (unsuitableCodes as readonly string[]).includes(code);
/** A copy the owner must return by hand: its Git config changed while it was fetched. */
export const BLOCKING_CODE: UnsuitableCode = "UNSUITABLE_CONFIG_CHANGED";

export type SkippedCopy = {copyId: string; name: string; code: string};

/** The skipped copies as lines for the settings page: "name — reason", names cleaned and cut. */
export function skippedLines(skipped: SkippedCopy[], language: Language): string[] {
  return skipped.map(item => clip(item.name, 80) + " — " + (isUnsuitable(item.code) ? format(language, `fw.why.${item.code}`) : format(language, "fw.why.other")));
}
