import { dirname } from "node:path";
import { createExtensionHost, DEFAULT_HOST_LIMITS, extensionClock, resolveExtensionToolchain, spawnExtensionProcess } from "./src/adapters/bb/extension-host.ts";
import type { RecoveryClock } from "./src/adapters/bb/extension-recovery.ts";
import { extensionProtocolEntry } from "./src/adapters/bb/extension-provider.ts";
import { createExtensionStore } from "./src/adapters/bb/extension-store.ts";
import { createExtensionRpc, createExtensionRpcHandlers } from "./src/adapters/bb/extension-rpc.ts";
// S16
import { EDIT_SNAPSHOT_ENDPOINT } from "./src/core/edit-session.ts";
import { createEditHostClient } from "./src/adapters/bb/edit-host-client.ts";
import { createEditOperations } from "./src/adapters/bb/edit-operations.ts";
import { createEditStore } from "./src/adapters/bb/edit-store.ts";
import { randomUUID } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createAgentGrants } from "./src/adapters/bb/agent-grants.ts";
import { registerAgentTools } from "./src/adapters/bb/agent-tools.ts";
import { registerCli } from "./src/adapters/bb/cli.ts";
import { createArchiveRuntime, type ArchiveRuntime } from "./src/adapters/bb/archive-runtime.ts";
import { createEndpoints } from "./src/adapters/bb/endpoints.ts";
import { createProfileOperations } from "./src/adapters/bb/profile-ops.ts";
import { createProtocolRegistry } from "./src/adapters/bb/protocol-registry.ts";
import { createFtpProtocol } from "./src/adapters/bb/ftp-endpoint.ts";
import { s3Protocol } from "./src/adapters/bb/s3-endpoint.ts";
import { createSmbProtocol } from "./src/adapters/bb/smb-endpoint.ts";
import { createSmbHost } from "./src/adapters/bb/smb-host.ts";
import { webdavProtocol } from "./src/adapters/bb/webdav-endpoint.ts";
import { createProfileStore } from "./src/adapters/bb/profile-store-sqlite.ts";
import { createVaultClient } from "./src/adapters/bb/vault-client.ts";
import { createSqliteJobStore } from "./src/adapters/bb/job-store-sqlite.ts";
import { MIGRATIONS } from "./src/adapters/bb/migrations.ts";
import { createOperations, createRpcHandlers, refusal } from "./src/adapters/bb/rpc-handlers.ts";
import type { JobStore } from "./src/core/job-store.ts";
import { CommanderError } from "./src/core/errors.ts";
import { JobRunner } from "./src/core/job-runner.ts";
import { installNativeSha256 } from "./src/adapters/bb/native-sha256.ts";
import { revalidate, type PlannerDeps } from "./src/core/planner.ts";
import { createSqliteScanStore } from "./src/adapters/bb/scan-store-sqlite.ts";
import { ScanRunner } from "./src/core/scan-job.ts";
import { rpcSchemas } from "./src/core/wire/rpc.ts";

