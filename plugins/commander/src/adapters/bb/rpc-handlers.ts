import type { ExtensionStore } from "./extension-store.ts";
import { createViewerOperations, ViewerReadConsentError } from "./viewer-operations.ts";
import { extensionFailed } from "./extension-process.ts";
// S16
import { checkEditSize } from "../../core/edit-source.ts";
import { EDIT_SNAPSHOT_ENDPOINT } from "../../core/edit-session.ts";
import type { EditOperations } from "./edit-operations.ts";
import { search, searchCandidates, SearchConsentError, type SearchContext, type SearchHit, type SearchQuery } from "../../core/search.ts";
import { MAX_RESPONSE_BYTES } from "../../core/preview.ts";
import { createHash } from "node:crypto";
import { experimental_PluginRpcRefusal, type ExperimentalPluginRpcHandlersWithContext, type PluginKvStorage } from "@get-bb/plugin-sdk";
import { checksum, compareDirs, compareFiles, estimateRead, scanDir, scanFile } from "../../core/compare.ts";
import { CommanderError, isCommanderError, type ErrorCode, type ErrorReason } from "../../core/errors.ts";
import type { JobRunner } from "../../core/job-runner.ts";
import type { AgentJobStore } from "../../core/job-store.ts";
import { entryFingerprint, type EndpointId, type Entry, type Fingerprint, type Initiator, type JobState, type OperationJob, type OperationPlan, type ResourceRef } from "../../core/model.ts";
import { matches } from "../../core/proof.ts";
import type { ScanContext, ScanRunner } from "../../core/scan-job.ts";
import { entryName, readForView, replyFor } from "../../core/preview.ts";
import { parent } from "../../core/path.ts";
import { toBig } from "../../core/size.ts";
import { authorize, REQUIRED } from "../../core/permissions.ts";
import { buildPlan, revalidate, type PlannerDeps } from "../../core/planner.ts";
import { LIST_PAGE_MAX } from "../../core/provider.ts";
import { buildSyncPlan } from "../../core/sync.ts";
import { UiState, rpcSchemas, type extensionRpcSchemas, type AgentGrant, type DamagedJob, type GrantKey, type RpcInput, type ScanEstimateView, type ScanJobView, type ScanResult } from "../../core/wire/rpc.ts";
import { SFTP_REFUSALS, SftpRefusal } from "../../core/wire/remote-hub-sftp.ts";
import { covers, coversEndpoint, type EffectiveGrant, type createAgentGrants } from "./agent-grants.ts";
import type { Endpoints } from "./endpoints.ts";
import { VaultError } from "./vault-client.ts";
import { parseProfileEndpoint, type ProfileOperations } from "./profile-ops.ts";
import { scanJobView } from "./scan-store-sqlite.ts";

const owner = { kind: "owner" } as const;
const stateKey = (threadId?: string) => threadId === undefined ? "ui-state" : "ui-state:thread:" + threadId;
const maxPlanBytes = 16 * 1024 * 1024;
const maxPlans = 128;
const maxAgentPlanBytes = 4 * 1024 * 1024;
const maxThreadPlans = 32;
const maxAgentPlanItems = 10_000;
const maxThreadApprovals = 16;
const maxApprovals = 256;
const lifetime = 30 * 60 * 1000;
const activeStates = ["pending", "running", "awaiting_decision", "cancel_requested", "interrupted"] as const;

export function refusal(code: experimental_PluginRpcRefusal["code"], message: string) {
  return new experimental_PluginRpcRefusal({ code, message });
}

export function publicError(error: unknown) {
  if (error instanceof ViewerReadConsentError) return refusal("forbidden",
    error.estimate ? JSON.stringify({ code: "viewer_read_consent", ...error.estimate }) : error.message);
  if (error instanceof SearchConsentError) return refusal("forbidden", JSON.stringify({
    code: error.code, message: error.message,
  }));
  if (error instanceof experimental_PluginRpcRefusal) return error;
  if (error instanceof SftpRefusal) return refusal(SFTP_REFUSALS[error.code], error.code);
  // S24: a Vault that does not answer is retryable and reported as a conflict; a missing secret is invalid.
  if (error instanceof VaultError) return refusal(error.reason === "credential_unavailable" ? "conflict" : "invalid", JSON.stringify(error.toShape()));
  if (!isCommanderError(error)) return refusal("invalid", "Commander operation failed");
  // S16
  if (error.code === "permission_denied" && error.message === "Path is outside the agent's grant") {
    return refusal("forbidden", error.message);
  }
  const code = error.code === "permission_denied" || error.code === "read_only" || error.code === "consent_required"
    || error.code === "host_key_rejected" ? "forbidden"
    : error.code === "not_found" ? "not_found"
    : error.code === "changed_since_plan" || error.code === "already_exists" ? "conflict" : "invalid";
  return refusal(code, JSON.stringify(error.toShape()));
}

function damaged(job: OperationJob): DamagedJob | null {
  return job.state === "unknown" && job.error?.code === "internal" && job.error.message === "Stored job is damaged"
    ? { id: job.id, state: "unknown", damaged: true, message: "Stored job is damaged", createdAt: job.createdAt }
    : null;
}

function ownedBy(initiator: Initiator, jobInitiator: Initiator) {
  return initiator.kind === "owner" ? jobInitiator.kind === "owner"
    : jobInitiator.kind === "agent" && initiator.threadId === jobInitiator.threadId;
}

function refs(plan: OperationPlan): string[] {
  // S13: deletion does not write to the opposite endpoint, but still needs its absence proof.
  return [...new Set([plan.sourceEndpoint, plan.targetEndpoint, ...plan.items.flatMap(
    ({ requireAbsent }) => requireAbsent ? [requireAbsent.endpoint] : [],
  )].filter((id): id is string => id !== null && id !== EDIT_SNAPSHOT_ENDPOINT))];
}

function autoRunAllowed(plan: OperationPlan, initiator: Initiator, grants: AgentGrant[]) {
  if (!authorize(initiator, plan, grants).ok || REQUIRED[plan.kind].includes("delete")) return false;
  const mayOverwrite = plan.conflictPolicy === "overwrite" || plan.conflictPolicy === "overwriteIfNewer";
  // The runner can stage a sibling of a destination or choose a free sibling on conflict.
  // A grant for the destination leaf alone cannot authorize that.
  return plan.items.every(({ target }) => {
    if (!target) return true;
    if (mayOverwrite && !covers(grants, target, "delete")) return false;
    const directory = parent(target.path);
    return directory !== null && covers(grants, { endpoint: target.endpoint, path: directory }, "write");
  });
}

function effectiveGrants<T extends AgentGrant>(rows: T[], endpoint: string): T[] {
  // S14b: only a row that names the archive reaches it; threadRows adds such a row for an agent with read on the
  // archive file, and a "*" row never covers an archive: endpoint.
  if (endpoint.startsWith("archive:")) return rows.filter((row) => row.endpoint === endpoint);
  // SFTP lstat protects the final component only. An intermediate link may leave
  // a lexical subdirectory, so only a grant covering the whole remote root applies.
  return endpoint.startsWith("sftp:") ? rows.filter((row) => row.scope.segments.length === 0) : rows;
}

/**
 * Reconciling an unknown item may remove a temporary file beside its target, so the agent
 * needs write on that directory, as an automatic run does. Without it nothing is reconciled.
 */
function unknownTargetsWritable(rows: AgentGrant[], job: OperationJob) {
  return job.items.every(({ outcome }, index) => {
    const target = job.plan.items[index].target;
    if (outcome !== "unknown" || !target) return true;
    const directory = parent(target.path);
    return directory !== null && covers(rows, { endpoint: target.endpoint, path: directory }, "write");
  });
}

export function operationGrants(rows: EffectiveGrant[], plan: OperationPlan): AgentGrant[] {
  return [...new Set(refs(plan))].flatMap((endpoint) => effectiveGrants(rows, endpoint)
    .filter((row) => coversEndpoint(row, endpoint))
    .map(({ except: _except, ...row }) => ({ ...row, endpoint })));
}

