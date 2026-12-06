// Ported from plugins/bb-github-pr-dashboard/prs.ts (MIT, © 2026 Muhammad Ahsan, revision 898660bc).
// What changed since the last poll of one account's open PRs. No I/O.
import { clip } from "../bidi.ts";
import { format, type Language } from "../i18n/language.ts";
import type { Pr } from "./model.ts";

export interface Watched {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  /** Latest-run failing jobs as "workflow › job". */
  failing: string[];
  /** Newest comment or review by someone other than you, bots and ignored people. */
  lastComment: { author: string; at: string; url: string } | null;
}


export interface WatchState {
  failing: string[];
  lastCommentAt: string | null;
}

export interface Alert {
  id: string;
  kind: "ci" | "comment" | "test" | PeopleKind;
  repo: string;
  number: number;
  url: string;
  headline: string;
  detail: string;
  at: string;
  seen: boolean;
}

/**
 * Alerts for what changed since `prev`. A null `prev` (first poll, or a new
 * GitHub account) only records a baseline, so installing never floods you.
 */
export function diffWatch(
  prev: Record<string, WatchState> | null,
  prs: Watched[],
  now: string,
  notify: { ci: boolean; comments: boolean },
): { alerts: Alert[]; next: Record<string, WatchState> } {
  const next: Record<string, WatchState> = {};
  const alerts: Alert[] = [];
  for (const pr of prs) {
    next[pr.id] = { failing: pr.failing, lastCommentAt: pr.lastComment?.at ?? null };
    if (prev === null) continue;
    // A PR first seen now: its CI counts from clean, its old comments do not.
    const was = prev[pr.id] ?? { failing: [], lastCommentAt: pr.lastComment?.at ?? null };
    const ref = { repo: pr.repo, number: pr.number, seen: false };
    const newlyFailing = pr.failing.filter((f) => !was.failing.includes(f));
    if (notify.ci && newlyFailing.length > 0) {
      alerts.push({
        ...ref,
        id: `${pr.id}:ci:${newlyFailing.join("|")}:${now}`,
        kind: "ci",
        url: pr.url,
        headline: `CI failing · ${pr.repo}#${pr.number}`,
        detail: `${newlyFailing.join(", ")} — ${pr.title}`,
        at: now,
      });
    }
    const c = pr.lastComment;
    if (notify.comments && c && (was.lastCommentAt === null || c.at > was.lastCommentAt)) {
      alerts.push({
        ...ref,
        id: `${pr.id}:comment:${c.at}`,
        kind: "comment",
        url: c.url,
        headline: `${c.author} commented · ${pr.repo}#${pr.number}`,
        detail: pr.title,
        at: c.at,
      });
    }
  }
  return { alerts, next };
}

/** The kinds that come from the lists of the inbox tabs: you were asked to review or assigned, or a pull request of yours was merged or closed. */
export const peopleKinds = ["review_requested", "assigned", "merged", "closed"] as const;
export type PeopleKind = typeof peopleKinds[number];
/** The inbox tab each kind is read from: the same list the tab shows, no other request. */
export const peopleTab = {review_requested: "review", assigned: "assigned", merged: "merged", closed: "closed"} as const satisfies Record<PeopleKind, string>;
/**
 * Per kind, the pull requests listed at the last round (`ids`) and how many times each left the list (`gone`, the
 * "epoch" of its presence); a kind that was not read is absent. An older state that was a bare list of ids is read as `ids`.
 */
export type PeopleState = Partial<Record<PeopleKind, {ids: string[]; gone: Record<string, number>} | string[]>>;
/** The most pull requests remembered per kind: the lists are cut short by the forges anyway. */
const KEPT = 200;
const versionOf = (kind: PeopleKind, pr: Pr, epoch: number) =>
  kind === "merged" ? pr.mergedAt ?? "" : kind === "closed" ? pr.closedAt ?? "" : String(epoch);

/**
 * Alerts for what appeared on the review, assigned, merged and closed lists since `prev`. A null `prev` (first round, or
 * another login), and a kind `prev` does not have (not read before), only record a baseline. A kind that was not read this
 * round (`rows` lacks it) keeps what it had, so a failing list neither alerts nor forgets. A pull request still listed does
 * not alert again. One that left the review or assigned list and came back (asked to review again, assigned again) alerts
 * again, as a new event: each time it leaves, its epoch grows, and the alert id (`<pr>:<kind>:<epoch>`) changes with it.
 */
export function diffPeople(prev: PeopleState | null, rows: Partial<Record<PeopleKind, Pr[]>>, now: string): {alerts: Alert[]; next: PeopleState} {
  const next: PeopleState = {...(prev ?? {})};
  const alerts: Alert[] = [];
  for (const kind of peopleKinds) {
    const list = rows[kind];
    if (!list) continue;
    const saved = prev?.[kind];
    const had = saved === undefined ? undefined : Array.isArray(saved) ? {ids: saved, gone: {}} : saved;
    const present = new Set(list.map(pr => pr.id));
    const gone: Record<string, number> = {...(had?.gone ?? {})};
    for (const id of had?.ids ?? []) if (!present.has(id)) gone[id] = (gone[id] ?? 0) + 1;
    next[kind] = {ids: list.map(pr => pr.id).slice(0, KEPT), gone: Object.fromEntries(Object.entries(gone).slice(-KEPT))};
    if (!had) continue;
    for (const pr of list) {
      if (had.ids.includes(pr.id)) continue;
      alerts.push({id: `${pr.id}:${kind}:${versionOf(kind, pr, gone[pr.id] ?? 0)}`, kind, repo: pr.repo, number: pr.number, url: pr.url, seen: false, at: now,
        headline: alertHeadline({kind, repo: pr.repo, number: pr.number, headline: ""}, "en"), detail: clip(pr.title, 200)});
    }
  }
  return {alerts, next};
}

/** An alert's headline in `language`: the four people kinds are written from the dictionary, the others keep the text they were stored with. */
export function alertHeadline(alert: Pick<Alert, "kind" | "headline" | "repo" | "number">, language: Language): string {
  if (!(peopleKinds as readonly string[]).includes(alert.kind)) return alert.headline;
  return format(language, `al.${alert.kind as PeopleKind}`, {repo: clip(alert.repo, 120), number: alert.number});
}

/** One system notification for a whole check, so a busy poll does not send a burst. */
export function pushText(alerts: Alert[]): { title: string; body: string } {
  if (alerts.length === 1) return { title: alerts[0]!.headline, body: alerts[0]!.detail };
  return { title: `${alerts.length} new PR alerts`, body: alerts.map((a) => a.headline).join("\n") };
}

