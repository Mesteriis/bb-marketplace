// Runs the transfer work of each thread one piece at a time, in memory, and keeps
// the RPC answers short: a start returns as soon as the first state is saved.
import type { TransferState, TransferStore } from "../../core/transfer-ports.ts";

interface Deps {
  store: TransferStore;
  /** Called after every save, for the UI to follow the steps. */
  onSaved(threadId: string): void;
  log(message: string): void;
}

export interface TransferRunner {
  /** The store the core must use: it reports every save. */
  readonly store: TransferStore;
  /** True while work for the thread is queued or running in this process. */
  isActive(threadId: string): boolean;
  /**
   * Runs `work` and answers with the first state it saves (or its result, when it saves none).
   * A call that arrives while another start is running gets that run's first state, or the saved state.
   */
  start(threadId: string, work: () => Promise<TransferState>): Promise<TransferState>;
  /** Runs `work` after the work already queued for the thread, and answers with its result. */
  run(threadId: string, work: () => Promise<TransferState>): Promise<TransferState>;
  /** Runs `work` in the background unless the thread already has work; failures are logged. */
  resume(threadId: string, work: () => Promise<TransferState>): void;
  /** After this a run in flight ends at its next save: nothing is saved, invalidated or logged. */
  dispose(): void;
}

export function createTransferRunner(deps: Deps): TransferRunner {
  const tails = new Map<string, Promise<void>>();
  const firstSave = new Map<string, Promise<TransferState>>();
  const firstSaveResolvers = new Map<string, (state: TransferState) => void>();

  function enqueue<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = tails.get(threadId) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    tails.set(threadId, tail);
    void tail.then(() => {
      if (tails.get(threadId) === tail) tails.delete(threadId);
    });
    return result;
  }

  let disposed = false;
  const log = (message: string): void => {
    if (!disposed) deps.log(message);
  };

  const store: TransferStore = {
    load: (threadId) => deps.store.load(threadId),
    async save(state) {
      if (disposed) throw new Error("Плагин выгружен: перенос остановлен.");
      await deps.store.save(state);
      firstSaveResolvers.get(state.threadId)?.(state);
      deps.onSaved(state.threadId);
    },
  };

  const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

  return {
    store,
    isActive: (threadId) => tails.has(threadId),
    dispose() {
      disposed = true;
    },

    start(threadId, work) {
      if (tails.has(threadId)) {
        const pending = firstSave.get(threadId);
        if (pending !== undefined) return pending;
        return store.load(threadId).then((state) => state ?? enqueue(threadId, work));
      }
      const first = new Promise<TransferState>((resolve, reject) => {
        firstSaveResolvers.set(threadId, resolve);
        const done = enqueue(threadId, work);
        done.then(
          (state) => resolve(state),
          (error: unknown) => {
            reject(error);
            log(`transfer of ${threadId} stopped: ${describe(error)}`);
          },
        );
        // The run goes on in the background after the answer; later saves find no waiting resolver.
      }).finally(() => {
        firstSaveResolvers.delete(threadId);
        firstSave.delete(threadId);
      });
      firstSave.set(threadId, first);
      return first;
    },

    run: (threadId, work) => enqueue(threadId, work),

    resume(threadId, work) {
      if (tails.has(threadId)) return;
      enqueue(threadId, work).catch((error: unknown) => {
        log(`transfer of ${threadId} stopped: ${describe(error)}`);
      });
    },
  };
}
