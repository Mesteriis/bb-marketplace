// S22: a bounded window of source reads for the copy loop. The reads are issued ahead, the bytes are handed to
// `consume` strictly in offset order, one at a time. The old loop did read, write, read, write: a remote source
// (SFTP through Remote Hub) idled while the disk wrote, and the disk idled while the next RPC ran.
import { CommanderError } from "./errors.ts";
import type { Fingerprint } from "./model.ts";
import { type Location, type ProviderCall } from "./reconcile.ts";
import { toBig } from "./size.ts";

/** Reads in flight per item: the memory bound is `READ_WINDOW_MAX` chunks. */
export const READ_WINDOW_MAX = 4;

interface Pending {
  offset: bigint;
  length: number;
  result: Promise<Uint8Array>;
  cancel: () => void;
}

/**
 * Reads `expected.size` bytes of `location` and passes them to `consume` in offset order. At most `window` reads are
 * outstanding. A short answer (fewer bytes than asked, before the end) drops the reads already issued past it and
 * continues from the next unread offset. On any failure, including `signal`, no new read starts, the outstanding
 * ones are cancelled, and their late answers are dropped without being consumed.
 */
export async function readWindowed(
  location: Location, expected: Fingerprint, chunkBytes: number, window: number, signal: AbortSignal,
  call: ProviderCall, consume: (bytes: Uint8Array, offset: bigint) => Promise<void>,
): Promise<void> {
  if (!Number.isInteger(window) || window < 1 || window > READ_WINDOW_MAX) {
    throw new CommanderError("internal", "Invalid read window");
  }
  const size = toBig(expected.size);
  const version = { size: expected.size, mtimeNs: expected.mtimeNs };
  const queue: Pending[] = [];
  let issueAt = 0n;

  const issue = (): void => {
    while (queue.length < window && issueAt < size) {
      signal.throwIfAborted();
      const offset = issueAt;
      const length = Math.min(chunkBytes, Number(size - offset));
      const own = new AbortController();
      const stop = () => own.abort(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      const result = call(() => location.provider.read(location.path, offset, length, version, own.signal));
      // A reply nobody waits for must not surface as an unhandled rejection.
      result.catch(() => {}).finally(() => signal.removeEventListener("abort", stop));
      queue.push({ offset, length, result, cancel: () => own.abort(new CommanderError("cancelled", "Read dropped")) });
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
      const head = queue.shift()!;
      const bytes = await head.result;
      signal.throwIfAborted();
      if (!bytes.length || bytes.length > head.length) {
        throw new CommanderError("changed_since_plan", "Unexpected source length");
      }
      if (bytes.length < head.length) {
        // The reads behind this one start at the wrong offsets: drop them and continue where the bytes end.
        dropAll();
        issueAt = head.offset + BigInt(bytes.length);
      }
      issue();
      await consume(bytes, head.offset);
      done = head.offset + BigInt(bytes.length);
    }
  } catch (error) {
    dropAll();
    throw error;
  }
  // Providers with an integrity barrier (archives) confirm the whole entry before the caller commits.
  await call(() => location.provider.finishRead?.(location.path, version, signal) ?? Promise.resolve());
}
