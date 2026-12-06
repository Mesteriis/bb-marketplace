import { AsyncLocalStorage } from "node:async_hooks";
import { experimental_PluginRpcRefusal, type ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import type { output } from "zod";
import type { activityRow } from "../../../core/workspace/activity.ts";
import type { BackupStatus } from "../../../core/backup/model.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { registerLedgerAccess } from "../access/index.ts";
import { BackupVaultError, createBackupVault } from "../backup-vault/index.ts";
import { createLedgerBackup } from "../backup/index.ts";
import { decode } from "../backup/snapshot.ts";
import type { createOwnerRpc } from "../composition/owner-rpc.ts";
import { backupRpcContract, snapshotId as snapshotIdSchema, targetId as targetIdSchema } from "./contract.ts";
import type { BackupGitState, BackupTargetState, SafeBackupStatus } from "./contract.ts";
import { listSnapshotIds } from "./history.ts";
import { restoredSnapshot, restoreWithReceipt, type BackupTarget, type BackupTargets } from "./target.ts";

export { backupRpcContract };
export type { BackupTarget, BackupTargets };

type BackupDependencies = Parameters<typeof createLedgerBackup>[0] & {
  owner: Pick<ReturnType<typeof createOwnerRpc>, "scoped" | "token">;
  access: Pick<ReturnType<typeof registerLedgerAccess>, "requireScope">;
  actor: Actor;
  primaryId: string;
  targets?: BackupTargets;
};

class DestinationUnavailable extends Error {}

function safeStatus(status: BackupStatus): SafeBackupStatus {
  return status.state === "saved" ? { state: "saved", snapshotId: status.snapshotId, ...status.notes?.length ? { notes: status.notes } : {} } : status;
}

function refuse(code: "invalid" | "not_found" | "conflict", message: string): never {
  throw new experimental_PluginRpcRefusal({ code, message });
}

async function safe<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof experimental_PluginRpcRefusal) throw error;
    if (error instanceof BackupVaultError && error.code === "not-found") {
      refuse("not_found", "Снимок Ledger не найден.");
    }
    refuse("conflict", "Операция резервирования Ledger недоступна или завершилась ошибкой.");
  }
}

