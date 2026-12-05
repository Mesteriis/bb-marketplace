// Ported from plugins/source-control/src/server/pr-watch.ts (MIT, © 2026 Scott Sunarto): the watcher that reads each
// watch when it is due, keeps the news and wakes the owning thread once. The forge read, the store and the thread are
// ports here, so the same service runs over all four forges and over a fake in the tests.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  baseline, createLocks, describe, failed, MAX_PARALLEL_POLLS, MAX_WATCHES_PER_THREAD, observe, plain, sameWatch, TICK_MS,
  wakeMessage, watchKey, watchLabel, watchRecordSchema, type ReadOutcome, type WatchRead, type WatchRecord, type WatchRef,
} from "../../core/pr-watch.ts";

const PREFIX = "pr-watch/";
export type WatchKv = {
  get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>; list(prefix: string): Promise<string[]>;
};
export type WatchThreads = {
  /** `gone` for a thread that is deleted, archived or not found; a thread bb cannot answer for right now throws. */
  state(threadId: string): Promise<"idle" | "busy" | "gone">;
  send(threadId: string, text: string): Promise<void>;
};
export type WatchDeps = {
  kv: WatchKv; threads: WatchThreads; read(ref: WatchRef): Promise<ReadOutcome<WatchRead>>;
  now(): number; newId(): string; log(message: string): void;
  /** The wait between two polls; ended early when `signal` aborts. Real time by default. */
  wait?(ms: number, signal: AbortSignal): Promise<void>;
};

const recordKey = (threadId: string, ref: WatchRef) => `${PREFIX}${threadId}/${encodeURIComponent(watchKey(ref).toLowerCase())}`;
const realWait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", done, {once: true});
});

