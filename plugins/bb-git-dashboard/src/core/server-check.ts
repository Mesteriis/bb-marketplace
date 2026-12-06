// The background server check of the attached copies: the setting, the pause rules and the "the server has new commits"
// notice. It only asks the server where its branches are; it never writes to a copy. No I/O; time comes in as an argument.
import { z } from "zod";
import { clip } from "./bidi.ts";
import { parseRemote } from "./forge/remote-url.ts";
import { format, type Language } from "./i18n/language.ts";
import { ago } from "./i18n/time.ts";

/** Off until the owner turns it on; only the owner's settings section writes it. */
export const serverCheckMinutes = z.number().int().min(5).max(240);
export const serverCheckSettings = z.object({
  enabled: z.boolean().default(false),
  minutes: serverCheckMinutes.default(15),
}).strict();
export type ServerCheckSettings = z.infer<typeof serverCheckSettings>;

/** The longest wait after failures: a broken copy is tried again at least this often. */
export const MAX_PAUSE_MS = 6 * 60 * 60_000;
/** A cycle stops starting new copies after this long; the rest wait for the next cycle. */
export const CYCLE_CEILING_MS = 10 * 60_000;
/** One copy's check (the server's answer included). */
export const COPY_TIMEOUT_MS = 80_000;
/** How often a switched-off service looks at the setting again. */
export const IDLE_CHECK_MS = 60_000;

/** What is remembered about one copy between cycles. */
export type CheckMemo = {
  branch: string | null; failures: number; nextAt: number; lastOkAt: number | null;
  /** The server commit of a branch that was announced (or taken as the baseline) while it differed from the copy's own; null when they agreed. */
  announced?: {branch: string; sha: string} | null;
  /** Why the copy is left out (a code of `unsuitableCodes`); absent while it is checked. */
  unsuitable?: string;
};
/** What a cycle leaves for the settings line. */
export type CheckSummary = {lastAt: number; errors: number; checked: number};
/** What one look at a copy found: its branch, the commit its remote-tracking branch is at, the commit the server has. */
export type Observed = {branch: string | null; localSha: string | null; serverSha: string | null};

/** The wait after the `failures`-th failure in a row (1 or more): twice the interval each time, up to MAX_PAUSE_MS. */
export const failurePause = (failures: number, intervalMs: number) => Math.min(intervalMs * 2 ** Math.min(Math.max(failures, 1), 12), MAX_PAUSE_MS);

/** A copy never seen, or whose pause has ended, is due. */
export const isDue = (memo: CheckMemo | undefined, now: number) => memo === undefined || memo.nextAt <= now;

/**
 * Whether this look earns a notice, and what to remember. A notice when the server's commit for the copy's branch differs
 * from the copy's remote-tracking branch and is not the one already announced; the first look of a run only records.
 * Silent without a branch (detached), without a remote-tracking branch, or when the server has no such branch; those
 * unknowns leave what was remembered. When the two agree the memory is cleared, so a later change speaks again.
 */
export function serverNews(memo: CheckMemo | undefined, baselined: boolean, seen: Observed): {notify: boolean; announced: {branch: string; sha: string} | null} {
  const before = memo?.announced ?? null;
  if (seen.branch === null || seen.localSha === null || seen.serverSha === null) return {notify: false, announced: before};
  if (seen.serverSha === seen.localSha) return {notify: false, announced: null};
  const announced = {branch: seen.branch, sha: seen.serverSha};
  const same = before !== null && before.branch === announced.branch && before.sha === announced.sha;
  return {notify: baselined && !same, announced};
}

/** The notice: names are untrusted, so controls and direction marks show as code points and the length is capped. */
export function serverText(project: string, branch: string, language: Language): {title: string; body: string} {
  return {title: "Makosh Git", body: format(language, "sc.news", {project: clip(project, 80), branch: clip(branch, 80)})};
}

export function statusLine(summary: CheckSummary | null, language: Language, now: number): string {
  if (!summary) return format(language, "sc.never");
  return format(language, "sc.status", {ago: ago(language, now, new Date(summary.lastAt).toISOString()), n: summary.errors});
}

const hostOf = (origin: string) => { try { return new URL(origin).hostname.replace(/^api\./, "").toLowerCase(); } catch { return null; } };

/** The hosts the owner's accounts are for, lower-cased, with the ssh hosts the forges use (Azure DevOps has its own). */
export function forgeHosts(accounts: {kind: string; origin: string}[]): string[] {
  const hosts = new Set<string>();
  for (const account of accounts) {
    const host = hostOf(account.origin);
    if (!host) continue;
    hosts.add(host);
    if (account.kind === "azure") { hosts.add("ssh.dev.azure.com"); hosts.add("vs-ssh.visualstudio.com"); }
  }
  return [...hosts];
}

/** Each account's server host with the username its credential is kept under. */
export function accountHosts(accounts: {origin: string; username: string}[]): {host: string; username: string}[] {
  return accounts.flatMap(account => { const host = hostOf(account.origin); return host ? [{host, username: account.username}] : []; });
}

/**
 * Whether a URL may be asked in the background: https, ssh or scp form (never a local path, a helper such as `ext::` or
 * a URL with credentials), on a host one of the owner's accounts is for. Returns how to reach it.
 */
export function backgroundRemote(url: string, hosts: string[]): {transport: "https" | "ssh"; host: string} | null {
  // The string itself goes to Git, so it must be the string that was read: no space or newline around it.
  const remote = url === url.trim() ? parseRemote(url) : null;
  if (!remote || !hosts.some(host => host.toLowerCase() === remote.host)) return null;
  return {transport: remote.transport, host: remote.host};
}

/** Why a copy is left out of the background check, in the codes the status lists. */
export const unsuitableCodes = ["UNSUITABLE_REMOTE", "NO_ORIGIN", "NO_ACCOUNT", "ACCOUNT_TRANSPORT_REQUIRED", "CREDENTIAL_HELPER_UNAVAILABLE", "OUTSIDE_PROJECTS"] as const;
export type UnsuitableCode = typeof unsuitableCodes[number];
export const isUnsuitable = (code: string): code is UnsuitableCode => (unsuitableCodes as readonly string[]).includes(code);

export type SkippedCopy = {copyId: string; name: string; code: string};

/** The skipped copies as lines for the settings page: "name — reason", names cleaned and cut. */
export function skippedLines(skipped: SkippedCopy[], language: Language): string[] {
  return skipped.map(item => clip(item.name, 80) + " — " + (isUnsuitable(item.code) ? format(language, `sc.why.${item.code}`) : format(language, "sc.why.other")));
}
