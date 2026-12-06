// The `server-check-watch` service: on a timer it asks the servers of the attached copies, one copy at a time, which commits
// their branches are at, and tells once when a copy's branch has commits on the server that the copy does not know. It
// writes nothing to a copy and to no forge; it is off until the owner turns it on. Git, the store, the notice and the
// clock are ports, so the same service runs over real Git and over a fake in the tests.
import { clip } from "../../core/bidi.ts";
import {
  COPY_TIMEOUT_MS, CYCLE_CEILING_MS, failurePause, IDLE_CHECK_MS, isDue, isUnsuitable, MAX_PAUSE_MS, serverNews, serverText,
  type CheckMemo, type CheckSummary, type ServerCheckSettings, type SkippedCopy,
} from "../../core/server-check.ts";
import type { Language } from "../../core/i18n/language.ts";

export type WatchCopy = {id: string; name: string; /** The repository the copy belongs to: copies of one repository share one question to the server per cycle. */ repository: string};
export type Looked = {branch: string | null; localSha: string | null; /** The server's branches by name; null when only the local half was read. */ heads: Record<string, string> | null};
export type CheckKv = {
  get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>; list(prefix: string): Promise<string[]>;
};
export type CheckDeps = {
  settings(): Promise<ServerCheckSettings>;
  copies(): Promise<WatchCopy[]>;
  /** Looks at one copy; `network` false reads only its local half. Throws an Error whose message is a code. */
  read(copy: WatchCopy, network: boolean, signal: AbortSignal): Promise<Looked>;
  kv: CheckKv;
  notify(text: {title: string; body: string}): Promise<void>;
  language(): Promise<Language>;
  now(): number;
  /** The wait between two cycles; ends early when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  log(message: string): void;
};

const MEMO = "server-check/memo/";
export const SUMMARY_KEY = "server-check/summary";

export function createServerCheck(deps: CheckDeps) {
  const {kv} = deps;
  let running = false;
  /** Copies whose first look of this run was taken as the baseline: no notice for it. */
  const baselined = new Set<string>();

  async function cycle(signal: AbortSignal): Promise<void> {
    if (running) return;
    running = true;
    try {
      const {minutes, enabled} = await deps.settings();
      if (!enabled) return;
      const intervalMs = minutes * 60_000;
      const started = deps.now();
      const copies = await deps.copies();
      const memos = new Map<string, CheckMemo | undefined>(await Promise.all(copies.map(async copy => [copy.id, await kv.get<CheckMemo>(MEMO + copy.id)] as const)));
      const live = new Set(copies.map(copy => MEMO + copy.id));
      for (const key of await kv.list(MEMO)) if (!live.has(key)) await kv.delete(key);
      // The copy looked at longest ago goes first, so a cycle cut short by its ceiling does not always leave the same ones out.
      const order = [...copies].sort((a, b) => (memos.get(a.id)?.lastOkAt ?? 0) - (memos.get(b.id)?.lastOkAt ?? 0));
      /** The server's branches per repository, asked once a cycle. */
      const asked = new Map<string, Record<string, string> | "failed">();
      let errors = 0, checked = 0;
      for (const copy of order) {
        if (signal.aborted || deps.now() - started >= CYCLE_CEILING_MS) break;
        // Switched off in the middle of a cycle: stop at once.
        if (!(await deps.settings()).enabled) break;
        const memo = memos.get(copy.id);
        if (!isDue(memo, deps.now())) continue;
        const known = asked.get(copy.repository);
        if (known === "failed") continue;
        try {
          const seen = await deps.read(copy, known === undefined, AbortSignal.any([signal, AbortSignal.timeout(COPY_TIMEOUT_MS)]));
          const heads = known ?? seen.heads;
          if (known === undefined) { asked.set(copy.repository, seen.heads ?? {}); checked++; }
          // Own properties only: a branch named `constructor` or `__proto__` is not a property every object has.
          const serverSha = seen.branch !== null && heads && Object.hasOwn(heads, seen.branch) ? heads[seen.branch]! : null;
          const news = serverNews(memo, baselined.has(copy.id), {branch: seen.branch, localSha: seen.localSha, serverSha});
          await kv.set(MEMO + copy.id, {branch: seen.branch, failures: 0, nextAt: 0, lastOkAt: deps.now(), announced: news.announced} satisfies CheckMemo);
          if (news.notify && seen.branch !== null)
            await deps.notify(serverText(copy.name, seen.branch, await deps.language())).catch(error => deps.log("Server check notice not sent: " + String(error)));
          baselined.add(copy.id);
        } catch (error) {
          // Stopped from outside: the cycle ends without counting a failure.
          if (signal.aborted) break;
          const code = error instanceof Error ? error.message : "CHECK_FAILED";
          const base = memo ?? {branch: null, lastOkAt: null};
          // Not suitable for the check (a reason the status lists): left alone for a long time, not an error.
          if (isUnsuitable(code)) { await kv.set(MEMO + copy.id, {...base, failures: 0, nextAt: deps.now() + MAX_PAUSE_MS, unsuitable: code}); continue; }
          asked.set(copy.repository, "failed");
          errors++;
          const failures = (memo?.failures ?? 0) + 1;
          await kv.set(MEMO + copy.id, {...base, failures, nextAt: deps.now() + failurePause(failures, intervalMs)});
          deps.log("Server check: a copy could not be checked (" + code.replace(/[^A-Z_]/g, "").slice(0, 40) + ")");
        }
      }
      await kv.set(SUMMARY_KEY, {lastAt: deps.now(), errors, checked} satisfies CheckSummary);
    } finally { running = false; }
  }

  return {
    cycle,
    /** The last cycle and the copies left out of the check with the reason, for the owner's settings page. */
    async status(): Promise<{summary: CheckSummary | null; skipped: SkippedCopy[]}> {
      const copies = await deps.copies();
      const memos = await Promise.all(copies.map(async copy => [copy, await kv.get<CheckMemo>(MEMO + copy.id)] as const));
      return {summary: await kv.get<CheckSummary>(SUMMARY_KEY).then(value => value ?? null),
        skipped: memos.flatMap(([copy, memo]) => memo?.unsuitable ? [{copyId: copy.id, name: clip(copy.name, 80), code: memo.unsuitable}] : [])};
    },
    /** The `server-check-watch` service: a cycle, then the interval; a switched-off service only looks at the setting once a minute. */
    service: {
      async start(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
          let waitMs = IDLE_CHECK_MS;
          // Nothing here may end the loop: a failing cycle or a failing settings read only skips this round.
          try {
            const settings = await deps.settings();
            if (settings.enabled) { await cycle(signal); waitMs = settings.minutes * 60_000; }
          } catch (error) { deps.log("Server check cycle failed: " + String(error)); }
          if (!signal.aborted) await deps.wait(waitMs, signal);
        }
      },
    },
  };
}
export type ServerCheck = ReturnType<typeof createServerCheck>;