export const rpcContract = defineRpcContract(rpcSchemas);
export default function activate(
  bb: BbPluginApi,
  toolchain: typeof resolveExtensionToolchain = resolveExtensionToolchain,
  recoveryClock?: RecoveryClock,
) {
  installNativeSha256();
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const extensionHost = createExtensionHost({
    ...toolchain(), spawn: spawnExtensionProcess, clock: extensionClock, limits: DEFAULT_HOST_LIMITS,
  });
  // The SDK locates its database inside this plugin's data directory.
  const extensions = createExtensionStore({
    db, dataDir: db.memory ? null : dirname(db.name), host: extensionHost, recoveryClock,
    onRecoveryFailure: (reason) => bb.log.warn(`Commander extension storage recovery failed: ${reason}`),
  });
  // S16: recover durable edit sessions and receive queue receipts in the same database.
  const editStore = createEditStore(db);
  const store = createSqliteJobStore(db, editStore);
  const scanStore = createSqliteScanStore(db);
  const scans = new ScanRunner(randomUUID, scanStore);
  // S14: set below; null where the helper does not exist (anything but macOS arm64) or failed to prepare.
  let archives: ArchiveRuntime | null = null;
  const kv = bb.storage.kv;
  const grants = createAgentGrants(kv);
  // S24: connection profiles; the protocols with a provider are registered below.
  let invalidateEndpoint: (id: string) => Promise<void> = async () => {};
  // The protocols that have a provider: one entry each (stage 2b); anything not listed answers `unsupported`.
  const protocols = createProtocolRegistry([s3Protocol, createSmbProtocol(createSmbHost(bb)), createFtpProtocol(kv), webdavProtocol], {
    get(kind) {
      const ext = extensions.provider(kind);
      const contribution = ext?.manifest.contributes.providers?.find((item) => item.kind === kind);
      if (!ext || !contribution) return undefined;
      return extensionProtocolEntry(ext, contribution, {
        call: (ref, method, params, signal, options) => extensions.callVersion(ref.id, ref.version, method, params, signal, options),
        acquire: (lifetime) => extensions.acquire(ext.id, ext.providerRevision, lifetime),
      });
    },
    kinds: () => extensions.list().flatMap((ext) => ext.active ? ext.manifest.contributes.providers?.map(({ kind }) => kind) ?? [] : []),
  });
  let endpointsRef: { forget(id: string): void } | null = null;
  const profiles = createProfileOperations({
    store: createProfileStore(db), vault: createVaultClient({ callRpc: (call) => bb.sdk.plugins.callRpc(call) }), grants, checker: protocols.checker, protocols,
    matrixFor: (protocol) => protocols.get(protocol)?.capabilities,
    now: () => new Date(), uuid: randomUUID, generation: () => randomUUID().replaceAll("-", ""),
    onInvalidate: (id) => invalidateEndpoint(id),
    onSecretChanged: (id) => endpointsRef?.forget(id),
    onChange: () => { if (!disposed) bb.realtime.publish("commander", { kind: "endpoints", id: "profiles" }); },
    log: (message) => {
      try {
        bb.log.warn(message);
      } catch {
        // Logging must not fail a profile call.
      }
    },
  });
  const endpoints = createEndpoints(bb, () => archives?.manager ?? null, { views: profiles.endpointViews, has: profiles.has, profile: profiles.profile, secret: profiles.secretFor, registry: protocols });
  endpointsRef = endpoints;
  const planner: PlannerDeps = {
    provider: endpoints.provider,
    protectedPathsFor: endpoints.protectedPathsFor,
    limits: { maxItems: 100_000, maxDepth: 64 },
    now: () => new Date(),
    uuid: randomUUID,
  };
  const publish = (kind: "job" | "dir" | "endpoints" | "archive-password", id: string) => bb.realtime.publish("commander", { kind, id });
  if (process.platform === "darwin" && process.arch === "arm64") {
    archives = createArchiveRuntime({
      bb, db, jobs: store, kv, sourceProvider: endpoints.provider,
      publishPassword: (id) => publish("archive-password", id),
    });
  }
  let disposed = false;
  const live = new Set<string>();
  const runnerStore: JobStore = {
    ...store,
    async update(id, patch, expected) {
      const changed = await store.update(id, patch, expected);
      if (changed && patch.state) {
        if (patch.state === "running" || patch.state === "awaiting_decision") live.add(id);
        else if (patch.state !== "cancel_requested") live.delete(id);
      }
      return changed;
    },
  };
  // S16: the snapshot provider exists only inside the queue and editor.
  const editHost = createEditHostClient(bb);
  const editProvider = editHost.provider();
  const queuePlanner = {
    ...planner,
    provider: (endpoint: string) => endpoint === EDIT_SNAPSHOT_ENDPOINT ? editProvider : planner.provider(endpoint),
  };
  const editShutdown = new AbortController();
  let editSweep: ReturnType<typeof setInterval> | undefined;
  const sweepEdits = () => void edit.sweep(editShutdown.signal).catch(() => {
    if (!disposed) bb.log.error("Commander edit cleanup failed");
  });
  const runner = new JobRunner({
    ...queuePlanner,
    store: runnerStore,
    withConnections: endpoints.withConnections,
    // S24: a plan on a profile whose target changed (or that is gone) never runs.
    revalidate: async (plan, signal, context) => {
      profiles.gate(plan, context?.stamps);
      return revalidate(plan, queuePlanner, signal);
    },
    // S14b: archives are built by the helper of the archive runtime, which exists once the service has started.
    packer: {
      stage: (request, signal) => archives
        ? archives.packer.stage(request, signal)
        : Promise.reject(new CommanderError("unsupported", "Archives are unavailable: no helper for this platform", false, "archives_unavailable")),
    },
    onEvent: ({ jobId, kind }) => {
      if (disposed) return;
      publish("job", jobId);
      if (kind !== "state") return;
      void store.get(jobId).then((job) => {
        if (job && ["completed", "failed", "cancelled"].includes(job.state)) void archives?.registry.releaseForJob(job).catch(() => {});
        if (disposed || !job || !["completed", "failed", "cancelled", "unknown"].includes(job.state)) return;
        const { kind, sourceEndpoint, targetEndpoint } = job.plan;
        // S16: release a writeback snapshot after its last queue reference.
        if (sourceEndpoint === EDIT_SNAPSHOT_ENDPOINT) sweepEdits();
        const changed = new Set([targetEndpoint, kind === "copy" ? null : sourceEndpoint]);
        for (const id of changed) if (id !== null) publish("dir", id);
      }).catch(() => {});
    },
  });

  // S16
  const edit = createEditOperations({
    host: editHost, store: editStore, jobs: store, planner: queuePlanner, prepare: endpoints.prepare,
    submit: (plan, request) => runner.submit(plan, { awaitsOwner: false, editWriteBack: request }),
    failure: () => { if (!disposed) bb.log.error("Commander edit cleanup failed"); },
  });
  let recovery: "starting" | "ready" | "failed" = "starting";
  const ops = createOperations({
    endpoints, runner, store, planner, grants, kv, publish: (kind, id) => publish(kind, id),
    scans, extensions,
    get archives() {
      return archives ?? undefined;
    },
    // S16
    edit,
    profiles,
    isManaged: (id) => live.has(id),
    async ready() {
      if (recovery === "failed") throw refusal("conflict", "Commander recovery failed");
      if (disposed || recovery !== "ready") throw refusal("conflict", "Commander jobs are being recovered");
    },
  });

  invalidateEndpoint = async (id) => { endpoints.forget(id); await ops.cancelEndpointJobs(id); };
  bb.background.service("jobs", {
    async start(signal) {
      if (signal.aborted) return;
      // S24: Vault removals queued before a restart are repeated; Vault being down never blocks recovery.
      void profiles.drain(signal).catch(() => undefined);
      try {
        scanStore.interruptRunning();
        try {
          await archives?.init(signal);
        } catch {
          // Archives stay off; everything else keeps working.
          archives = null;
          try {
            bb.log.warn("Commander archives are unavailable");
          } catch {
            // Logging must not fail the recovery.
          }
        }
        await ops.prepareRecovery(signal);
        await runner.recover();
        if (signal.aborted || disposed) return;
        recovery = "ready";
        // S16: cleanup never blocks recovery or the rest of Commander.
        sweepEdits();
        editSweep = setInterval(sweepEdits, 30_000);
        editSweep.unref();
      } catch {
        if (signal.aborted || disposed) return;
        recovery = "failed";
        bb.log.error("Commander recovery failed");
        throw new Error("Commander recovery failed");
      }
      if (!signal.aborted) {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
    },
  });
  bb.onDispose(async () => {
    disposed = true;
    const viewerShutdown = ops.shutdownViewers();
    // S16
    clearInterval(editSweep);
    editShutdown.abort();
    // Close documents while their extension processes and version leases still exist.
    await viewerShutdown.finally(() => Promise.all([extensionHost.shutdown(), extensions.shutdown()]));
    await edit.shutdown();
    await scans.shutdown();
    await runner.shutdown();
    await archives?.dispose();
    await endpoints.close();
  });

  bb.rpc.register(rpcContract, {
    ...createRpcHandlers(ops), ...createExtensionRpcHandlers(createExtensionRpc(extensions, extensionHost, () => { endpoints.refreshExtensionConnections(); publish("endpoints", "profiles"); })),
  });
  const agentTools = registerAgentTools(bb.agents, ops);
  bb.agents.configure((context) => {
    if (context.origin.pluginId === "imperium") return { tools: [], skills: [] };
    return { tools: agentTools, skills: ["commander"] };
  });

  registerCli(bb.cli, ops);
}
