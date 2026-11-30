import type { ExtensionRecoveryStatus } from "../../core/wire/rpc.ts";
import { extensionClock, type Clock } from "./extension-host.ts";
import { extensionFailed } from "./extension-process.ts";

/** Give the previous plugin load time to release its transaction before the first retry. */
const INITIAL_RETRY_MS = 250;
/** Back off exponentially up to this interval so other SQLite writers have room to finish. */
const MAX_RETRY_MS = 4_000;
/** After one minute, stop automatic recovery and wait for an owner retry or reload. */
const RECOVERY_DEADLINE_MS = 60_000;

export interface RecoveryClock extends Clock {
  now(): number;
}

const recoveryClock: RecoveryClock = { ...extensionClock, now: () => performance.now() };

export function createExtensionRecovery(
  sweep: (() => void) | null,
  clock = recoveryClock,
  onFailure?: (reason: "busy_timeout" | "storage_error") => void,
) {
  let status: ExtensionRecoveryStatus = { status: "ready" };
  let stopTimer: (() => void) | undefined;
  let disposed = false;

  function fail(reason: "busy_timeout" | "storage_error") {
    status = { status: "failed", reason };
    onFailure?.(reason);
  }

  function begin(run: () => void) {
    if (disposed) return status;
    status = { status: "pending" };
    const deadline = clock.now() + RECOVERY_DEADLINE_MS;
    let delay = INITIAL_RETRY_MS;

    function attempt() {
      stopTimer = undefined;
      if (disposed) return;
      if (clock.now() >= deadline) {
        fail("busy_timeout");
        return;
      }
      try {
        run();
        status = { status: "ready" };
      } catch (error) {
        if (!/^SQLITE_BUSY(?:_|$)/.test((error as NodeJS.ErrnoException)?.code ?? "")) {
          fail("storage_error");
          return;
        }
        const remaining = deadline - clock.now();
        if (remaining <= 0) {
          fail("busy_timeout");
          return;
        }
        stopTimer = clock.after(Math.min(delay, remaining), attempt);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
    }
    // Do not perform filesystem IO or obtain the SQLite write reservation inside activation.
    queueMicrotask(attempt);
    return status;
  }

  if (sweep) begin(sweep);
  return {
    status: () => status,
    refresh: () => sweep && status.status === "ready" ? begin(sweep) : status,
    retry: () => sweep && status.status === "failed" ? begin(sweep) : status,
    requireReady() {
      if (status.status !== "ready") {
        throw extensionFailed("store_busy", status.status === "failed"
          ? "Хранилище расширений не проверено. Повторите восстановление в менеджере расширений"
          : "Проверка хранилища расширений ещё не завершена");
      }
    },
    stop() {
      disposed = true;
      stopTimer?.();
    },
  };
}
