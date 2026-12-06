import type { Language } from "../../core/i18n/language.ts";
import { alertHeadline } from "../../core/pulls/watch.ts";
import { peopleRound, watchRound, type InboxAlert } from "./inbox-service.ts";

type RoundDeps = Omit<Parameters<typeof watchRound>[0], "kv" | "now" | "keys">;
type Kv = Parameters<typeof watchRound>[0]["kv"] & {list(prefix: string): Promise<string[]>};

export type RoundContext = {
  deps: RoundDeps;
  kv: Kv;
  settings: {get(): Promise<{inboxNotifyCi: boolean; inboxNotifyComments: boolean; inboxIgnore: string; inboxNotifyPeople: boolean}>};
  language?(): Promise<Language>;
  now(): string;
  /** How many alerts the list keeps. */
  max: number;
  /** Called with the alerts that are new to the list. */
  added(alerts: InboxAlert[]): Promise<void>;
};

/**
 * One check of every account: the CI and comment alerts and the people alerts. The alerts the list does not hold yet (by
 * id) are put in front of it and handed on; one the list already holds is not added twice.
 */
export async function inboxRound(ctx: RoundContext): Promise<void> {
  const {deps, kv} = ctx;
  const current = await ctx.settings.get();
  const language = await ctx.language?.().catch(() => "en" as const) ?? "en";
  const watched = await watchRound({...deps, kv, now: ctx.now, keys: () => kv.list("inbox-watch/")},
    {ci: current.inboxNotifyCi, comments: current.inboxNotifyComments, ignore: current.inboxIgnore});
  // The people alerts read lists the inbox tabs already read; their text is written in the interface language.
  const people = (await peopleRound({...deps, kv, now: ctx.now, keys: () => kv.list("inbox-people/")}, current.inboxNotifyPeople))
    .map(alert => ({...alert, headline: alertHeadline(alert, language)}));
  const fresh = [...watched, ...people];
  if (!fresh.length) return;
  const stored = async () => await kv.get<InboxAlert[]>("inbox-alerts") ?? [];
  const known = new Set((await stored()).map(alert => alert.id));
  const added = fresh.filter(alert => !known.has(alert.id));
  if (!added.length) return;
  await kv.set("inbox-alerts", [...added, ...await stored()].slice(0, ctx.max));
  await ctx.added(added);
}