export function registerBackupRoutes({
  owner, access, actor, targets, primaryId, privateDestination, readKey, ...config
}: BackupDependencies): void {
  targetIdSchema.parse(primaryId);
  const bb = owner.scoped("git-backup");
  const lifetime = new AbortController();
  const vault = createBackupVault(config);
  const request = new AsyncLocalStorage<AbortSignal>();
  const withRequest = <T>(context: ExperimentalPluginRpcHandlerContext, work: () => T) =>
    request.run(context.experimental_signal, work);
  const authorize = (signal: AbortSignal = lifetime.signal) => {
    access.requireScope(owner.token(), "git-backup");
    request.getStore()?.throwIfAborted();
    signal.throwIfAborted();
    lifetime.signal.throwIfAborted();
  };
  const authorizedKey = async () => {
    const key = await readKey();
    authorize();
    return key;
  };
  const backup = createLedgerBackup({
    ...config,
    readKey: authorizedKey,
    async privateDestination() {
      const destination = await privateDestination?.();
      authorize();
      if (!destination) throw new DestinationUnavailable();
      return {
        send(snapshotId, commit, signal) {
          authorize(signal);
          const caller = request.getStore();
          return destination.send(snapshotId, commit, caller ? AbortSignal.any([signal, caller]) : signal);
        },
      };
    },
  });
  bb.onDispose(() => {
    lifetime.abort();
    backup.close();
  });

  const activity = new Map<string, output<typeof activityRow>>();
  function record(id: string, title: string, detail: string) {
    if (activity.has(id)) return;
    if (activity.size >= 100) {
      const oldest = activity.keys().next();
      if (!oldest.done) activity.delete(oldest.value);
    }
    activity.set(id, { id, title, detail, at: new Date().toISOString() });
  }

  let syncResult: Extract<BackupGitState, { snapshotId: string }> | undefined;
  let syncing = false;

  function separate(target: BackupTarget | null | undefined): target is BackupTarget {
    return Boolean(target && targetIdSchema.safeParse(target.id).success && target.id !== primaryId && target.db !== config.db);
  }

  async function selectedState(): Promise<BackupTargetState> {
    const target = await targets?.selected();
    if (!separate(target)) return { state: "unavailable" };
    if (target.occupied || restoredSnapshot(target.db, target.id)) return { state: "occupied" };
    return { state: "empty", id: target.id, label: target.label };
  }

  async function gitState(status: SafeBackupStatus): Promise<BackupGitState> {
    if (!await privateDestination?.()) return { state: "unavailable" };
    if (status.state === "saved" && status.snapshotId === syncResult?.snapshotId) return syncResult;
    return { state: "ready" };
  }

  async function withKey<T>(work: (key: Buffer) => Promise<T>): Promise<T> {
    const bytes = await authorizedKey();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) refuse("conflict", "Ключ резервной копии недоступен.");
    const key = Buffer.from(bytes);
    try {
      return await work(key);
    } finally {
      key.fill(0);
    }
  }

  async function readSnapshot(id: string, key: Buffer, signal: AbortSignal) {
    authorize(signal);
    const bytes = await vault.restore(id, key, signal);
    try {
      authorize(signal);
      return decode(bytes);
    } finally {
      bytes.fill(0);
    }
  }

  bb.rpc.register(backupRpcContract, {
    "backup.activity": () => [...activity.values()],
    "backup.status": () => safe(async () => {
      const status = safeStatus(backup.status(actor));
      const [git, target] = await Promise.all([gitState(status), selectedState()]);
      return { status, git, target };
    }),
    "backup.list": (_, context) => safe(async () => {
      const signal = AbortSignal.any([lifetime.signal, context.experimental_signal]);
      const ids = await listSnapshotIds(config.gitDir, signal);
      if (ids.length === 0) return [];
      return withKey(async key => {
        const snapshots = [];
        for (const snapshotId of ids) {
          const { capturedAt } = await readSnapshot(snapshotId, key, signal);
          snapshots.push({ snapshotId, capturedAt });
        }
        return snapshots.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.snapshotId.localeCompare(b.snapshotId));
      });
    }),
    "backup.save": (_, context) => withRequest(context, () => safe(async () => safeStatus(await backup.save(actor)))),
    "backup.retry": (_, context) => withRequest(context, () => safe(async () => safeStatus(await backup.retry(actor)))),
    "backup.preview": ({ snapshotId }, context) =>
      withRequest(context, () => safe(async () => {
        const result = await backup.preview(actor, snapshotId);
        authorize();
        record(`verified:${snapshotId}`, "Резервная копия проверена", snapshotId);
        return result;
      })),
    "backup.sync": ({ snapshotId }, context) => withRequest(context, () => safe(async (): Promise<BackupGitState> => {
      const status = backup.status(actor);
      if (status.state !== "saved" || status.snapshotId !== snapshotId) {
        refuse("conflict", "Для синхронизации нужен последний сохранённый снимок Ledger.");
      }
      if (syncing) refuse("conflict", "Синхронизация Ledger уже выполняется.");
      syncing = true;
      try {
        await backup.sync(actor, snapshotId);
        return syncResult = { state: "synced", snapshotId };
      } catch (error) {
        authorize();
        if (error instanceof DestinationUnavailable) return { state: "unavailable" };
        return syncResult = { state: "failed", snapshotId };
      } finally {
        syncing = false;
      }
    })),
    "backup.restore": ({ snapshotId, confirmedSnapshotId, targetId }, context) => safe(async () => {
      if (confirmedSnapshotId !== snapshotId) refuse("invalid", "Подтвердите выбранный снимок Ledger.");
      const signal = AbortSignal.any([lifetime.signal, context.experimental_signal]);
      const prior = await targets?.find(targetId);
      authorize(signal);
      if (separate(prior) && prior.id === targetId && restoredSnapshot(prior.db, targetId) === snapshotId) {
        return { targetId };
      }
      async function selected() {
        const target = await targets?.selected();
        authorize(signal);
        if (!separate(target) || target.id !== targetId) refuse("conflict", "Выбранный отдельный профиль недоступен.");
        return target;
      }
      function alreadyRestored(target: BackupTarget) {
        const receipt = restoredSnapshot(target.db, targetId);
        if (receipt === snapshotId) return true;
        if (receipt || target.occupied) refuse("conflict", "Для восстановления нужен пустой отдельный профиль.");
        return false;
      }
      if (alreadyRestored(await selected())) return { targetId };
      const snapshot = await withKey(key => readSnapshot(snapshotId, key, signal));
      const target = await selected();
      if (!alreadyRestored(target)) {
        try {
          restoreWithReceipt(target, snapshotId, snapshot);
        } catch (error) {
          // A parallel write from another connection may have completed this exact restore.
          if (restoredSnapshot(target.db, targetId) !== snapshotId) throw error;
        }
      }
      record(`restore:${targetId}:${snapshotId}`, "Отдельная копия восстановлена", snapshotId);
      return { targetId };
    }),
    "backup.openRestored": ({ targetId }) => safe(async () => {
      const target = await targets?.find(targetId);
      authorize();
      if (!separate(target) || target.id !== targetId ||
          !snapshotIdSchema.safeParse(restoredSnapshot(target.db, targetId)).success) {
        refuse("not_found", "Восстановленный профиль Ledger не найден.");
      }
      return { targetId };
    }),
  });
}
