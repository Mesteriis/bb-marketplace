// The `fetch-watch` service: on a timer it fetches the attached copies one at a time and tells when a branch fell
// behind its upstream. It only fetches (no merge, no checkout, no write to a forge); it is off until the owner turns it
// on. Git, the store, the notice and the clock are ports, so the same service runs over real Git and over a fake in the tests.
import {
  behindNotice, behindText, BLOCKING_CODE, CYCLE_CEILING_MS, COPY_TIMEOUT_MS, failurePause, IDLE_CHECK_MS, isDue, isUnsuitable, MAX_PAUSE_MS,
  type AutoFetchSettings, type FetchMemo, type FetchSummary, type SkippedCopy,
} from "../../core/fetch-watch.ts";
import type { Language } from "../../core/i18n/language.ts";

export type WatchCopy = {id: string; name: string; /** The repository the copy belongs to: copies of one repository are fetched once a cycle. */ repository: string};
export type Seen = {branch: string | null; upstream: string | null; behind: number};
export type FetchKv = {
  get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>; list(prefix: string): Promise<string[]>;
};
export type FetchDeps = {
  settings(): Promise<AutoFetchSettings>;
  copies(): Promise<WatchCopy[]>;
  /** "fetch": fetch, then read the state; "status": read the state only. Throws an Error whose message is a code. */
  read(copy: WatchCopy, mode: "fetch" | "status", signal: AbortSignal): Promise<Seen>;
  kv: FetchKv;
  notify(text: {title: string; body: string}): Promise<void>;
  language(): Promise<Language>;
  now(): number;
  /** The wait between two cycles; ends early when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  log(message: string): void;
};

const MEMO = "fetch-watch/memo/";
export const SUMMARY_KEY = "fetch-watch/summary";
/** Another Git command works on the copy right now: skipped quietly, no error, tried again next cycle. */
const BUSY = new Set(["INDEX_BUSY", "STALE_INDEX"]);

export function createFetchWatch(deps: FetchDeps) {
  const {kv} = deps;
  let running = false;
  /** Copies whose first read of this run was taken as the baseline: no notice for it. */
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
      const memos = new Map<string, FetchMemo | undefined>(await Promise.all(copies.map(async copy => [copy.id, await kv.get<FetchMemo>(MEMO + copy.id)] as const)));
      const live = new Set(copies.map(copy => MEMO + copy.id));
      for (const key of await kv.list(MEMO)) if (!live.has(key)) await kv.delete(key);
      // The copy fetched longest ago goes first, so a cycle cut short by its ceiling does not always leave the same ones out.
      const order = [...copies].sort((a, b) => (memos.get(a.id)?.lastOkAt ?? 0) - (memos.get(b.id)?.lastOkAt ?? 0));
      const repositories = new Map<string, "ok" | "failed">();
      let errors = 0, fetched = 0;
      for (const copy of order) {
        if (signal.aborted || deps.now() - started >= CYCLE_CEILING_MS) break;
        // Switched off in the middle of a cycle: stop at once.
        if (!(await deps.settings()).enabled) break;
        const memo = memos.get(copy.id);
        if (!isDue(memo, deps.now())) continue;
        const done = repositories.get(copy.repository);
        if (done === "failed") continue;
        try {
          const seen = await deps.read(copy, done === "ok" ? "status" : "fetch", AbortSignal.any([signal, AbortSignal.timeout(COPY_TIMEOUT_MS)]));
          repositories.set(copy.repository, "ok");
          if (done === undefined) fetched++;
          const next: FetchMemo = {branch: seen.branch, behind: seen.behind, failures: 0, nextAt: 0, lastOkAt: deps.now()};
          await kv.set(MEMO + copy.id, next);
          if (behindNotice(memo, baselined.has(copy.id), seen) && seen.branch !== null)
            await deps.notify(behindText(copy.name, seen.branch, seen.behind, await deps.language())).catch(error => deps.log("Fetch watch notice not sent: " + String(error)));
          baselined.add(copy.id);
        } catch (error) {
          // Stopped from outside: the cycle ends without counting a failure.
          if (signal.aborted) break;
          const code = error instanceof Error ? error.message : "FETCH_FAILED";
          if (BUSY.has(code)) continue;
          // Not suitable for the background fetch (a reason the status lists): left alone, not an error; a copy whose config changed
          // while it was fetched stays out until the owner returns it.
          if (isUnsuitable(code)) {
            await kv.set(MEMO + copy.id, {...(memo ?? {branch: null, behind: 0, lastOkAt: null}), failures: 0, nextAt: deps.now() + MAX_PAUSE_MS, unsuitable: code,
              ...(code === BLOCKING_CODE ? {blocked: true} : {})});
            continue;
          }
          repositories.set(copy.repository, "failed");
          errors++;
          const failures = (memo?.failures ?? 0) + 1;
          await kv.set(MEMO + copy.id, {...(memo ?? {branch: null, behind: 0, lastOkAt: null}), failures, nextAt: deps.now() + failurePause(failures, intervalMs)});
          deps.log("Fetch watch: a copy could not be fetched (" + code.replace(/[^A-Z_]/g, "").slice(0, 40) + ")");
        }
      }
      await kv.set(SUMMARY_KEY, {lastAt: deps.now(), errors, fetched} satisfies FetchSummary);
    } finally { running = false; }
  }

  return {
    cycle,
    summary: () => kv.get<FetchSummary>(SUMMARY_KEY).then(value => value ?? null),
    /** The last cycle and the copies left out of the background fetch with the reason, for the owner's settings page. */
    async status(): Promise<{summary: FetchSummary | null; skipped: SkippedCopy[]}> {
      const copies = await deps.copies();
      const memos = await Promise.all(copies.map(async copy => [copy, await kv.get<FetchMemo>(MEMO + copy.id)] as const));
      return {summary: await kv.get<FetchSummary>(SUMMARY_KEY).then(value => value ?? null),
        skipped: memos.flatMap(([copy, memo]) => memo?.unsuitable ? [{copyId: copy.id, name: copy.name, code: memo.unsuitable}] : [])};
    },
    /** The owner returns copies to the background fetch: one, or every copy that was left out by hand (`blocked`). Returns how many. */
    async release(copyId?: string): Promise<number> {
      let released = 0;
      for (const key of await kv.list(MEMO)) {
        if (copyId !== undefined && key !== MEMO + copyId) continue;
        const memo = await kv.get<FetchMemo>(key);
        if (!memo?.unsuitable) continue;
        const {unsuitable: _u, blocked: _b, ...rest} = memo;
        await kv.set(key, {...rest, nextAt: 0});
        released++;
      }
      return released;
    },
    /** The `fetch-watch` service: a cycle, then the interval; a switched-off service only looks at the setting once a minute. */
    service: {
      async start(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
          let waitMs = IDLE_CHECK_MS;
          // Nothing here may end the loop: a failing cycle or a failing settings read only skips this round.
          try {
            const settings = await deps.settings();
            if (settings.enabled) { await cycle(signal); waitMs = settings.minutes * 60_000; }
          } catch (error) { deps.log("Fetch watch cycle failed: " + String(error)); }
          if (!signal.aborted) await deps.wait(waitMs, signal);
        }
      },
    },
  };
}
export type FetchWatch = ReturnType<typeof createFetchWatch>;