function canObserve(rows: AgentGrant[], ref: ResourceRef) {
  const grants = effectiveGrants(rows, ref.endpoint);
  return covers(grants, ref, "observe") || covers(grants, ref, "read");
}

export function createOperations(deps: {
  endpoints: Endpoints;
  runner: JobRunner;
  store: AgentJobStore;
  planner: PlannerDeps;
  grants: ReturnType<typeof createAgentGrants>;
  kv: PluginKvStorage;
  publish(kind: "job" | "dir" | "endpoints", id: string): void;
  ready(): Promise<void>;
  isManaged(id: string): boolean;
  scans: ScanRunner;
  archives?: import("./archive-runtime.ts").ArchiveRuntime;
  // S16
  edit?: EditOperations;
  // S24: the owner's connection profiles; the drain repeats queued Vault removals after each profile call.
  profiles?: ProfileOperations;
  extensions?: ExtensionStore;
}) {
  const { endpoints, runner, store, planner, grants, kv, publish } = deps;
  const viewers = deps.extensions && createViewerOperations(deps.extensions);
  const requireViewers = () => {
    if (!viewers) throw extensionFailed("store_busy");
    return viewers;
  };
  const plans = new Map<string, { plan: OperationPlan; bytes: number; created: number }>();
  const archiveEstimates = new Map<string, { request: string; version: Fingerprint; expires: number }>();
  const scanEstimates = new Map<string, {
    initiator: Initiator; request: string; snapshot: string; expires: number;
  }>();
  // S11: a client can cancel even before receiving the scan id. Terminal
  // receipts and early cancellations survive request reordering for ten minutes.
  type SearchRequest = {
    controller: AbortController;
    digest?: string;
    attempt?: Promise<ScanEstimateView | ScanJobView>;
    pending: boolean;
    scanId?: string;
    expires: number;
  };
  const searchRequests = new Map<string, SearchRequest>();
  const searchReceiptLifetime = 600_000;
  const searchReceiptLimit = 256;
  const cancelledSearch = () => new CommanderError("cancelled", "Search cancelled");

  function searchRequest(id: string, initiator: Initiator): SearchRequest {
    const key = JSON.stringify([initiator.kind, initiator.kind === "agent" ? initiator.threadId : null, id]);
    const now = Date.now();
    for (const [key, item] of searchRequests) {
      if (now >= item.expires && !item.pending &&
          (!item.scanId || deps.scans.get(item.scanId)?.state !== "running")) searchRequests.delete(key);
    }
    const found = searchRequests.get(key);
    if (found) return found;
    if (searchRequests.size >= searchReceiptLimit) throw refusal("conflict", "Search request pool is full");
    const entry: SearchRequest = { controller: new AbortController(), pending: false, expires: now + searchReceiptLifetime };
    searchRequests.set(key, entry);
    return entry;
  }
  let accessQueue: Promise<unknown> = Promise.resolve();

  function serializeAccess<T>(action: () => Promise<T>): Promise<T> {
    const result = accessQueue.then(action);
    accessQueue = result.catch(() => {});
    return result;
  }

  // S13: reserve the whole batch so a sync preview never returns an evicted ticket.
  function remember(plan: OperationPlan, ...batch: OperationPlan[]) {
    const additions = [plan, ...batch].map((plan) => ({ plan, bytes: Buffer.byteLength(JSON.stringify(plan)) }));
    const bytes = additions.reduce((total, entry) => total + entry.bytes, 0);
    const countAdded = additions.length;
    const initiator = plan.initiator;
    const agent = initiator.kind === "agent";
    const actorLimit = agent ? maxThreadPlans : maxPlans;
    const actorBytesLimit = agent ? maxAgentPlanBytes : maxPlanBytes;
    if (bytes > actorBytesLimit) throw refusal("invalid", "Operation plan exceeds the storage limit");
    const now = Date.now();
    const own: [string, number][] = [];
    let otherCount = 0;
    let otherBytes = 0;
    for (const [id, entry] of plans) {
      if (now - entry.created > lifetime) plans.delete(id);
      else if (ownedBy(initiator, entry.plan.initiator)) own.push([id, entry.bytes]);
      else if (agent && entry.plan.initiator.kind === "agent") {
        otherCount++;
        otherBytes += entry.bytes;
      }
    }
    if (otherCount + countAdded > maxPlans || otherBytes + bytes > maxPlanBytes) {
      throw refusal("conflict", "Agent plan pool is full");
    }
    let ownBytes = own.reduce((total, [, size]) => total + size, 0);
    for (let index = 0; index < own.length; index++) {
      const count = own.length - index;
      if (count + countAdded <= actorLimit && ownBytes + bytes <= actorBytesLimit
        && otherCount + count + countAdded <= maxPlans && otherBytes + ownBytes + bytes <= maxPlanBytes) break;
      const [id, size] = own[index];
      plans.delete(id);
      ownBytes -= size;
    }
    for (const { plan, bytes } of additions) {
      // S24: the plan is stamped with the target generation of each profile it touches.
      deps.profiles?.stamp(plan);
      plans.set(plan.id, { plan: structuredClone(plan), bytes, created: now });
    }
    // S24: stamps of plans that are gone from memory and have no unfinished job are dropped.
    deps.profiles?.sweepStamps([...plans.keys()]);
  }

  /**
   * The grant rows of an agent thread plus one read-only row for every open archive whose file the thread may read
   * (S14b): the archive shows the thread what the file's read grant already shows it.
   */
  /** The provider an initiator reads through: an agent never sees what needs a password inside an archive. */
  function readProvider(initiator: Initiator, endpoint: string) {
    if (initiator.kind === "agent" && endpoint.startsWith("archive:") && deps.archives) {
      try {
        return deps.archives.manager.agentProvider(endpoint.slice("archive:".length));
      } catch (error) {
        // An archive opened out of an encrypted entry is the owner's alone, whatever grant row the agent holds.
        if (isCommanderError(error) && error.code === "permission_denied") throw refusal("forbidden", "Path is outside the agent's grant");
        throw error;
      }
    }
    return endpoints.provider(endpoint);
  }

  /** The planner that reads through the same provider an initiator reads with: one door to archives for an agent. */
  const plannerFor = (initiator: Initiator): PlannerDeps => ({ ...planner, provider: (id: EndpointId) => readProvider(initiator, id) });

  async function threadRows(threadId: string): Promise<AgentGrant[]> {
    const rows = await grants.forThread(threadId);
    const manager = deps.archives?.manager;
    if (!manager) return rows;
    const extra: AgentGrant[] = [];
    // An archive inside an archive is reached through the row of the one it lies in, so the rows grow until none is new.
    for (let changed = true; changed;) {
      changed = false;
      for (const view of manager.views()) {
        if (extra.some((row) => row.endpoint === view.id)) continue;
        // An archive the owner opened from an encrypted entry (at any link of the chain) is the owner's alone.
        if (manager.sourceEncrypted(view.id.slice("archive:".length))) continue;
        const source = manager.sourceOf(view.id.slice("archive:".length));
        if (source && covers(effectiveGrants([...rows, ...extra], source.endpoint), source, "read")) {
          extra.push({ threadId, endpoint: view.id, scope: { segments: [] }, permissions: ["observe", "read"] });
          changed = true;
        }
      }
    }
    return [...rows, ...extra];
  }

  async function requireJob(id: string, initiator?: Initiator) {
    const job = await store.get(id);
    if (!job || initiator?.kind === "agent" && job.plan.sourceEndpoint === EDIT_SNAPSHOT_ENDPOINT) {
      throw refusal("not_found", "Job not found");
    }
    if (initiator && !ownedBy(initiator, job.plan.initiator)) throw refusal("forbidden", "Job belongs to another initiator");
    if (damaged(job)) throw refusal("invalid", "Stored job is damaged");
    return job;
  }

  async function pending(id: string, digest: string) {
    const job = await requireJob(id);
    if (job.plan.digest !== digest) throw refusal("conflict", "Plan digest does not match");
    if (!job.awaitsOwner || job.state !== "pending") throw refusal("conflict", "Job is no longer awaiting approval");
    return job;
  }

  async function checkRead(initiator: Initiator, ref: ResourceRef) {
    if (initiator.kind === "owner") return;
    const rows = effectiveGrants(await threadRows(initiator.threadId), ref.endpoint);
    if (!covers(rows, ref, "read")) throw refusal("forbidden", "Path is outside the agent's grant");
  }

  async function checkMetadata(initiator: Initiator, ref: ResourceRef) {
    if (initiator.kind === "owner") return;
    if (!canObserve(await threadRows(initiator.threadId), ref)) {
      throw refusal("forbidden", "Path is outside the agent's grant");
    }
  }

  async function uncoveredJobs(jobs: OperationJob[]) {
    const grantsByThread = new Map<string, AgentGrant[]>();
    const uncovered: OperationJob[] = [];
    for (const job of jobs) {
      const { initiator } = job.plan;
      if (initiator.kind !== "agent" || job.awaitsOwner || store.hasOwnerApproval(job.id)) continue;
      let rows = grantsByThread.get(initiator.threadId);
      if (!rows) {
        rows = await threadRows(initiator.threadId);
        grantsByThread.set(initiator.threadId, rows);
      }
      if (!autoRunAllowed(job.plan, initiator, operationGrants(rows, job.plan))) uncovered.push(job);
    }
    return uncovered;
  }

  async function recoverLocalCopies(endpoint: string, signal: AbortSignal) {
    if (!endpoint.startsWith("host:")) return;
    // The startup service owns the initial recovery pass.
    if (!await deps.ready().then(() => true, () => false)) return;
    await serializeAccess(async () => {
      signal.throwIfAborted();
      // A job over this host and other BB hosts waits while any of them is offline (S26); once this host is back, it goes on if
      // every other host of the job can be prepared too. Jobs that involve anything but BB hosts keep to the startup pass.
      const candidates = (await store.list({ states: ["interrupted"], limit: Number.MAX_SAFE_INTEGER })).filter(({ plan }) =>
        (plan.kind === "copy" || plan.kind === "move") && refs(plan).includes(endpoint) && refs(plan).every((id) => id.startsWith("host:")));
      const jobs: OperationJob[] = [];
      for (const job of candidates) {
        const others = [...new Set(refs(job.plan))].filter((id) => id !== endpoint);
        const ready = await Promise.allSettled(others.map((id) => endpoints.prepare([id], signal)));
        if (ready.every(({ status }) => status === "fulfilled")) jobs.push(job);
      }
      signal.throwIfAborted();
      if (!jobs.length) return;
      const uncovered = new Set((await uncoveredJobs(jobs)).map(({ id }) => id));
      signal.throwIfAborted();
      const ids = jobs.filter(({ id }) => !uncovered.has(id)).map(({ id }) => id);
      if (ids.length) await runner.recover(ids);
    });
  }

  const cancellable: ReadonlySet<JobState> = new Set(activeStates);
  async function requestCancel(job: OperationJob) {
    let current: OperationJob | null = job;
    while (current && cancellable.has(current.state)) {
      // S13: an owner deletion can be created already paused, with no running transition
      // to register it as live. A paused delete has no staging to reconcile before cancellation.
      const pausedSyncDelete = current.state === "awaiting_decision" && current.plan.kind === "delete"
        && current.plan.initiator.kind === "owner" && current.plan.syncId !== undefined;
      if (current.state === "pending" || deps.isManaged(current.id) || pausedSyncDelete) {
        await runner.cancel(current.id);
        return;
      }
      if (current.state === "cancel_requested") {
        runner.signalRecoveryCancellation(current.id);
        return;
      }
      // A persisted job may have a checkpoint from a previous process.
      // Preserve it and let recovery reconcile in cancellation mode.
      if (await store.update(current.id, {
        state: "cancel_requested", pendingConflict: null, updatedAt: planner.now().toISOString(),
      }, current.state)) {
        runner.signalRecoveryCancellation(current.id);
        publish("job", current.id);
        return;
      }
      current = await store.get(current.id);
    }
  }

  async function changeGrants(threadId: string, update: () => Promise<void>) {
    const cancellations = await serializeAccess(async () => {
      await update();
      deps.scans.cancelAgent(threadId);
      const active = await store.list({ states: [...activeStates],
        threadId, limit: Number.MAX_SAFE_INTEGER });
      return uncoveredJobs(active);
    });
    const results = await Promise.allSettled(cancellations.map(requestCancel));
    if (results.some(({ status }) => status === "rejected")) {
      throw refusal("conflict", "Grant updated but job cancellation could not be confirmed");
    }
    return {};
  }

  async function jobPage({ states, limit, cursor }: RpcInput<"job_list">, threadId?: string) {
    if (states?.includes("unknown")) return store.listUnknownPage({ states, limit, cursor, threadId });
    return { jobs: await store.list({ states, limit, threadId }) };
  }

  /**
   * Does reading these endpoints cost the network (and so need the owner's confirmed estimate)? Decided by the provider that
   * was prepared for each endpoint (its kind: BB hosts and archive copies are local, every other kind is remote), never by
   * the endpoint list or the id: the list can come back empty when Remote Hub does not answer, and the id says nothing.
   * Call it after `prepare`; an endpoint that has no provider is refused here, before anything is read.
   */
  function anyRemote(ids: readonly string[]): boolean {
    return ids.some((id) => {
      const kind = endpoints.provider(id).endpoint.provider;
      return kind !== "local" && kind !== "archive";
    });
  }

  // S11: use the same metadata digest and single-use estimate as S10.
  async function prepareSearch(input: RpcInput<"scan_start"> & { kind: "search" }, signal: AbortSignal, initiator: Initiator) {
    const provider = readProvider(initiator, input.root.endpoint);
    const remote = anyRemote([input.root.endpoint]);
    const query: SearchQuery = {
      ...input,
      minSize: input.minSize === undefined ? undefined : toBig(input.minSize),
      maxSize: input.maxSize === undefined ? undefined : toBig(input.maxSize),
      limits: { ...input.limits, maxBytesRead: toBig(input.limits.maxBytesRead ?? (remote ? "0" : "1073741824")) },
    };
    let partial = false, visited = 0, planned = 0n;
    const candidates: SearchHit[] = [];
    const digest = createHash("sha256");
    if (remote && query.content) {
      let snapshotBytes = 0;
      const ctx: ScanContext = {
        signal, progress: ({ items = 0 }) => { visited += items; }, markPartial: () => { partial = true; },
      };
      for await (const hit of searchCandidates(query, provider, ctx)) {
        const size = estimateRead([hit.entry]);
        if (planned + size > query.limits.maxBytesRead) {
          partial = true;
          continue;
        }
        const serialized = JSON.stringify(hit);
        snapshotBytes += Buffer.byteLength(serialized);
        if (snapshotBytes > 8 * 1024 * 1024) {
          partial = true;
          break;
        }
        digest.update(serialized);
        planned += size;
        candidates.push(hit);
      }
    }
    return {
      planned: [planned],
      snapshot: [digest.digest("hex"), visited, partial],
      async work(ctx: ScanContext, initiator: Initiator): Promise<ScanResult> {
        let incomplete = partial, pending = 0;
        const remoteContent = remote && !!query.content;
        if (visited) ctx.progress({ items: visited });
        const searchCtx: SearchContext = {
          signal: ctx.signal, remoteConsent: remoteContent && !!input.estimateId,
          matchContent: matchSearchContent,
          progress({ items = 0, bytes }) {
            pending += items;
            if (pending >= 128 || bytes !== undefined) {
              ctx.progress({ items: pending, bytes });
              pending = 0;
            }
          },
          markPartial() { incomplete = true; },
        };
        const hits: SearchHit[] = [];
        const agent = initiator.kind === "agent";
        const limit = agent ? MAX_RESPONSE_BYTES : 4 * MAX_RESPONSE_BYTES;
        let used = 256; // Fixed JSON envelope, status and separators.
        for await (const hit of search(query, () => provider, searchCtx, remoteContent ? candidates : undefined)) {
          hit.entry = { ...hit.entry, linkTarget: null };
          const json = JSON.stringify(hit);
          used += (agent ? Buffer.byteLength(JSON.stringify(json)) - 2 : Buffer.byteLength(json)) + 1;
          if (used > limit) {
            incomplete = true;
            break;
          }
          hits.push(hit);
        }
        if (pending) ctx.progress({ items: pending });
        if (incomplete) ctx.markPartial("Search limit reached");
        return { hits, partial: incomplete };
      },
    };
  }

  // Scan preflight uses metadata only. Work uses the same snapshots so a fresh
  // listing or stat cannot silently raise a remote read budget after approval.
  async function prepareScan(input: RpcInput<"scan_start">, signal: AbortSignal, initiator: Initiator) {
    if (input.kind === "search") return prepareSearch(input, signal, initiator);
    const location = (ref: ResourceRef) => ({ provider: readProvider(initiator, ref.endpoint), path: ref.path });
    if (input.kind === "checksum") {
      const { provider, path } = location(input.ref);
      const expected = await scanFile({ provider, path }, signal);
      return {
        planned: [estimateRead([expected])],
        snapshot: [expected],
        async work(ctx: ScanContext): Promise<ScanResult> {
          const sha256 = await checksum(provider, path, ctx.signal, { ...scanHash(ctx), expected });
          ctx.progress({ items: 1 });
          return { sha256 };
        },
      };
    }

    const left = location(input.left);
    const right = location(input.right);
    if (input.kind === "files") {
      const a = await scanFile(left, signal);
      const b = await scanFile(right, signal);
      return {
        planned: input.mode === "size" || a.size !== b.size ? [0n, 0n] : [estimateRead([a]), estimateRead([b])],
        snapshot: [a, b],
        async work(ctx: ScanContext): Promise<ScanResult> {
          const comparison = await compareFiles(left, right, input.mode, ctx.signal, { ...scanHash(ctx), expected: [a, b] });
          ctx.progress({ items: 1 });
          return { comparison };
        },
      };
    }

    const a = await scanDir(left, input.limit, signal);
    const b = await scanDir(right, input.limit, signal);
    return {
      planned: input.by === "sha256" ? [estimateRead(a.entries), estimateRead(b.entries)] : [0n, 0n],
      snapshot: [a, b],
      async work(ctx: ScanContext): Promise<ScanResult> {
        const equal: [Entry, Entry][] = [];
        const diff = await compareDirs(left, right, input, ctx.signal, {
          ...scanHash(ctx), listings: [a, b], onItem: () => ctx.progress({ items: 1 }),
          onEqual: (left, right) => equal.push([left, right]),
        });
        if (diff.partial) ctx.markPartial("Directory entry limit reached");
        return { ...diff, equal };
      },
    };
  }

  // S14a: every archive is copied to the server, so every open needs the owner's confirmed, one-time estimate.
  // (No source is treated as "the server's own machine" until that is proven; the estimate then costs one click.)
  async function openArchive(
    source: ResourceRef, input: { estimateOnly?: boolean | undefined; estimateId?: string | undefined }, initiator: Initiator,
    signal: AbortSignal, resumeId: string | null,
  ) {
    const { estimateOnly, estimateId } = input;
    if (!deps.archives) throw new CommanderError("unsupported", "Archives are unavailable: no helper for this platform", false, "archives_unavailable");
    // An agent opens an archive only with read on the archive file; the owner's password dialog is never offered to it.
    if (initiator.kind === "agent" && !covers(effectiveGrants(await threadRows(initiator.threadId), source.endpoint), source, "read")) {
      throw refusal("forbidden", "Path is outside the agent's grant");
    }
    // The source's own endpoint is prepared first, so a resumed archive reads through a ready provider.
    await endpoints.prepare([source.endpoint], signal);
    const entry = await readProvider(initiator, source.endpoint).stat(source.path, signal);
    if (!entry) throw new CommanderError("not_found", "The archive file does not exist");
    if (entry.kind !== "file") throw new CommanderError("invalid_path", "The archive must be a regular file");
    // An archive inside an encrypted entry needs the owner's password: an agent is refused before any estimate.
    if (initiator.kind === "agent" && entry.encrypted === true) {
      throw new CommanderError("auth_failed", "The archive is encrypted: an agent cannot enter a password", false, "password_required");
    }
    const request = JSON.stringify({ source, resumeId, by: initiator });
    if (estimateOnly) {
      const now = Date.now();
      for (const [id, item] of archiveEstimates) if (now >= item.expires) archiveEstimates.delete(id);
      if (archiveEstimates.size >= 32) throw refusal("conflict", "Archive estimate pool is full");
      const id = planner.uuid();
      archiveEstimates.set(id, { request, version: entryFingerprint(entry), expires: now + 600_000 });
      return { estimateId: id, bytesPlanned: entry.size, source };
    }
    if (!estimateId) throw refusal("forbidden", "A remote archive requires a confirmed estimate");
    const estimate = archiveEstimates.get(estimateId);
    if (!estimate || Date.now() >= estimate.expires) {
      archiveEstimates.delete(estimateId);
      throw refusal("forbidden", "Archive estimate is missing or expired");
    }
    if (estimate.request !== request) throw refusal("forbidden", "Archive estimate does not match the request");
    archiveEstimates.delete(estimateId);
    if (!matches(entryFingerprint(entry), estimate.version)) {
      throw refusal("conflict", "Archive changed; estimate again");
    }
    // The confirmed version travels into the copy and is checked there before the first byte is read.
    const expect = estimate.version;
    const owner = initiator.kind === "owner";
    return resumeId ? deps.archives.manager.resume(resumeId, signal, { owner, expect })
      : deps.archives.manager.open(source, signal, { owner, expect });
  }

  function requireScanEstimate(id: string, initiator: Initiator, request: string) {
    const estimate = scanEstimates.get(id);
    if (!estimate || Date.now() >= estimate.expires) {
      scanEstimates.delete(id);
      throw refusal("forbidden", "Scan estimate is missing or expired");
    }
    if (!ownedBy(initiator, estimate.initiator) || estimate.request !== request) {
      throw refusal("forbidden", "Scan estimate does not match the request");
    }
    return estimate;
  }

  async function checkScanRead(initiator: Initiator, paths: ResourceRef[]) {
    if (initiator.kind === "owner") return;
    const rows = await threadRows(initiator.threadId);
    if (paths.some((ref) => !covers(effectiveGrants(rows, ref.endpoint), ref, "read"))) {
      throw refusal("forbidden", "Path is outside the agent's grant");
    }
  }

  async function startScan(input: RpcInput<"scan_start">, initiator: Initiator, signal: AbortSignal,
    onStarted?: (id: string) => void, estimateScope?: "edit") {
    signal.throwIfAborted();
    const paths = input.kind === "search" ? [input.root]
      : input.kind === "checksum" ? [input.ref] : [input.left, input.right];
    const ids = [...new Set(paths.map(({ endpoint }) => endpoint))];
    await checkScanRead(initiator, paths);
    await deps.ready();
    // Preparing a connection reads no file content; the kind of what was prepared decides whether an estimate is needed.
    await endpoints.prepare(ids, signal);
    const remote = anyRemote(ids);
    const { estimateId, estimateOnly, ...scan } = input;
    const request = JSON.stringify(estimateScope ? { scope: estimateScope, scan } : scan);
    if (!estimateOnly && remote && !estimateId && input.kind === "search" && input.content) {
      throw new SearchConsentError();
    }
    if (!estimateOnly && remote && !estimateId && input.kind !== "search") {
      throw refusal("forbidden", "A remote scan requires a confirmed estimate");
    }
    if (!estimateOnly && estimateId) requireScanEstimate(estimateId, initiator, request);
    const { planned, snapshot, work } = await prepareScan(input, signal, initiator);
    const bytes = planned.reduce((total, count) => total + count, 0n);
    // S16: the checksum preflight only measures the prospective editor copy.
    if (estimateScope === "edit") checkEditSize(bytes.toString());
    const snapshotDigest = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
    return serializeAccess(async () => {
      await checkScanRead(initiator, paths);
      await deps.ready();
      signal.throwIfAborted();
      if (estimateOnly) {
        const now = Date.now();
        for (const [id, estimate] of scanEstimates) {
          if (now >= estimate.expires) scanEstimates.delete(id);
        }
        // Keep estimate issuance bounded and prevent agents from evicting owner estimates.
        const ownPool = [...scanEstimates].filter(([, item]) => item.initiator.kind === initiator.kind);
        const poolLimit = initiator.kind === "owner" ? 32 : 64;
        if (ownPool.length >= poolLimit) throw refusal("conflict", "Scan estimate pool is full");
        if (initiator.kind === "agent" && ownPool.filter(([, item]) => ownedBy(initiator, item.initiator)).length >= 16) {
          throw refusal("conflict", "Thread scan estimate pool is full");
        }
        const id = planner.uuid();
        scanEstimates.set(id, { initiator, request, snapshot: snapshotDigest, expires: now + 600_000 });
        const byEndpoint = new Map<string, bigint>();
        paths.forEach(({ endpoint }, index) => {
          byEndpoint.set(endpoint, (byEndpoint.get(endpoint) ?? 0n) + planned[index]);
        });
        return { estimateId: id, bytesPlanned: bytes.toString(),
          bytesByEndpoint: [...byEndpoint].map(([endpoint, count]) => ({ endpoint, bytesPlanned: count.toString() })) };
      }
      if (estimateId) {
        const estimate = requireScanEstimate(estimateId, initiator, request);
        scanEstimates.delete(estimateId);
        if (estimate.snapshot !== snapshotDigest) throw refusal("conflict", "Scan metadata changed; estimate again");
      }
      const job = deps.scans.start({
        kind: input.kind === "search" ? "search" : input.kind === "checksum" ? "checksum" : "compare",
        initiator, endpoints: ids, bytesPlanned: input.kind === "search" && !(remote && input.content) ? null : bytes,
      }, (ctx) => work(ctx, initiator));
      onStarted?.(job.id);
      return scanJobView(job);
    });
  }

  return {
    // S16
    async edit() {
      await deps.ready();
      if (!deps.edit) throw refusal("not_found", "Commander editor is unavailable");
      return deps.edit;
    },
    async editEstimate({ ref }: RpcInput<"edit_estimate">, signal: AbortSignal) {
      const quote = await startScan({ kind: "checksum", ref, estimateOnly: true }, owner, signal, undefined, "edit");
      if (!("estimateId" in quote)) throw refusal("conflict", "Commander could not estimate the copy");
      return { estimateId: quote.estimateId, endpoint: ref.endpoint, bytesPlanned: quote.bytesPlanned };
    },
    async editOpen(input: RpcInput<"edit_open">, signal: AbortSignal) {
      return (await this.edit()).open(input, signal, (id, ref, entry) => {
        const request = JSON.stringify({ scope: "edit", scan: { kind: "checksum", ref } });
        const estimate = requireScanEstimate(id, owner, request);
        scanEstimates.delete(id);
        const actual = createHash("sha256").update(JSON.stringify([entry])).digest("hex");
        if (estimate.snapshot !== actual) throw refusal("conflict", "Файл изменился — подтвердите новую оценку");
      });
    },
    async endpointsList(initiator: Initiator, signal: AbortSignal) {
      const endpointsList = await endpoints.list(signal);
      if (initiator.kind === "owner") return { endpoints: endpointsList };
      const rows = await threadRows(initiator.threadId);
      // S14a: an agent never sees an archive endpoint or an archive's name, whatever its grants say.
      // S24: an agent sees a network profile's name, never its host and port.
      return { endpoints: endpointsList.filter(({ id }) => !id.startsWith("archive:") && rows.some((grant) => coversEndpoint(grant, id)))
        .map((endpoint) => parseProfileEndpoint(endpoint.id) ? { ...endpoint, machine: endpoint.label } : endpoint) };
    },
    async home(id: string, signal: AbortSignal) {
      await endpoints.prepare([id], signal);
      await recoverLocalCopies(id, signal);
      return { path: endpoints.home(id) };
    },
    async list(input: RpcInput<"dir_list">, initiator: Initiator, signal: AbortSignal) {
      const { ref, cursor, limit } = input;
      await checkMetadata(initiator, ref);
      await endpoints.prepare([ref.endpoint], signal);
      if (initiator.kind === "owner" && cursor === null) await recoverLocalCopies(ref.endpoint, signal);
      return readProvider(initiator, ref.endpoint).list(ref.path, { cursor, limit }, signal);
    },
    async stat(ref: ResourceRef, initiator: Initiator, signal: AbortSignal) {
      await checkMetadata(initiator, ref);
      await endpoints.prepare([ref.endpoint], signal);
      return readProvider(initiator, ref.endpoint).stat(ref.path, signal);
    },
    async openViewer(input: RpcInput<"viewer_open">, audience: Initiator, signal: AbortSignal) {
      const { endpoint, path } = input;
      const ref = { endpoint, path };
      const authorizeRead = () => checkRead(audience, ref);
      await authorizeRead();
      await endpoints.prepare([endpoint], signal);
      return requireViewers().openViewer(input, readProvider(audience, endpoint), authorizeRead, audience.kind, signal);
    },
    viewerWindow: (docId: string, from: number, count: number, signal = new AbortController().signal) =>
      requireViewers().viewerWindow(docId, from, count, signal),
    closeViewer: async (docId: string) => { await viewers?.closeViewer(docId); },
    shutdownViewers: async () => { await viewers?.shutdown(); },
    listExtensions: () => (viewers?.list() ?? []).map(({ id, version, state }) => ({ id, version, state })),
    async read(input: RpcInput<"file_read">, initiator: Initiator, signal: AbortSignal) {
      const { ref, offset, length, mode, expect } = input;
      await checkRead(initiator, ref);
      await endpoints.prepare([ref.endpoint], signal);
      const window = await readForView(readProvider(initiator, ref.endpoint), ref.path,
        { offset: toBig(offset), length, ...(expect ? { expect } : {}) }, signal);
      return replyFor(window, mode, initiator.kind === "agent" ? "agent" : "owner");
    },
    async createPlan(input: RpcInput<"plan_create">, initiator: Initiator, signal: AbortSignal) {
      const limits = initiator.kind === "agent" ? { ...planner.limits, maxItems: maxAgentPlanItems } : planner.limits;
      const paths = [...input.sources];
      if (input.targetDir) paths.push(input.targetDir);
      if (input.kind === "rename" && input.sources[0]) {
        const { endpoint, path } = input.sources[0];
        const directory = parent(path);
        if (directory) paths.push({ endpoint, path: directory });
      }
      const rows = initiator.kind === "agent" ? await threadRows(initiator.threadId) : [];
      const restricted = initiator.kind === "agent" && paths.some((ref) => !canObserve(rows, ref));
      // An archive is never planned over without a grant that reaches it, whatever else the plan reaches.
      if (initiator.kind === "agent" && paths.some((ref) => ref.endpoint.startsWith("archive:") && !canObserve(rows, ref))) {
        throw refusal("forbidden", "Commander planning failed outside the metadata grant");
      }
      // S14b: an agent that extracts from an archive or packs one needs write on the target at planning time.
      if (initiator.kind === "agent" && input.targetDir
          && (input.kind === "pack" || input.sources.some(({ endpoint }) => endpoint.startsWith("archive:")))
          && !covers(effectiveGrants(rows, input.targetDir.endpoint), input.targetDir, "write")) {
        throw refusal("forbidden", "Path is outside the agent's grant");
      }
      // S24: the target generations are read before planning; a profile whose target changed meanwhile gives no plan.
      const generations = deps.profiles?.snapshot({ ids: paths.map(({ endpoint }) => endpoint) });
      try {
        if (input.sources.length > limits.maxItems) throw refusal("invalid", "Selection exceeds the plan item limit");
        await endpoints.prepare(paths.map(({ endpoint }) => endpoint), signal);
        const plan = await buildPlan({ ...input, initiator }, { ...plannerFor(initiator), limits }, signal);
        if (generations) deps.profiles?.verify(generations);
        remember(plan);
        return plan;
      } catch (error) {
        if (restricted) throw refusal("forbidden", "Commander planning failed outside the metadata grant");
        throw error;
      }
    },
    // S13: use the same bounded scan and estimate as directory comparison when remote bytes are needed.
    async createSync(input: RpcInput<"sync_create">, initiator: Initiator, signal: AbortSignal) {
      const { estimateId, ...request } = input;
      const paths = [request.left, request.right];
      const ids = [...new Set(paths.map(({ endpoint }) => endpoint))];
      await checkScanRead(initiator, paths);
      await deps.ready();
      const generations = deps.profiles?.snapshot({ ids });
      await endpoints.prepare(ids, signal);
      const compared = request.by === "sha256" && anyRemote(ids)
        ? await this.scanTool({
          kind: "dirs", left: request.left, right: request.right, by: request.by,
          mtimeToleranceMs: 0, limit: LIST_PAGE_MAX, estimateId,
        }, initiator, signal)
        : undefined;
      if (compared !== undefined && (!compared || !("onlyLeft" in compared))) {
        throw refusal("conflict", "Directory comparison is unavailable");
      }
      const limits = initiator.kind === "agent" ? { ...planner.limits, maxItems: maxAgentPlanItems } : planner.limits;
      const sync = await buildSyncPlan(request, { ...plannerFor(initiator), initiator, limits, compared }, signal);
      return serializeAccess(async () => {
        await checkScanRead(initiator, paths);
        signal.throwIfAborted();
        const [first, ...rest] = [...sync.copies, ...(sync.deletes ? [sync.deletes] : [])];
        if (generations) deps.profiles?.verify(generations);
        if (first) remember(first, ...rest);
        return sync;
      });
    },
    async runPlan({ planId, digest }: RpcInput<"plan_run">, initiator: Initiator, signal: AbortSignal) {
      await deps.ready();
      const entry = plans.get(planId);
      if (!entry || Date.now() - entry.created > lifetime) {
        plans.delete(planId);
        throw refusal("not_found", "Plan is unavailable");
      }
      const { plan } = entry;
      if (!ownedBy(initiator, plan.initiator)) throw refusal("forbidden", "Plan belongs to another initiator");
      if (plan.digest !== digest) throw refusal("conflict", "Plan digest does not match");
      deps.profiles?.gate(plan);
      await endpoints.prepare(refs(plan), signal);
      return serializeAccess(async () => {
        const rows = initiator.kind === "agent" ? await threadRows(initiator.threadId) : [];
        const awaitsOwner = initiator.kind === "agent" && !autoRunAllowed(plan, initiator, operationGrants(rows, plan));
        if (initiator.kind === "agent" && awaitsOwner) {
          const size = store.approvalQueueSize(initiator.threadId);
          if (size.thread >= maxThreadApprovals || size.total >= maxApprovals) {
            throw new CommanderError("limit_exceeded", "Commander approval queue is full");
          }
        }
        // S13: record a stale deletion plan as a conflict before the runner can
        // remove even an unrelated item. Copies keep the runner's per-item checks.
        const checked = plan.syncId && !awaitsOwner ? await revalidate(plan, planner, signal) : undefined;
        const syncDeleteConflict = plan.kind === "delete" && checked?.ok === false ? checked.changed[0] : undefined;
        signal.throwIfAborted();
        if (plans.get(planId) !== entry) throw refusal("conflict", "Plan is no longer available");
        plans.delete(planId);
        return runner.submit(plan, { awaitsOwner, syncDeleteConflict });
      });
    },
    async jobs(input: RpcInput<"job_list">) {
      const page = await jobPage(input);
      return { ...page, jobs: page.jobs.map(jobView) };
    },
    async job(id: string) {
      const job = await store.get(id);
      return job === null ? null : jobView(job);
    },
    async agentJobs(input: RpcInput<"job_list">, threadId: string) {
      const page = await jobPage(input, threadId);
      const rows = await threadRows(threadId);
      return { ...page, jobs: page.jobs.map((job) => agentJobView(job, rows)) };
    },
    async cancel(id: string, initiator: Initiator) {
      const job = await requireJob(id, initiator.kind === "agent" ? initiator : undefined);
      await requestCancel(job);
      return {};
    },
    // S17: план повтора принадлежит запрашивающему, поэтому plan_run проверит его гранты.
    async retry(id: string, initiator: Initiator, signal: AbortSignal) {
      await deps.ready();
      const job = await requireJob(id, initiator.kind === "agent" ? initiator : undefined);
      if (initiator.kind === "agent") {
        // S13: retry revalidates the counterpart, so read access must still cover it.
        await checkScanRead(initiator, job.plan.items.flatMap(({ requireAbsent }) => requireAbsent ? [requireAbsent] : []));
        // Grants are checked on the job's own items before reconciliation may write anything.
        const rows = await threadRows(initiator.threadId);
        if (!authorize(initiator, job.plan, operationGrants(rows, job.plan)).ok || !unknownTargetsWritable(rows, job)) {
          throw refusal("forbidden", "Commander planning failed outside the metadata grant");
        }
      }
      signal.throwIfAborted();
      if (job.plan.sourceEndpoint === EDIT_SNAPSHOT_ENDPOINT) {
        throw refusal("conflict", "Откройте сеанс правки, чтобы записать актуальную редакцию");
      }
      // S24: the original job's stamp decides first: a profile whose target changed since the job was planned gets no retry, and no read.
      deps.profiles?.gate(job.plan);
      const generations = deps.profiles?.snapshot(job.plan);
      const retry = await runner.retryJob(id, initiator, signal, generations ? { stamps: generations } : {});
      signal.throwIfAborted();
      if (generations) deps.profiles?.verify(generations);
      if (retry.plan) remember(retry.plan);
      return { plan: retry.plan, excluded: retry.excluded };
    },
    async decide({ jobId, ...decision }: RpcInput<"job_decide">, signal: AbortSignal) {
      await deps.ready();
      const job = await requireJob(jobId);
      if (decision.action !== "cancel") await endpoints.prepare(refs(job.plan), signal);
      await runner.decide(jobId, decision);
      return {};
    },
    async checkPlan({ jobId, digest }: RpcInput<"plan_check">, signal: AbortSignal) {
      await deps.ready();
      const { plan } = await pending(jobId, digest);
      await endpoints.prepare(refs(plan), signal);
      const result = await revalidate(plan, planner, signal);
      signal.throwIfAborted();
      await pending(jobId, digest);
      const checkedAt = planner.now().toISOString();
      return result.ok ? { ok: true as const, checkedAt } : { ok: false as const, changed: result.changed, checkedAt };
    },
    async approve({ jobId, digest }: RpcInput<"plan_approve">, signal: AbortSignal) {
      await deps.ready();
      const job = await pending(jobId, digest);
      // S24: a plan on a profile whose target changed since the plan was made is not approved, whatever the provider says.
      deps.profiles?.gate(job.plan);
      await endpoints.prepare(refs(job.plan), signal);
      signal.throwIfAborted();
      await runner.approve(jobId);
      return requireJob(jobId);
    },
    async reject({ jobId, digest }: RpcInput<"plan_reject">) {
      await deps.ready();
      await pending(jobId, digest);
      // A single CAS persists the rejection and its reason before publishing.
      if (!await store.update(jobId, {
        state: "cancelled", error: new CommanderError("cancelled", "rejected_by_owner").toShape(),
        updatedAt: planner.now().toISOString(),
      }, "pending")) throw refusal("conflict", "Job is no longer awaiting approval");
      publish("job", jobId);
      return requireJob(jobId);
    },
    async requestAccess(input: RpcInput<"sftp_request_access">, signal: AbortSignal) {
      const result = await endpoints.remote.call("hub_sftp_request_access", input, signal);
      publish("endpoints", "sftp:" + input.profileId);
      return result;
    },
    async getState(threadId?: string) {
      return { state: UiState.safeParse(await kv.get(stateKey(threadId))).data ?? null };
    },
    async setState(state: UiState, threadId?: string) {
      if (Buffer.byteLength(JSON.stringify(state)) > 256 * 1024) throw refusal("invalid", "UI state exceeds 256 KB");
      await kv.set(stateKey(threadId), state);
      return {};
    },
    async prepareRecovery(signal: AbortSignal) {
      const recovery = await store.list({ states: [...activeStates], limit: Number.MAX_SAFE_INTEGER });
      const ids = new Set(recovery.filter((job) => !job.awaitsOwner).flatMap((job) => refs(job.plan)));
      await Promise.allSettled([...ids].map((id) => endpoints.prepare([id], signal)));
      signal.throwIfAborted();
      const uncovered = await uncoveredJobs(recovery);
      for (const job of uncovered) {
        signal.throwIfAborted();
        await requestCancel(job);
      }
    },
    async scanStart(raw: RpcInput<"scan_start">, initiator: Initiator, signal: AbortSignal) {
      if (raw.kind !== "search" || !raw.clientRequestId) return startScan(raw, initiator, signal);
      const { clientRequestId, ...input } = raw;
      const receipt = searchRequest(clientRequestId, initiator);
      receipt.controller.signal.throwIfAborted();
      const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
      if (receipt.digest !== undefined && receipt.digest !== digest) {
        throw refusal("conflict", "Search request id does not match the request");
      }
      receipt.digest = digest;
      const previous = receipt.attempt;
      if (previous) {
        try { return await previous; }
        catch (error) {
          // The direct HTTP request can disconnect while a fallback caller is waiting.
          if (receipt.attempt === previous || signal.aborted || receipt.controller.signal.aborted) throw error;
        }
      }
      if (!receipt.attempt) {
        const combined = AbortSignal.any([signal, receipt.controller.signal]);
        receipt.pending = true;
        receipt.attempt = startScan(input, initiator, combined, (scanId) => { receipt.scanId = scanId; })
          .finally(() => {
            receipt.pending = false;
            receipt.expires = Date.now() + searchReceiptLifetime;
            if (signal.aborted && !receipt.controller.signal.aborted && !receipt.scanId) receipt.attempt = undefined;
          });
      }
      return receipt.attempt;
    },
    scanGet(id: string) {
      const job = deps.scans.get(id);
      if (!job) return null;
      const result = deps.scans.result<ScanResult>(id);
      return { job: scanJobView(job), result,
        ...(job.state === "done" && result === null ? { reason: "result_expired" as const } : {}) };
    },
    scanCancel(input: RpcInput<"scan_cancel">, initiator: Initiator) {
      if ("scanId" in input) deps.scans.cancel(input.scanId);
      else {
        const receipt = searchRequest(input.clientRequestId, initiator);
        receipt.controller.abort(cancelledSearch());
        receipt.expires = Date.now() + searchReceiptLifetime;
        if (receipt.scanId) deps.scans.cancel(receipt.scanId);
      }
      return {};
    },
    async scanTool(input: RpcInput<"scan_start">, initiator: Initiator, signal: AbortSignal) {
      const started = await this.scanStart(input, initiator, signal);
      if (!("id" in started)) return started;
      const cancel = () => deps.scans.cancel(started.id);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        await deps.scans.wait(started.id);
        signal.throwIfAborted();
        const job = deps.scans.get(started.id);
        if (job?.error) throw job.error;
        if (job?.state !== "done") throw refusal("conflict", "Commander scan did not complete");
        const result = deps.scans.result<ScanResult>(started.id);
        if (input.kind === "search") await checkScanRead(initiator, [input.root]);
        signal.throwIfAborted();
        if (result && "onlyLeft" in result) {
          const safe = (entry: (typeof result.onlyLeft)[number]) => ({ ...entry, linkTarget: null });
          const { equal: _equal, ...diff } = result;
          return { ...diff, onlyLeft: result.onlyLeft.map(safe), onlyRight: result.onlyRight.map(safe),
            differ: result.differ.map(([left, right]): [Entry, Entry] => [safe(left), safe(right)]) };
        }
        return result;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    // S14: owner-only. An archive is opened as a read-only panel; its password comes from the owner's dialog.
    async archiveOpen(input: RpcInput<"archive_open">, initiator: Initiator, signal: AbortSignal) {
      return openArchive(input.source, input, initiator, signal, null);
    },
    async archiveResume(input: RpcInput<"archive_resume">, initiator: Initiator, signal: AbortSignal) {
      if (!deps.archives) throw new CommanderError("unsupported", "Archives are unavailable: no helper for this platform", false, "archives_unavailable");
      if (initiator.kind !== "owner") throw refusal("forbidden", "Path is outside the agent's grant");
      const source = deps.archives.manager.sourceOf(input.archiveId);
      if (!source) throw new CommanderError("not_found", "Archive is no longer available");
      const opened = await openArchive(source, input, initiator, signal, input.archiveId);
      // Jobs that waited for this archive's copy go on from their checkpoints.
      if ("endpoint" in opened) void runner.recover().catch(() => undefined);
      return opened;
    },
    async archiveClose(archiveId: string) {
      await deps.archives?.manager.close(archiveId);
      return {};
    },
    archivePassword(archiveId: string, password: string) {
      return { accepted: deps.archives?.gate.provide(archiveId, password) === "accepted" };
    },
    archivePasswordCancel(archiveId: string) {
      deps.archives?.gate.cancel(archiveId);
      return {};
    },
    // S24: after every profile call the queued Vault removals are repeated; a failure there never fails the call.
    async afterProfile<T>(call: Promise<T>): Promise<T> {
      const result = await call;
      void deps.profiles?.drain(new AbortController().signal).catch(() => undefined);
      return result;
    },
    // S24: refused for an agent inside ProfileOperations; the agent has no tool that reaches these.
    async profiles(): Promise<ProfileOperations> {
      if (!deps.profiles) throw refusal("not_found", "Connection profiles are unavailable");
      return deps.profiles;
    },
    /**
     * S24: a profile's target changed or the profile was removed: every job that is running against its endpoint is asked
     * to stop; finished steps stay. Queued jobs are left alone on purpose: they refuse to start on their own
     * (changed_since_plan after a new target, not_found after removal) through the gate in the runner's revalidate.
     */
    async cancelEndpointJobs(endpoint: string) {
      const active = await store.list({ states: ["running", "awaiting_decision"], limit: Number.MAX_SAFE_INTEGER });
      const hit = active.filter((job) => refs(job.plan).includes(endpoint));
      await Promise.allSettled(hit.map(requestCancel));
      for (const job of hit) publish("job", job.id);
    },
    listGrants: grants.list,
    setGrant: (grant: AgentGrant) => changeGrants(grant.threadId, () => grants.set(grant)),
    revokeGrant: (key: GrantKey) => changeGrants(key.threadId, () => grants.revoke(key)),
  };
}

export type Operations = ReturnType<typeof createOperations>;

export function jobView(job: OperationJob) {
  return damaged(job) ?? job;
}

function agentJobView(job: OperationJob, grants: AgentGrant[]) {
  const summary = { id: job.id, state: job.state, awaitsOwner: job.awaitsOwner };
  const visible = job.plan.items.every(({ source, target }) => source
    ? canObserve(grants, source)
    : target !== null && canObserve(grants, target));
  // S14b: refused entries are counted by their code and reason only; an entry name never reaches an agent.
  const counts = new Map<string, { code: ErrorCode; reason: ErrorReason; count: number }>();
  for (const { code, reason } of job.items) {
    if (!code || !reason) continue;
    const key = code + "/" + reason;
    const known = counts.get(key);
    if (known) known.count++;
    else counts.set(key, { code, reason, count: 1 });
  }
  const refusals = counts.size === 0 ? {} : { refusals: [...counts.values()] };
  return damaged(job) ?? (visible ? { ...summary, progress: job.progress, initiator: job.plan.initiator, ...refusals } : summary);
}

// S11: decode incrementally, keep only a short prefix and a query-sized overlap.
export const matchSearchContent: NonNullable<SearchContext["matchContent"]> = async (provider, hit, content, ctx) => {
  const { signal } = ctx;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const fold = (value: string) => content.caseSensitive ? value : value.toLowerCase();
  const needle = fold(content.text);
  const size = toBig(hit.entry.size);
  const version = entryFingerprint(hit.entry);
  let number = 1, prefix = "", tail = "", matched = false;
  let first: SearchHit["line"];
  const finishLine = () => {
    if (!first && matched) first = { number, text: [...prefix.replace(/\r$/, "")].slice(0, 200).join("") };
    number++;
    prefix = tail = "";
    matched = false;
  };
  for (let offset = 0n; offset < size;) {
    signal.throwIfAborted();
    const length = Number(size - offset < 65_536n ? size - offset : 65_536n);
    const chunk = await provider.read(hit.ref.path, offset, length, version, signal);
    signal.throwIfAborted();
    if (chunk.byteLength !== length) {
      throw new CommanderError("changed_since_plan", "Search file changed during reading");
    }
    offset += BigInt(chunk.byteLength);
    ctx.progress({ bytes: BigInt(chunk.byteLength) });
    let text: string;
    try { text = decoder.decode(chunk, { stream: offset < size }); }
    catch { return undefined; }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) return undefined;
    if (first) continue;
    const lines = text.split("\n");
    for (let index = 0; index < lines.length && !first; index++) {
      const part = lines[index];
      if (prefix.length < 400) prefix = (prefix + part).slice(0, 400);
      const window = tail + fold(part);
      matched ||= window.includes(needle);
      tail = needle.length > 1 ? window.slice(1 - needle.length) : "";
      if (index < lines.length - 1) finishLine();
    }
  }
  finishLine();
  return first;
};

