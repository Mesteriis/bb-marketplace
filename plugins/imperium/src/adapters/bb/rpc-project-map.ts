import { projectCodeBranch } from "./project-code-ref.ts";
import { graphMapsWithoutJob, queueGraphForMaps } from "../../core/storage/code-graph.ts";
import { cancelProjectMapRefresh } from "../../core/storage/project-map-refresh.ts";
import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
import { mapAutoRefresh, setMapAutoRefresh } from "../../core/storage/project-map-refresh.ts";
import { finishProjectMapCheck, projectMapCheck } from "../../core/storage/project-map-brief.ts";
import { touchRun } from "../../core/orchestration/pipeline/store.ts";
import { z } from "zod";
import type { ProjectMapView } from "../../core/domain/introduction-map.ts";
import { deleteProjectMap, markStaleParts, readProjectMap, type SavedProjectMap } from "../../core/storage/project-map.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import type { RpcMethod } from "./panel.ts";
import { ownerPanelAllowed, permitted, transferOwner } from "./panel-permissions.ts";
import { introductionSource } from "./pipeline-files.ts";
import { projectMapGitContract } from "./project-map-git.ts";
import { queueGraph } from "../../core/application/code-graph-jobs.ts";
import { codeGraphLocation, codeGraphMapView } from "../../core/application/view/code-graph-map.ts";
import type { Prepared } from "./rpc.ts";

const id = z.string().refine(value => checkedId(value) !== undefined);
const readInput = z.strictObject({ projectId: id });
const settingsInput = readInput.extend({ enabled: z.boolean().optional() });
const deleteInput = readInput.extend({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) });
const fail = (code: string) => ({ ok: false as const, code });
const success = <T>(value: T) => ({ ok: true as const, value });

interface Binding { id: string; rev: number; bbProjectId: string }

function bindingOf(reader: SqlReader, nodeId: string, projectId: string, bindingId: string | null) {
  if (bindingId === null) return undefined;
  return reader.get<Binding>(
    `SELECT id,rev,bb_project_id AS bbProjectId FROM project_binding
     WHERE project_id=? AND node_id=? AND id=? AND state='active' AND ref_state='ok'`, [projectId, nodeId, bindingId],
  );
}

function onlyBinding(reader: SqlReader, nodeId: string, projectId: string) {
  const available = reader.all<Binding>(
    `SELECT id,rev,bb_project_id AS bbProjectId FROM project_binding
     WHERE project_id=? AND node_id=? AND state='active' AND ref_state='ok' LIMIT 2`, [projectId, nodeId],
  );
  return available.length === 1 ? available[0] : undefined;
}

function sourceOf(reader: SqlReader, projectId: string) {
  return reader.get<{ binding_id: string | null; commit_sha: string; source_key: string | null }>(
    "SELECT binding_id,commit_sha,source_key FROM project_map WHERE project_id=?", [projectId],
  );
}

function stamp(reader: SqlReader, projectId: string) {
  const row = reader.get<{ source_run_id: string; binding_id: string | null; commit_sha: string; source_key: string | null; created_at: number; map_json: string }>(
    "SELECT source_run_id,binding_id,commit_sha,source_key,created_at,map_json FROM project_map WHERE project_id=?", [projectId],
  );
  return row === undefined ? undefined : sha256Hex(JSON.stringify([row.source_run_id, row.binding_id, row.commit_sha, row.source_key, row.created_at, row.map_json]));
}

const READ_MS = 8_000;
const bounded = createHostReader({ defaultTimeoutMs: READ_MS });

interface MapSource { readonly bbProjectId: string; readonly commit: string; readonly sourceKey: string }

async function readMapChanges(context: TransportsContext, target: MapSource, stopped: () => boolean, signal: AbortSignal | undefined, timeoutMs: number) {
  if (stopped()) return undefined;
  const answer = await bounded({ timeoutMs, ...(signal === undefined ? {} : { signal }) }, async bound => {
    const source = await introductionSource(context.bb.sdk, target.bbProjectId, target.sourceKey, bound);
    if (stopped() || bound.aborted) return undefined;
    if (source == null) return source;
    const branch = await projectCodeBranch(context.bb.sdk, target.bbProjectId, source.hostId, bound);
    if (stopped() || bound.aborted) return undefined;
    const client = context.bb.hosts.experimental_client({ contract: projectMapGitContract });
    const raw = await client.call("readProjectMapChanges", { path: source.path, commit: target.commit, ...(branch === undefined ? {} : { branch }) }, {
      hostId: source.hostId, timeoutMs, signal: bound,
    }).catch(() => undefined);
    const current = await introductionSource(context.bb.sdk, target.bbProjectId, target.sourceKey, bound);
    if (current == null) return current;
    const parsed = projectMapGitContract.readProjectMapChanges.output.safeParse(raw);
    return parsed.success ? { ...parsed.data, source } : undefined;
  });
  return answer.ok ? answer.value : undefined;
}

type MapObservations = Map<string, ReturnType<typeof readMapChanges>>;

