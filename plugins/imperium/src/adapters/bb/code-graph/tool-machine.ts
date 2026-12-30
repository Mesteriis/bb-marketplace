import type { z } from "zod";
import { sharedMapGraphCache } from "../../../core/application/project-map-graph.ts";
import type { SqlReader } from "../../../core/storage/sql-port.ts";
import { createCodeGraphToolSource, type CodeGraphToolPorts, type GraphRoute } from "../code-graph-tool.ts";
import type { TransportsContext } from "../imperium-start.ts";
import { introductionSource } from "../pipeline-files.ts";
import { codeGraphContract, machineGraphCapabilities } from "./index.ts";
import { graphBuilderEnabled } from "./settings.ts";

type State = z.output<typeof codeGraphContract.codeGraphState.output>;
type Observation = { route: GraphRoute; hostId: string; state: State | undefined; expires: number };
type Observations = { entries: Map<string, Observation>; onChange?: (entry: Observation) => void };
const observations = new WeakMap<object, Observations>();
const FRESH_MS = 30_000;

function observedBy(scope: object): Observations {
  let observed = observations.get(scope);
  if (!observed) observations.set(scope, observed = { entries: new Map() });
  return observed;
}

/** Конфигурация сеанса синхронна. Сведения об установке приходят от той же машины, что отвечает окну настроек. */
export function rememberGraphMachine(scope: object, route: GraphRoute, hostId: string, state: State | undefined): void {
  const observed = observedBy(scope);
  const entry = { route, hostId, state, expires: Date.now() + FRESH_MS };
  observed.entries.set(route.id, entry);
  observed.onChange?.(entry);
}

const matches = (entry: Observation | undefined, route: GraphRoute): entry is Observation =>
  entry?.route.rev === route.rev && entry.route.bbProjectId === route.bbProjectId;

function enabledBuilders(reader: SqlReader, { hostId, state }: Observation) {
  if (!state?.supported) return {};
  const installed = new Set(state.builders.filter(builder => builder.installed).map(builder => builder.id));
  const enabled = machineGraphCapabilities.filter(({ id }) => installed.has(id) && graphBuilderEnabled(reader, hostId, id));
  const copyFiles = enabled.find(({ gives }) => gives.has("files") && !gives.has("symbols"))?.id ?? null;
  return { copyFiles, files: copyFiles ?? enabled.find(({ gives }) => gives.has("files"))?.id,
    symbols: enabled.find(({ gives }) => gives.has("symbols"))?.id };
}

export function graphToolOnMachine(context: TransportsContext) {
  const { bb, nodeId, storage: { uow } } = context;
  const observed = observedBy(uow);
  const cache = sharedMapGraphCache(uow);
  const stop = new AbortController();
  const pending = new Map<string, Promise<void>>();
  const client = () => bb.hosts.experimental_client({ contract: codeGraphContract });
  bb.onDispose(() => { delete observed.onChange; stop.abort(); });

  async function observe(route: GraphRoute, before: Observation | undefined, signal: AbortSignal): Promise<void> {
    let hostId = "";
    let state: State | undefined;
    try {
      const source = await introductionSource(bb.sdk, route.bbProjectId, undefined, signal);
      if (source && !signal.aborted) {
        hostId = source.hostId;
        const answer = await client().call("codeGraphState", {}, { hostId, signal, timeoutMs: 8_000 });
        state = codeGraphContract.codeGraphState.output.safeParse(answer).data;
      }
    } catch { state = undefined; }
    // Установка из окна могла завершиться, пока шёл фоновый запрос прежнего состояния.
    if (signal.aborted || context.stopping() || observed.entries.get(route.id) !== before) return;
    if (state === undefined && matches(before, route) && (!hostId || before.hostId === hostId)) {
      observed.entries.set(route.id, { ...before, expires: Date.now() + FRESH_MS });
      return;
    }
    rememberGraphMachine(uow, route, hostId, state);
  }

  function refresh(route: GraphRoute, signal: AbortSignal): Promise<void> {
    if (context.stopping() || signal.aborted || stop.signal.aborted) return Promise.resolve();
    const before = observed.entries.get(route.id);
    if (matches(before, route) && before.expires > Date.now()) return Promise.resolve();
    const key = JSON.stringify([route.id, route.rev, route.bbProjectId]);
    const active = pending.get(key);
    if (active) return active;
    const next = observe(route, before, AbortSignal.any([signal, stop.signal])).finally(() => pending.delete(key));
    pending.set(key, next);
    return next;
  }

  async function warm(): Promise<void> {
    const routes = uow.read(reader => reader.all<GraphRoute>(`SELECT id,rev,bb_project_id AS bbProjectId FROM project_binding
      WHERE node_id=? AND state='active' AND ref_state='ok'`, [nodeId]));
    for (const route of routes) await refresh(route, stop.signal);
  }
  void warm().catch(() => undefined);

  const query: CodeGraphToolPorts["query"] = async (hostId, request, signal) => {
    const parsed = codeGraphContract.codeGraphQuery.input.safeParse(request);
    if (!parsed.success) return { ok: false, code: "unsupported" };
    const result = await client().call("codeGraphQuery", parsed.data, { hostId, signal, timeoutMs: "repository" in request ? 26_000 : 15_000 });
    if (!result.ok) return result;
    const snapshot = { commit: result.commit, hidden: result.hidden };
    if (result.files !== undefined) return { ok: true, files: result.files, ...snapshot };
    if (result.nodes === undefined) return { ok: false, code: "bad_output" };
    return { ok: true, ...snapshot, symbols: result.nodes.map(({ name, file, line }) =>
      ({ symbol: name, file, ...(line === null ? {} : { line }) })) };
  };

  const source = createCodeGraphToolSource({ query, refresh, enabled(reader, route) {
    const entry = observed.entries.get(route.id);
    const known = matches(entry, route);
    if (!known || entry.expires <= Date.now()) void refresh(route, stop.signal);
    return known ? enabledBuilders(reader, entry) : {};
  } }, (reader, projectId) => cache.read(reader, projectId)?.graph);

  return { ...source, onAvailable(register: () => void) {
    observed.onChange = entry => {
      if (context.stopping()) return;
      const { files, symbols } = uow.read(reader => enabledBuilders(reader, entry));
      if (files || symbols) register();
    };
    for (const entry of observed.entries.values()) observed.onChange(entry);
  } };
}
