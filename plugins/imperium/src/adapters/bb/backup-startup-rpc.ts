import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { BACKUP_STARTUP_RPC } from "../../core/application/transports/connected.ts";
import type { StartedStorage } from "./storage-start.ts";
import { startupIssue } from "./rpc-backup.ts";

export interface BackupStartupState {
  readonly issue: string;
  readonly path: string;
}

export function backupStartupState(storage: StartedStorage | null): BackupStartupState | null {
  if (storage?.safeMode.current() !== "backup_required") return null;
  return { issue: startupIssue(storage.backup) ?? "Для обновления схемы нужна проверенная резервная копия.", path: storage.archive?.().path ?? "" };
}

/** Эти RPC нужны, когда прежняя схема ещё не пригодна для сборки обычных обработчиков. */
export function registerBackupStartupRpc(
  bb: Pick<BbPluginApi, "rpc">,
  read: () => BackupStartupState | null,
  retry: () => Promise<BackupStartupState | null>,
): void {
  if (!bb.rpc) return;
  const [status, repeat] = BACKUP_STARTUP_RPC;
  const method = { input: z.strictObject({}), output: z.unknown() };
  const exposed = (action: typeof read | typeof retry) => async (_input: unknown, call: { experimental_caller?: { kind: string }; experimental_signal?: AbortSignal }) => {
    if (call.experimental_caller?.kind !== "client") throw new Error("transport_not_allowed");
    if (call.experimental_signal?.aborted) return { ok: false };
    try {
      return { ok: true, value: await action() };
    } catch {
      return { ok: false };
    }
  };
  bb.rpc.register(defineRpcContract({ [status]: method, [repeat]: method }), {
    [status]: exposed(read), [repeat]: exposed(retry),
  });
}