/** null — исходный репозиторий или закреплённый коммит потерян; undefined — чтение не состоялось. */
export async function observeProjectMap(context: TransportsContext, target: MapSource, stopped: () => boolean, signal?: AbortSignal,
  timeoutMs = READ_MS, allowUnrelated = false, observations?: MapObservations) {
  const key = JSON.stringify([target.bbProjectId, target.commit, target.sourceKey]);
  const pending = observations?.get(key) ?? readMapChanges(context, target, stopped, signal, timeoutMs);
  observations?.set(key, pending);
  const result = await pending;
  if (result == null || result.ok) return result;
  if (result.reason !== "base_unrelated") return undefined;
  if (!allowUnrelated) return null;
  return result.head === undefined ? undefined : { ok: true as const, head: result.head, changedPaths: null, source: result.source };
}

async function refreshGraph(context: TransportsContext, projectId: string, allowed: (reader: SqlReader, id: string) => boolean, signal?: AbortSignal, observations?: MapObservations) {
  const { storage: { uow }, nodeId } = context;
  const stopped = () => context.stopping() || signal?.aborted === true;
  if (!stopped() && uow.read(reader => graphMapsWithoutJob(reader, nodeId, projectId).length) > 0) {
    uow.run(tx => {
      if (allowed(tx, projectId)) queueGraphForMaps(tx, nodeId, context.clock.now(), projectId);
    }, { immediate: true });
  }
  const target = uow.read(reader => {
    const job = codeGraphLocation(reader, projectId);
    if (job?.source_key == null || job.target_commit === null) return undefined;
    const binding = bindingOf(reader, nodeId, projectId, job.binding_id);
    if (binding === undefined) return undefined;
    return { binding, sourceKey: job.source_key, commit: job.target_commit, eventNo: job.event_no };
  });
  if (target === undefined) return undefined;
  const next = await observeProjectMap(context, { ...target, bbProjectId: target.binding.bbProjectId }, stopped, signal, READ_MS, true, observations);
  if (next == null || stopped() || next.head === target.commit) return next;
  uow.run(tx => {
    if (!allowed(tx, projectId)) return;
    const current = codeGraphLocation(tx, projectId);
    const binding = bindingOf(tx, nodeId, projectId, current?.binding_id ?? null);
    if (binding?.id !== target.binding.id || binding.rev !== target.binding.rev ||
        current?.source_key !== target.sourceKey || current.target_commit !== target.commit || current.event_no !== target.eventNo) return;
    queueGraph(tx, projectId, next.head, context.clock.now());
  }, { immediate: true });
  return next;
}

async function refresh(context: TransportsContext, projectId: string, signal?: AbortSignal, cancelled = context.stopping, timeoutMs = READ_MS, observations?: MapObservations): Promise<boolean> {
  const stopped = () => cancelled() || signal?.aborted === true;
  const { uow } = context.storage;
  const before = uow.read(reader => {
    const source = sourceOf(reader, projectId);
    if (source?.binding_id == null || source.source_key === null) return undefined;
    const binding = bindingOf(reader, context.nodeId, projectId, source.binding_id);
    return binding === undefined ? undefined : { commit: source.commit_sha, sourceKey: source.source_key, binding };
  });
  if (before === undefined) return false;
  const result = await observeProjectMap(context, { bbProjectId: before.binding.bbProjectId, commit: before.commit, sourceKey: before.sourceKey }, stopped, signal, timeoutMs, false, observations);
  if (result === undefined || stopped()) return false;
  const saved = uow.run(tx => {
    const current = sourceOf(tx, projectId);
    const binding = bindingOf(tx, context.nodeId, projectId, current?.binding_id ?? null);
    if (current?.commit_sha !== before.commit || current.source_key !== before.sourceKey || binding?.id !== before.binding.id || binding.rev !== before.binding.rev) return false;
    if (result === null) {
      cancelProjectMapRefresh(tx, projectId);
      return false;
    }
    markStaleParts(tx, projectId, result.head, result.changedPaths);
    return true;
  });
  return saved.ok && saved.value;
}

function view(map: SavedProjectMap | undefined, fingerprint: string | undefined, binding: { id: string } | undefined, checked: boolean, mayWrite: boolean): ProjectMapView {
  return {
    bindingId: binding?.id ?? null,
    checked,
    saved: map === undefined || fingerprint === undefined ? null : {
      commit: map.commit, createdAt: map.createdAt, map: map.map, stale: [...map.stale], incomplete: map.incomplete,
      fingerprint: mayWrite ? fingerprint : null,
    },
  };
}