export function createPrWatcher(deps: WatchDeps) {
  const {kv, threads, now} = deps;
  const withLock = createLocks();
  /** Whether any watch may exist: false lets an idle tick do nothing at all. Null until the store was read. */
  let known: boolean | null = null;

  // A record is read only from the key its own thread and pull request give it: one left under another key (an older
  // format) is not a watch of this version and is skipped.
  const load = async (key: string): Promise<WatchRecord | null> => {
    const parsed = watchRecordSchema.safeParse(await kv.get<unknown>(key).catch(() => undefined));
    return parsed.success && recordKey(parsed.data.threadId, parsed.data.ref) === key ? parsed.data : null;
  };
  const loadAll = async (prefix: string) => (await Promise.all((await kv.list(prefix)).map(load))).filter((record): record is WatchRecord => record !== null);
  const put = (record: WatchRecord) => kv.set(recordKey(record.threadId, record.ref), record);
  const drop = (record: WatchRecord) => kv.delete(recordKey(record.threadId, record.ref));
  const recordsOf = (threadId: string) => loadAll(`${PREFIX}${threadId}/`);

  const state = (threadId: string) => threads.state(threadId);
  const forget = (threadId: string) => withLock(threadId, async () => {
    for (const key of await kv.list(`${PREFIX}${threadId}/`)) await kv.delete(key);
  });

  /** Sends the thread its waiting news in one message, once it is idle. */
  async function flush(threadId: string): Promise<void> {
    await withLock(threadId, async () => {
      const waiting = (await recordsOf(threadId)).filter(record => record.pending.length > 0);
      if (waiting.length === 0) return;
      const now = await state(threadId);
      if (now === "busy") return;
      if (now === "gone") {
        for (const key of await kv.list(`${PREFIX}${threadId}/`)) await kv.delete(key);
        return;
      }
      // It can start a turn between the check and the send; the host then queues the news behind it.
      await threads.send(threadId, wakeMessage(waiting));
      for (const record of waiting) {
        if (record.ended) await drop(record);
        else await put({...record, pending: []});
      }
    });
  }

  async function pollOne(record: WatchRecord): Promise<void> {
    const outcome = await deps.read(record.ref);
    await withLock(record.threadId, async () => {
      const current = await load(recordKey(record.threadId, record.ref));
      // Stopped, or stopped and started again, while the read was on the wire.
      if (!current || current.ended || current.watchId !== record.watchId) return;
      await put(outcome.ok ? observe(current, outcome.value, now()) : failed(current, outcome, now()));
    });
  }

  /** Reads every watch that is due, four at a time, then delivers news to idle threads. */
  async function poll(): Promise<void> {
    if (known === false) return;
    const all = await loadAll(PREFIX);
    known = all.length > 0;
    const due = all.filter(record => !record.ended && record.nextPollAt <= now());
    const gone = new Set<string>();
    await Promise.all([...new Set(due.map(record => record.threadId))].map(async threadId => {
      // A thread bb cannot answer for right now is not gone.
      if (await state(threadId).catch(() => "busy" as const) !== "gone") return;
      gone.add(threadId);
      await forget(threadId);
    }));
    const queue = due.filter(record => !gone.has(record.threadId));
    await Promise.all(Array.from({length: Math.min(MAX_PARALLEL_POLLS, queue.length)}, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        await pollOne(next).catch((error: unknown) => deps.log(`Pull request watch read failed: ${String(error)}`));
    }));
    const waiting = new Set((await loadAll(PREFIX)).filter(record => record.pending.length > 0).map(record => record.threadId));
    await Promise.all([...waiting].map(threadId => flush(threadId).catch((error: unknown) => deps.log(`Pull request watch send failed: ${String(error)}`))));
  }

  return {
    /** Starts watching `ref` for the thread, from what it shows now. Watching it again keeps what the thread already heard. */
    async watch(threadId: string, ref: WatchRef): Promise<string> {
      const key = watchKey(ref);
      return withLock(`pr:${key.toLowerCase()}`, async () => {
        for (const other of (await loadAll(PREFIX)).filter(record => sameWatch(record.ref, ref) && record.threadId !== threadId)) {
          if (await state(other.threadId) !== "gone")
            throw new Error(`Thread ${other.threadId} already watches ${watchLabel(ref)}. Only the thread that owns a pull request watches it.`);
          await forget(other.threadId);
        }
        const outcome = await deps.read(ref);
        if (!outcome.ok) throw new Error(`Could not read ${watchLabel(ref)}: ${plain(outcome.message, 200)}`);
        if (outcome.value.state !== "open") throw new Error(`${watchLabel(ref)} is ${outcome.value.state}, so there is nothing to watch.`);
        return withLock(threadId, async () => {
          const existing = await load(recordKey(threadId, ref));
          if (existing && !existing.ended) return `Already watching ${watchLabel(existing.ref)} (${describe(existing)}). End your turn.`;
          const others = (await recordsOf(threadId)).filter(record => !record.ended && !sameWatch(record.ref, ref));
          if (others.length >= MAX_WATCHES_PER_THREAD)
            throw new Error(`This thread already watches ${MAX_WATCHES_PER_THREAD} pull requests. Stop one first.`);
          const record = baseline(threadId, deps.newId(), ref, outcome.value, now());
          await put(record);
          known = true;
          return `Watching ${watchLabel(ref)} (${describe(record)}). End your turn now; this thread gets a message when a check fails, all checks finish, someone else comments or reviews, the branch conflicts or falls behind, or the pull request merges or closes.`;
        });
      });
    },
    /** Stops the thread's watch of `ref`. False when it had none. */
    stop: (threadId: string, ref: WatchRef): Promise<boolean> => withLock(threadId, async () => {
      const key = recordKey(threadId, ref);
      const had = await kv.get(key) !== undefined;
      await kv.delete(key);
      return had;
    }),
    async list(threadId: string): Promise<WatchRecord[]> {
      return [...await recordsOf(threadId)].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    },
    poll, flush, forget,
    /** The `pr-watch` service: a poll every ten seconds until it stops; with no watch it does nothing at each tick. */
    service: {
      start(signal: AbortSignal): Promise<void> {
        return (async () => {
          const wait = deps.wait ?? realWait;
          while (!signal.aborted) {
            await poll().catch((error: unknown) => deps.log(`Pull request watch poll failed: ${String(error)}`));
            if (!signal.aborted) await wait(TICK_MS, signal);
          }
        })();
      },
    },
  };
}
export type PrWatcher = ReturnType<typeof createPrWatcher>;

const BUSY = new Set(["pending", "starting", "active", "stopping"]);
/** The thread port over BB: a thread that is not found, deleted or archived is gone. */
export function bbWatchThreads(bb: BbPluginApi): WatchThreads {
  return {
    async state(threadId) {
      const thread = await bb.sdk.threads.get({threadId}).catch((error: unknown) => {
        if (/not found/i.test(String(error))) return null;
        throw error;
      });
      if (!thread || thread.deletedAt != null || thread.archivedAt != null) return "gone";
      return BUSY.has(thread.status) ? "busy" : "idle";
    },
    async send(threadId, text) {
      await bb.sdk.threads.send({threadId, mode: "queue-if-active", input: [{type: "text", text, mentions: []}]});
    },
  };
}
