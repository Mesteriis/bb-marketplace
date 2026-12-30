import { z } from "zod";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import { codeGraphLocation, graphActivity, graphBuilderStatus, type GraphBuilderState } from "../../core/application/view/code-graph-map.ts";
import { sharedMapGraphCache } from "../../core/application/project-map-graph.ts";
import { graphSourceReady, queueGraph } from "../../core/storage/code-graph.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { codeGraphContract } from "./code-graph/index.ts";
import { releases } from "./code-graph/install.ts";
import { graphBuilderEnabled, graphProjectBinding, setGraphBuilderEnabled } from "./code-graph/settings.ts";
import { rememberGraphMachine } from "./code-graph/tool-machine.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { ownerPanelAllowed, permitted, transferOwner } from "./panel-permissions.ts";
import type { RpcMethod } from "./panel.ts";
import { introductionSource, projectSourceKey } from "./pipeline-files.ts";

const METHOD = "projects.code_graph";
const projectId = z.string().refine(value => checkedId(value) !== undefined);
const builderId = codeGraphContract.codeGraphInstall.input.shape.builder;
const input = z.union([
  z.strictObject({ projectId }),
  z.strictObject({ projectId, builderId, kind: z.literal("install"), approved: z.literal(true) }),
  z.strictObject({ projectId, builderId, kind: z.literal("enable"), enabled: z.boolean() }),
  z.strictObject({ projectId, builderId, kind: z.literal("rebuild") }),
]);
const fail = (code: string) => ({ ok: false as const, code });
const success = <T>(value: T) => ({ ok: true as const, value });

export function codeGraphSettingsRpc(context: TransportsContext): RpcMethod {
  const { bb, nodeId, storage: { uow } } = context;
  const cache = sharedMapGraphCache(uow);

  return async (raw, signal) => {
    const parsed = input.safeParse(raw);
    if (!parsed.success) return fail("invalid_input");
    const request = parsed.data;
    const project = request.projectId;
    const change = "kind" in request ? request : undefined;
    const cancelled = () => context.stopping() || signal?.aborted === true;
    const allowed = (reader: SqlReader) => reader.get("SELECT 1 FROM project WHERE id=?", [project]) !== undefined &&
      permitted(context, reader, "projects.list", ["campaign.view"], { project });
    const owner = (reader: SqlReader) => ownerPanelAllowed(context, reader, METHOD, "project.bind", { project })
      ? transferOwner(context, reader) : undefined;
    const start = uow.read(reader => {
      if (!allowed(reader)) return fail("not_found");
      if (change && owner(reader) === undefined) return fail("permission_denied");
      return success(graphProjectBinding(reader, nodeId, project));
    });
    if (!start.ok) return start;
    const binding = start.value;
    if (binding == null) return change ? fail("binding_unavailable") : success({ editable: false, builders: [] });
    const requestSignal = signal ?? new AbortController().signal;
    const source = await introductionSource(bb.sdk, binding.project, undefined, requestSignal);
    if (source == null || cancelled()) return fail("host_unavailable");
    const sourceKey = projectSourceKey(source);
    const stillBound = (reader: SqlReader) => {
      const current = graphProjectBinding(reader, nodeId, project);
      return current?.id === binding.id && current.rev === binding.rev && current.project === binding.project;
    };
    const recheck = (reader: SqlReader) => !allowed(reader) ? fail("not_found")
      : change && owner(reader) === undefined ? fail("permission_denied")
      : !stillBound(reader) || cancelled() ? fail("binding_unavailable") : undefined;
    const denied = uow.read(recheck);
    if (denied) return denied;

    const client = bb.hosts.experimental_client({ contract: codeGraphContract });
    const options = { hostId: source.hostId, signal: requestSignal };
    const readMachine = async () => {
      try {
        const rawState = await client.call("codeGraphState", {}, { ...options, timeoutMs: 8_000 });
        return codeGraphContract.codeGraphState.output.safeParse(rawState).data;
      } catch { return undefined; }
    };
    let machine = await readMachine();
    if (machine === undefined || cancelled()) return fail("host_unavailable");
    if (change) {
      const tool = machine.builders.find(builder => builder.id === change.builderId);
      if (!machine.supported || tool === undefined) return fail("unsupported");
      if (change.kind !== "install" && !tool.installed) return fail("not_installed");
      if (await introductionSource(bb.sdk, binding.project, sourceKey, requestSignal) == null) return fail("binding_unavailable");
      const denied = uow.read(recheck);
      if (denied) return denied;
      if (change.kind === "install") {
        try {
          const answer = await client.call("codeGraphInstall", { builder: change.builderId, approved: change.approved },
            { ...options, timeoutMs: 125_000 });
          if (!answer.ok) return fail(answer.code);
        } catch { return fail("host_unavailable"); }
        machine = await readMachine();
        if (machine === undefined || cancelled()) return fail("host_unavailable");
        if (await introductionSource(bb.sdk, binding.project, sourceKey, requestSignal) == null) return fail("binding_unavailable");
      }
      const saved = uow.run(tx => {
        const denied = recheck(tx);
        if (denied) return denied;
        const actor = owner(tx);
        if (actor === undefined) return fail("permission_denied");
        const enabled = graphBuilderEnabled(tx, source.hostId, change.builderId);
        if (change.kind === "rebuild") {
          if (!enabled) return fail("builder_disabled");
          if (!graphSourceReady(tx, project, binding.id, sourceKey)) return fail("binding_unavailable");
        }
        const now = context.clock.now();
        if (change.kind === "enable") setGraphBuilderEnabled(tx, source.hostId, change.builderId, change.enabled, actor, now, project);
        if (change.kind === "rebuild" || (change.kind === "install" && !tool.installed && enabled)) {
          const job = codeGraphLocation(tx, project);
          queueGraph(tx, project, job?.target_commit ?? null, now, change.kind === "rebuild" ? { force: true } : { refresh: true });
        }
        return success(undefined);
      }, { immediate: true });
      if (!saved.ok) return fail(saved.error.code);
      if (!saved.value.ok) return saved.value;
    }

    const { supported, builders } = machine;
    return uow.read(reader => {
      const denied = recheck(reader);
      if (denied) return denied;
      rememberGraphMachine(uow, { id: binding.id, rev: binding.rev, bbProjectId: binding.project }, source.hostId, machine);
      const graph = cache.read(reader, project)?.graph;
      const job = codeGraphLocation(reader, project);
      const activity = job?.binding_id === null || (job?.binding_id === binding.id && job.source_key === sourceKey)
        ? graphActivity(job) : undefined;
      const saved = graph?.bindingId === binding.id && graph.sourceKey === sourceKey ? graph.builders : [];
      return success({
        editable: supported && owner(reader) !== undefined,
        builders: builders.map(({ id, installed, version }) => {
          const { name, license, url } = releases[id];
          const row = saved.find(builder => builder.builder === id);
          const status = row === undefined ? undefined : graphBuilderStatus(row);
          const enabled = installed && graphBuilderEnabled(reader, source.hostId, id);
          const state: GraphBuilderState = !supported ? "unsupported" : !installed ? "not_installed"
            : (enabled ? activity : undefined) ?? status?.state ?? "empty";
          return { ...status, id, name, state, version, license, url, enabled, installed,
            ...(row?.builtAt === undefined ? {} : { builtAt: row.builtAt }),
            ...(row?.bytes === undefined ? {} : { bytes: row.bytes }) };
        }),
      });
    });
  };
}