export function projectMapRpc(context: TransportsContext): Record<"projects.map" | "projects.map.delete" | "projects.map.settings", RpcMethod> {
  const { uow } = context.storage;
  const allowed = (reader: SqlReader, project: string) => !!reader.get("SELECT 1 FROM project WHERE id=?", [project]) &&
    permitted(context, reader, "projects.list", ["campaign.view"], { project });
  return {
    "projects.map": async (raw, signal) => {
      const parsed = readInput.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      const { projectId } = parsed.data;
      if (!uow.read(reader => allowed(reader, projectId))) return fail("not_found");
      const observations: MapObservations = new Map();
      const [checked, graphCheck] = await Promise.all([
        refresh(context, projectId, signal, context.stopping, READ_MS, observations),
        refreshGraph(context, projectId, allowed, signal, observations),
      ]);
      return uow.read(reader => {
        if (!allowed(reader, projectId)) return fail("not_found");
        const map = readProjectMap(reader, projectId);
        const binding = map === undefined
          ? onlyBinding(reader, context.nodeId, projectId) : bindingOf(reader, context.nodeId, projectId, map.bindingId);
        const mayWrite = ownerPanelAllowed(context, reader, "projects.map", "project.bind", { project: projectId });
        const job = map === undefined ? codeGraphLocation(reader, projectId) : undefined;
        const graphBinding = job?.binding_id == null ? binding : bindingOf(reader, context.nodeId, projectId, job.binding_id);
        const fingerprint = stamp(reader, projectId);
        const graph = codeGraphMapView(reader, projectId, map?.map.parts ?? [], graphBinding?.id,
          map?.sourceKey ?? job?.source_key, graphCheck === null, graphCheck === undefined, fingerprint, uow);
        return success({ ...view(map, fingerprint, mayWrite ? binding : undefined, checked && binding !== undefined, mayWrite),
          ...(graph === undefined ? {} : { graph }) });
      });
    },
    "projects.map.settings": (raw, signal) => {
      const parsed = settingsInput.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      const { projectId, enabled } = parsed.data;
      const owner = (reader: SqlReader) => ownerPanelAllowed(context, reader, "projects.map.settings", "project.bind", { project: projectId })
        ? transferOwner(context, reader) : undefined;
      if (enabled === undefined) return uow.read(reader => allowed(reader, projectId)
        ? success({ enabled: mapAutoRefresh(reader, projectId), editable: owner(reader) !== undefined }) : fail("not_found"));
      if (context.stopping() || signal?.aborted) return fail("storage_unavailable");
      const saved = uow.run(tx => {
        if (!allowed(tx, projectId)) return fail("not_found");
        const actor = owner(tx);
        if (actor === undefined) return fail("permission_denied");
        setMapAutoRefresh(tx, projectId, enabled, { actor, now: context.clock.now() });
        return success({ enabled, editable: true });
      }, { immediate: true });
      return saved.ok ? saved.value : fail(saved.error.code);
    },
    "projects.map.delete": (raw, signal) => {
      const parsed = deleteInput.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      if (context.stopping() || signal?.aborted) return fail("storage_unavailable");
      const { projectId, fingerprint } = parsed.data;
      const saved = uow.run(tx => {
        if (!allowed(tx, projectId)) return fail("not_found");
        if (!ownerPanelAllowed(context, tx, "projects.map.delete", "project.bind", { project: projectId })) return fail("permission_denied");
        const current = stamp(tx, projectId);
        if (current === undefined) return success(null);
        if (current !== fingerprint) return fail("rev_conflict");
        deleteProjectMap(tx, projectId);
        return success(null);
      }, { immediate: true });
      return saved.ok ? saved.value : fail(saved.error.code);
    },
  };
}

/** Сверка после успешного пуска не меняет квитанцию команды при отказе чтения карты. */
export function projectMapAfterLaunch(context: TransportsContext, execute: Prepared) {
  return async (...[raw, evidence, cancelled, signal]: Parameters<Prepared>) => {
    const result = await execute(raw, evidence, cancelled, signal);
    if (result.status !== "ok" || cancelled()) return result;
    const command = raw as { name?: string; payload?: { start?: boolean } };
    if (command.name === "pipeline.run.create" && command.payload?.start !== true) return result;
    const reply = result as typeof result & { introductionRunId?: string | null };
    const run = command.name === "project.introduce" ? reply.introductionRunId
      : result.entity_refs.find(({ type }) => type === "pipeline_run" || type === "campaign")?.id;
    if (run == null) return result;
    const { uow } = context.storage;
    const introduction = command.name === "project.introduce";
    let checked = false;
    let pending = false;
    try {
      const before = uow.read(reader => {
        const check = projectMapCheck(reader, run);
        if (!introduction && check?.status !== "pending") return undefined;
        const projectId = reader.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [run])?.project_id;
        const bindingId = projectId == null || introduction ? undefined : activeRequestBinding(reader, run, projectId, context.nodeId)?.id;
        return { projectId, check, bindingId };
      });
      if (before === undefined) return result;
      pending = before.check?.status === "pending";
      const left = before.check === undefined ? READ_MS : before.check.until - context.clock.now();
      if (before.projectId != null && left > 0 && (introduction || before.bindingId === before.check?.bindingId)) {
        checked = await refresh(context, before.projectId, signal, cancelled, Math.min(READ_MS, left));
      }
    } catch { /* Пуск уже подтверждён. */ }
    if (pending && !cancelled()) uow.run(tx => {
      if (finishProjectMapCheck(tx, run, checked, context.clock.now())) touchRun(tx, run);
    });
    return result;
  };
}
