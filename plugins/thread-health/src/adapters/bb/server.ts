// BB server entry: composes the core with the SDK. The plugin registers no agent
// tool, instruction or skill; it only answers the app and follows thread events.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { HealthGetOutput } from "../../core/contract.ts";
import { diagnose } from "../../core/diagnose.ts";
import { advanceTransfer, archiveMoved, startTransfer } from "../../core/transfer.ts";
import type { TransferPorts, TransferState } from "../../core/transfer-ports.ts";
import type { Diagnosis } from "../../core/types.ts";
import { createFilesPort } from "./files-port.ts";
import { hostContract } from "./host-contract.ts";
import { healthTag, rpcContract } from "./rpc-contract.ts";
import { settingDescriptors, toThresholds } from "./settings.ts";
import { createSnapshotBuilder, SCAN_TTL_MS } from "./snapshot.ts";
import { createStore } from "./store.ts";
import { createThreadsPort } from "./threads-port.ts";
import { createTransferRunner } from "./transfer-runner.ts";

export interface PluginDeps {
  now(): number;
  /** How long a scan of one thread's session file is reused. */
  scanTtlMs: number;
}

/** What the owner has hidden: criticals weigh more than warnings. */
const severityLevel = (diagnosis: Diagnosis): number =>
  diagnosis.signs.filter((sign) => sign.severity === "critical").length * 10 +
  diagnosis.signs.filter((sign) => sign.severity === "warn").length;

export function createPlugin(overrides: Partial<PluginDeps> = {}) {
  const deps: PluginDeps = { now: () => Date.now(), scanTtlMs: SCAN_TTL_MS, ...overrides };
  return (bb: BbPluginApi): void => start(bb, deps);
}

export default createPlugin();

function start(bb: BbPluginApi, deps: PluginDeps): void {
  const settings = bb.settings.define(settingDescriptors);
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const store = createStore(bb.storage.kv);
  const threads = createThreadsPort(bb.sdk, { now: deps.now });
  let disposed = false;

  const invalidate = (threadId: string): void => {
    if (disposed) return;
    try {
      bb.rpc.experimental_invalidate([healthTag(threadId)]);
    } catch (error) {
      bb.log.warn(`invalidate failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const runner = createTransferRunner({
    store,
    onSaved: invalidate,
    log: (message) => bb.log.warn(message),
  });

  const snapshots = createSnapshotBuilder({
    sdk: bb.sdk,
    host,
    codexHome: async () => (await settings.get()).codexHome.trim(),
    now: deps.now,
    ttlMs: deps.scanTtlMs,
  });

  const thresholds = async () => toThresholds(await settings.get());

  async function diagnosisOf(threadId: string) {
    const snapshot = await snapshots.build(threadId);
    return { snapshot, diagnosis: diagnose(snapshot, await thresholds()) };
  }

  async function portsFor(threadId: string): Promise<TransferPorts> {
    const { autoArchive } = await settings.get();
    return {
      threads,
      files: createFilesPort(host, async () => (await bb.sdk.threads.storageLocation({ threadId })).storageRootPath),
      store: runner.store,
      now: deps.now,
      autoArchive,
    };
  }

  const advance = async (threadId: string) => advanceTransfer(threadId, await portsFor(threadId));

  async function titleOf(threadId: string | null): Promise<string | null> {
    if (threadId === null) return null;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.title ?? thread.titleFallback ?? null;
    } catch {
      return null;
    }
  }

  // A waiting-copy state is checked on every read; a run lost to a restart is picked up again.
  async function currentTransfer(threadId: string): Promise<TransferState | null> {
    let state = await store.load(threadId);
    if (state === null) return null;
    if (state.step === "waiting-copy" && !runner.isActive(threadId)) {
      try {
        state = await runner.run(threadId, () => advance(threadId));
      } catch (error) {
        bb.log.warn(`copy check of ${threadId} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (state.step === "asking-old" || state.step === "spawning") {
      runner.resume(threadId, () => advance(threadId));
    }
    return state;
  }

  async function healthGet(threadId: string): Promise<HealthGetOutput> {
    const transfer = await currentTransfer(threadId);
    const { snapshot, diagnosis } = await diagnosisOf(threadId);
    const dismissed = await store.loadDismissed(threadId);
    return {
      diagnosis,
      attachments: snapshot.attachments,
      transfer,
      bannerHidden: dismissed !== null && dismissed >= severityLevel(diagnosis),
      newThreadTitle: await titleOf(transfer?.newThreadId ?? null),
    };
  }

  bb.rpc.register(rpcContract, {
    "health.get": ({ threadId }) => healthGet(threadId),

    async "health.dismiss"({ threadId }) {
      const { diagnosis } = await diagnosisOf(threadId);
      await store.saveDismissed(threadId, severityLevel(diagnosis));
      invalidate(threadId);
      return { ok: true as const };
    },

    "transfer.start": ({ threadId }) =>
      runner.start(threadId, async () => {
        const { diagnosis } = await diagnosisOf(threadId);
        return startTransfer(threadId, diagnosis, await portsFor(threadId));
      }),

    "transfer.archive": ({ threadId }) =>
      runner.run(threadId, async () => archiveMoved(threadId, await portsFor(threadId))),
  });

  bb.events.on("experimental_thread.events", ({ thread }) => invalidate(thread.id));
  settings.onChange(() => {
    if (!disposed) bb.rpc.experimental_invalidateAll();
  });

  bb.onDispose(() => {
    disposed = true;
    runner.dispose();
    snapshots.clear();
  });
}