function scanHash(ctx: ScanContext) {
  return {
    onBytes: (bytes: bigint) => ctx.progress({ bytes }),
    createHash() {
      const hash = createHash("sha256");
      return { update: (bytes: Uint8Array) => { hash.update(bytes); }, finish: () => hash.digest("hex") };
    },
  };
}

// The owner sees a file that changed while it was viewed as a conflict whose message carries the
// internal code, so the viewer can tell it apart from other conflicts.
function changedRefusal(error: unknown): never {
  if (isCommanderError(error) && error.code === "changed_since_plan") {
    throw refusal("conflict", JSON.stringify({ code: error.code, message: error.message }));
  }
  throw error;
}

type BaseRpcHandlers = ExperimentalPluginRpcHandlersWithContext<Omit<typeof rpcSchemas, keyof typeof extensionRpcSchemas>>;

export function createRpcHandlers(ops: Operations): BaseRpcHandlers {
  const handlers: BaseRpcHandlers = {
    // S16: the wrapper below admits only owner clients for every editor method.
    edit_estimate: (input, ctx) => ops.editEstimate(input, ctx.experimental_signal),
    edit_open: (input, ctx) => ops.editOpen(input, ctx.experimental_signal),
    edit_route: async (input, ctx) => (await ops.edit()).route(input, ctx.experimental_signal),
    edit_get: async (input, ctx) => (await ops.edit()).get(input, ctx.experimental_signal),
    edit_read: async (input, ctx) => (await ops.edit()).read(input, ctx.experimental_signal),
    edit_save: async (input, ctx) => (await ops.edit()).save(input, ctx.experimental_signal),
    edit_writeback: async (input, ctx) => (await ops.edit()).writeBack(input, ctx.experimental_signal),
    edit_compare: async (input, ctx) => (await ops.edit()).compare(input, ctx.experimental_signal),
    edit_dismiss: async (input, ctx) => (await ops.edit()).dismiss(input, ctx.experimental_signal),
    edit_close: async (input, ctx) => (await ops.edit()).close(input, ctx.experimental_signal),
    endpoints_list: (_, ctx) => ops.endpointsList(owner, ctx.experimental_signal),
    endpoint_home: ({ endpoint }, ctx) => ops.home(endpoint, ctx.experimental_signal),
    dir_list: (input, ctx) => ops.list(input, owner, ctx.experimental_signal),
    entry_stat: ({ ref }, ctx) => ops.stat(ref, owner, ctx.experimental_signal),
    viewer_open: (input, ctx) => ops.openViewer(input, owner, ctx.experimental_signal),
    viewer_window: ({ docId, from, count }, ctx) => ops.viewerWindow(docId, from, count, ctx.experimental_signal),
    viewer_close: async ({ docId }) => { await ops.closeViewer(docId); return {}; },
    file_read: (input, ctx) => ops.read(input, owner, ctx.experimental_signal).catch(changedRefusal),
    sync_create: (input, ctx) => ops.createSync(input, owner, ctx.experimental_signal),
    plan_create: (input, ctx) => ops.createPlan(input, owner, ctx.experimental_signal),
    plan_run: (input, ctx) => ops.runPlan(input, owner, ctx.experimental_signal),
    job_list: (input) => ops.jobs(input),
    job_get: ({ jobId }) => ops.job(jobId),
    job_decide: (input, ctx) => ops.decide(input, ctx.experimental_signal),
    job_cancel: ({ jobId }) => ops.cancel(jobId, owner),
    // S17: повтор невыполненного из очереди.
    job_retry: ({ jobId }, ctx) => ops.retry(jobId, owner, ctx.experimental_signal),
    plan_check: (input, ctx) => ops.checkPlan(input, ctx.experimental_signal),
    plan_approve: (input, ctx) => ops.approve(input, ctx.experimental_signal),
    plan_reject: (input) => ops.reject(input),
    agent_grants_list: async () => ({ grants: await ops.listGrants() }),
    agent_grants_set: ({ grant }) => ops.setGrant(grant),
    agent_grants_revoke: (input) => ops.revokeGrant(input),
    sftp_request_access: (input, ctx) => ops.requestAccess(input, ctx.experimental_signal),
    ui_state_get: ({ threadId }) => ops.getState(threadId),
    ui_state_set: ({ state, threadId }) => ops.setState(state, threadId),
    scan_start: (input, ctx) => ops.scanStart(input, owner, ctx.experimental_signal),
    scan_get: ({ scanId }) => ops.scanGet(scanId),
    scan_cancel: (input) => ops.scanCancel(input, owner),
    archive_open: (input, ctx) => ops.archiveOpen(input, owner, ctx.experimental_signal),
    archive_resume: (input, ctx) => ops.archiveResume(input, owner, ctx.experimental_signal),
    archive_close: ({ archiveId }) => ops.archiveClose(archiveId),
    archive_password: ({ archiveId, password }) => ops.archivePassword(archiveId, password),
    archive_password_cancel: ({ archiveId }) => ops.archivePasswordCancel(archiveId),
    // S24: owner only (the wrapper admits client callers, ProfileOperations refuses an agent initiator).
    profile_list: async () => (await ops.profiles()).list(owner),
    profile_create: async (input) => ops.afterProfile((await ops.profiles()).create(owner, input)),
    profile_update: async ({ id, profile, revision }) => ops.afterProfile((await ops.profiles()).update(owner, id, profile, revision)),
    profile_probe_resolve: async ({ id, probePath }) => ops.afterProfile((await ops.profiles()).resolveProbe(owner, id, probePath)),
    profile_remove: async ({ id }) => ops.afterProfile((await ops.profiles()).remove(owner, id)),
    profile_set_secret: async ({ id, secret, generation }, ctx) => ops.afterProfile((await ops.profiles()).setSecret(owner, id, secret, generation, ctx.experimental_signal)),
    profile_test: async ({ id, generation, confirm }, ctx) => ops.afterProfile((await ops.profiles()).test(owner, id, generation, confirm, ctx.experimental_signal)),
  };
  const wrap = <M extends keyof typeof handlers>(method: M) => {
    const handle = handlers[method] as (value: RpcInput<M>, ctx: Parameters<typeof handlers[M]>[1]) => unknown;
    return async (input: unknown, ctx: Parameters<typeof handlers[M]>[1]) => {
      if (ctx?.experimental_caller?.kind !== "client") throw refusal("forbidden", "Commander RPC requires an owner client");
      try {
        const parsed = rpcSchemas[method].input.safeParse(input);
        if (!parsed.success) throw refusal("invalid", "Invalid Commander request");
        ctx.experimental_signal.throwIfAborted();
        return await handle(parsed.data as RpcInput<M>, ctx);
      } catch (error) {
        throw publicError(error);
      }
    };
  };
  return Object.fromEntries(Object.keys(handlers).map((method) => [method, wrap(method as keyof typeof handlers)])) as typeof handlers;
}
