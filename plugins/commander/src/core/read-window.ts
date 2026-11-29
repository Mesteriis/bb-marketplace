// S22: a bounded window of source reads for the copy loop. The reads are issued ahead, the bytes are handed to
// `consume` strictly in offset order, one at a time. The old loop did read, write, read, write: a remote source
// (SFTP through Remote Hub) idled while the disk wrote, and the disk idled while the next RPC ran.
import { CommanderError } from "./errors.ts";
import type { Fingerprint } from "./model.ts";
import { type Location, type ProviderCall } from "./reconcile.ts";
import { toBig } from "./size.ts";

/** Reads in flight per item: the memory bound is `READ_WINDOW_MAX + 1` chunks (one more is being consumed). */
export const READ_WINDOW_MAX = 4;

interface Pending {
  offset: bigint;
  length: number;
  result: Promise<Uint8Array>;
  dropped: boolean;
  settled: boolean;
  cancel: () => void;
}

/**
 * Reads `expected.size` bytes of `location` and passes them to `consume` in offset order. At most `window` chunks are
 * held at any time, in flight or answered and waiting for their turn (the chunk being consumed is one more), and a read
 * dropped after a short answer counts until it really finishes. `ensureLive` throws the window's failure (a failed read,
 * the abort): `consume` calls it right before every write. A short answer
 * (fewer bytes than asked, before the end) drops the reads already issued past it and continues from the next unread
 * offset. The first failed read, or `signal`, stops everything at once: no new read starts, no byte is consumed,
 * the unfinished reads are cancelled and their late answers are dropped (the caller does not wait for a provider
 * that ignores the cancel). On success no read is unfinished when the integrity barrier runs.
 */
export async function readWindowed(
  location: Location, expected: Fingerprint, chunkBytes: number, window: number, signal: AbortSignal,
  call: ProviderCall, consume: (bytes: Uint8Array, offset: bigint, ensureLive: () => void) => Promise<void>,
): Promise<void> {
  if (!Number.isInteger(window) || window < 1 || window > READ_WINDOW_MAX) {
    throw new CommanderError("internal", "Invalid read window");
  }
  const size = toBig(expected.size);
  const version = { size: expected.size, mtimeNs: expected.mtimeNs, ...(expected.version === undefined ? {} : { version: expected.version }) };
  const queue: Pending[] = [];
  let issueAt = 0n;
  let unfinished = 0;
  let droppedOpen = 0;
  const cleanups = new Set<() => void>();
  let waiters: Array<() => void> = [];
  let failure: { error: unknown } | null = null;
  // Each wait subscribes for the stop and unsubscribes when it ends. A race against one long-lived promise would hang a
  // reaction on it per step, and each reaction keeps its chunk alive until the whole copy ends.
  const watchers = new Set<(error: unknown) => void>();
  const fail = (error: unknown): void => {
    if (failure) return;
    failure = { error };
    const told = [...watchers];
    watchers.clear();
    for (const tell of told) tell(error);
  };
  const guarded = <T>(promise: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    if (failure) {
      reject((failure as { error: unknown }).error);
      return;
    }
    const tell = (error: unknown) => reject(error);
    watchers.add(tell);
    promise.then(
      (value) => { watchers.delete(tell); resolve(value); },
      (error) => { watchers.delete(tell); reject(error); },
    );
  });
  const onAbort = () => fail(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  const ensureLive = (): void => {
    if (failure) throw (failure as { error: unknown }).error;
  };
  const slotFreed = () => new Promise<void>((resolve) => { waiters.push(resolve); });

  const issue = (): void => {
    while (!failure && queue.length + droppedOpen < window && issueAt < size) {
      const offset = issueAt;
      const length = Math.min(chunkBytes, Number(size - offset));
      const own = new AbortController();
      const pending: Pending = {
        offset, length, dropped: false, settled: false, result: undefined as unknown as Promise<Uint8Array>,
        cancel: () => {
          if (pending.dropped) return;
          pending.dropped = true;
          if (!pending.settled) droppedOpen++;
          own.abort(new CommanderError("cancelled", "Read dropped"));
        },
      };
      // The item's signal reaches the provider through `own`; a drop cancels only this read.
      const stopOwn = () => own.abort(signal.reason);
      signal.addEventListener("abort", stopOwn, { once: true });
      const release = () => signal.removeEventListener("abort", stopOwn);
      cleanups.add(release);
      unfinished++;
      pending.result = call(() => location.provider.read(location.path, offset, length, version, own.signal));
      pending.result.then(() => {}, (error) => { if (!pending.dropped) fail(error); }).finally(() => {
        release();
        cleanups.delete(release);
        pending.settled = true;
        if (pending.dropped) droppedOpen--;
        unfinished--;
        const ready = waiters;
        waiters = [];
        for (const resolve of ready) resolve();
      });
      queue.push(pending);
      issueAt += BigInt(length);
    }
  };
  const dropAll = (): void => {
    for (const pending of queue.splice(0)) pending.cancel();
  };

  try {
    let done = 0n;
    issue();
    while (done < size) {
      if (queue.length === 0) {
        // Every slot is held by a dropped read that has not finished: wait for one, then continue.
        await guarded(slotFreed());
        issue();
        continue;
      }
      const head = queue.shift()!;
      let bytes: Uint8Array;
      try {
        bytes = await guarded(head.result);
      } catch (error) {
        head.cancel();
        throw error;
      }
      if (failure) throw (failure as { error: unknown }).error;
      if (!bytes.length || bytes.length > head.length) {
        throw new CommanderError("changed_since_plan", "Unexpected source length");
      }
      if (bytes.length < head.length) {
        // The reads behind this one start at the wrong offsets: drop them and continue where the bytes end.
        dropAll();
        issueAt = head.offset + BigInt(bytes.length);
      }
      // Window 1 is the plain loop: the next read starts only after this chunk is written.
      if (window > 1) issue();
      await consume(bytes, head.offset, ensureLive);
      if (failure) throw (failure as { error: unknown }).error;
      done = head.offset + BigInt(bytes.length);
      issue();
    }
    // Dropped reads still on their way: none may run into the integrity barrier.
    while (unfinished > 0) await guarded(slotFreed());
  } catch (error) {
    dropAll();
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
    // A provider that never answered must not keep a listener on the item's signal.
    for (const release of cleanups) release();
    cleanups.clear();
  }
  // Providers with an integrity barrier (archives) confirm the whole entry before the caller commits.
  await call(() => location.provider.finishRead?.(location.path, version, signal) ?? Promise.resolve());
}
