import type { PluginAgentConfigurationContext, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { isRoleCodeGraph } from "../../core/domain/role-toolset.ts";
import { pinnedToolset, readAttemptToolsetObservation } from "../../core/storage/attempt-toolset.ts";
import { fileUsers } from "../../core/domain/code-graph.ts";
import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { TERMINAL_ATTEMPT_STATES } from "../../core/domain/attempt-machine.ts";
import { isPendingLaunch } from "../../core/orchestration/dispatch/start-reads.ts";
import { CODE_GRAPH_DUTY, hasCodeGraphDuty } from "../../core/orchestration/pipeline/role-duties.ts";
import { readVersion } from "../../core/orchestration/pipeline/store.ts";
import { rememberedEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";
import type { ThreadsPort } from "../../core/ports/threads.ts";
import { ImperiumMetadataFromHostSchema } from "../../core/ports/threads.ts";
import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
import type { ProjectGraph } from "../../core/storage/code-graph.ts";
import { readProjectMap } from "../../core/storage/project-map.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import {
  answerGraph, graphReason, limited, PARAMETERS, parseQuestion, type CodeGraphToolPorts, type GraphRoute, type GraphScope, type GraphSnapshot,
} from "./code-graph-tool-query.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { introductionSource, projectSourceKey } from "./pipeline-files.ts";
import { createRequestBranch } from "./request-branch.ts";
import { registerImperiumTool } from "./tools.ts";

export type { CodeGraphToolPorts, GraphRoute } from "./code-graph-tool-query.ts";
export { authorized as graphThreadAccess, bindingOf as graphProjectBinding, graphLocation as graphWorkspace, graphRoute,
  portsOf as graphToolPorts, resolveAt as graphAccessIn, seenCard as graphCardIn, stillReadable as graphStillReadable, unchanged as sameGraphAccess };
export const CODE_GRAPH_TOOL = "imperium_code_graph";

type HostReads = "source" | "workspace" | "changed";
export type CodeGraphToolSource = Omit<CodeGraphToolPorts, HostReads> & Partial<Pick<CodeGraphToolPorts, HostReads>> & {
  readonly available?: (reader: SqlReader, projectId: string, route: GraphRoute) => boolean;
  readonly onAvailable?: (register: () => void) => void;
};

type EnabledBuilders = { readonly files?: string; readonly symbols?: string; readonly copyFiles?: string | null };
const hasBuilder = (state: { readonly files?: unknown; readonly symbols?: unknown }) => Boolean(state.files || state.symbols);
type GraphMachine = Pick<CodeGraphToolSource, "query" | "source" | "workspace" | "changed" | "refresh"> & {
  readonly enabled: (reader: SqlReader, route: GraphRoute) => EnabledBuilders;
};

function attached(builder: string, graph: ProjectGraph | undefined) {
  const match = graph?.builders.find(row => row.builder === builder);
  return { builder, ...(match?.commit ? { commit: match.commit } : {}), ...(match ? { stale: match.stale } : {}),
    ...(match?.failure ? { failure: match.failure.code } : {}) };
}

/** Стык машины: называет включённых построителей и выполняет типизированный запрос. */
export function createCodeGraphToolSource(machine: GraphMachine, readGraph: (reader: SqlReader, projectId: string) => ProjectGraph | undefined): CodeGraphToolSource {
  return { ...machine, fileUsers, available(reader, _projectId, route) {
    return hasBuilder(machine.enabled(reader, route));
  }, read(reader, projectId, route): GraphSnapshot {
    const enabled = machine.enabled(reader, route);
    if (!hasBuilder(enabled)) return {};
    const saved = readGraph(reader, projectId);
    const files = saved?.builders.some(row => row.files !== undefined) ? saved.files : undefined;
    return {
      ...(saved ? { bindingId: saved.bindingId, sourceKey: saved.sourceKey } : {}),
      ...(enabled.files ? { files: { ...attached(enabled.files, saved), ...(files ? { edges: files } : {}) } } : {}),
      ...(enabled.symbols ? { symbols: attached(enabled.symbols, saved) } : {}),
      ...(enabled.copyFiles !== undefined ? { copyFiles: enabled.copyFiles } : {}),
    };
  } };
}

type Binding = { id: string; projectId: string; rev: number; sourceRef: string | null };
const graphRoute = ({ id, rev }: Binding, bbProjectId: string): GraphRoute => ({ id, rev, bbProjectId });
type Card = { attemptId: string; projectId: string; campaign: string; hostId: string | null; state: string;
  current: string | null; role: string | null; pipeline: string | null; version: number | null; stage: string | null; kind: string | null;
  step: number | null;
  fenceEpoch: number; fenceAttempt: number };

const read = createHostReader({ defaultTimeoutMs: 15_000 });
const terminal = new Set<string>(TERMINAL_ATTEMPT_STATES);
const text = (message: string, isError = false): PluginAgentToolResult => ({ content: [{ type: "text", text: message }], isError });
const denied = () => text("Граф недоступен для этого треда.", true);

function bindingOf(reader: SqlReader, nodeId: string, bbProjectId: string) {
  return reader.get<Binding>(`SELECT b.id,b.project_id AS projectId,b.rev,b.source_ref AS sourceRef FROM project_binding b
    JOIN project p ON p.id=b.project_id WHERE b.node_id=? AND b.bb_project_id=? AND b.state='active' AND b.ref_state='ok'`, [nodeId, bbProjectId]);
}

const CARD = `SELECT a.id AS attemptId,t.project_id AS projectId,t.campaign_id AS campaign,a.host_id AS hostId,
  a.execution_state AS state,t.current_attempt_id AS current,c.role,r.pipeline_id AS pipeline,r.version,c.stage_key AS stage,c.kind,c.step,
  a.fence_epoch AS fenceEpoch,a.fence_attempt AS fenceAttempt
  FROM execution_attempt a JOIN task t ON t.id=a.task_id
  LEFT JOIN pipeline_card c ON c.task_id=t.id LEFT JOIN pipeline_run r ON r.campaign_id=t.campaign_id`;

function cardOf(reader: SqlReader, nodeId: string, threadId: string) {
  return reader.get<Card>(CARD + " WHERE a.thread_node_id=? AND a.thread_id=?", [nodeId, threadId]);
}

function cardAllowed(reader: SqlReader, nodeId: string, binding: Binding, card: Card): boolean {
  return card.projectId === binding.projectId && card.current === card.attemptId && !terminal.has(card.state)
    && activeRequestBinding(reader, card.campaign, card.projectId, nodeId)?.id === binding.id;
}

function seenCard(context: TransportsContext, reader: SqlReader, seen: PluginAgentConfigurationContext, binding: Binding) {
  const card = cardOf(reader, context.nodeId, seen.thread.id);
  if (card) return cardAllowed(reader, context.nodeId, binding, card) ? card : null;
  const metadata = ImperiumMetadataFromHostSchema.parse({ pluginMetadata: seen.pluginMetadata, providerId: seen.provider.id });
  if (metadata.state === "absent") {
    const lineage = [seen.thread.id, seen.thread.parentThreadId, seen.thread.sourceThreadId];
    return seen.origin.pluginId === context.bb.pluginId || lineage.some(id => id !== null && managedThread(reader, id)) ? null : undefined;
  }
  if (metadata.state !== "dispatch" || !isPendingLaunch(reader, metadata,
    { id: seen.thread.id, projectId: seen.project.id, providerId: seen.provider.id })) return null;
  const pending = reader.get<Card>(CARD + " WHERE a.id=?", [metadata.value.attemptId]);
  return pending && cardAllowed(reader, context.nodeId, binding, pending) ? pending : null;
}

function stageRole(reader: SqlReader, { pipeline, version, stage }: Card): string | null {
  if (pipeline === null || version === null || stage === null) return null;
  const definition = readVersion(reader, pipeline, version)?.stages.find(item => item.key === stage);
  return definition && definition.kind !== "owner" ? definition.roles[0]?.role ?? null : null;
}

function cardGraphDuty(reader: SqlReader, card: Card): boolean {
  if (card.pipeline === INTRODUCTION_PIPELINE) return true;
  const role = card.kind === "verify" ? card.role : card.role ?? stageRole(reader, card);
  return hasCodeGraphDuty(role, card.kind);
}

function graphInToolset(reader: SqlReader, attemptId: string): boolean {
  if (readAttemptToolsetObservation(reader, attemptId)?.state !== "selected") return true;
  const { selected, legacyBridge } = pinnedToolset(reader, attemptId);
  return legacyBridge || selected.bridge.some(name => name === CODE_GRAPH_TOOL || (name.endsWith("_") && CODE_GRAPH_TOOL.startsWith(name)))
    || selected.servers.some(isRoleCodeGraph);
}

/** При configure тред может ещё числиться незавершённым пуском. При вызове нужна записанная привязка. */
export function graphConfiguration(context: TransportsContext, ports: CodeGraphToolSource | undefined, seen: PluginAgentConfigurationContext) {
  if (!ports || context.stopping()) return undefined;
  try {
    return context.storage.uow.read(reader => {
      const binding = bindingOf(reader, context.nodeId, seen.project.id);
      if (!binding) return undefined;
      const route = graphRoute(binding, seen.project.id);
      const available = ports.available?.(reader, binding.projectId, route) ?? hasBuilder(ports.read(reader, binding.projectId, route));
      if (!available) return undefined;
      const card = seenCard(context, reader, seen, binding);
      if (card === null || (card && !graphInToolset(reader, card.attemptId))) return undefined;
      const instructions = card && cardGraphDuty(reader, card) ? CODE_GRAPH_DUTY : undefined;
      return { tool: CODE_GRAPH_TOOL, instructions };
    });
  } catch {
    return undefined;
  }
}

function managedThread(reader: SqlReader, id: string): boolean {
  return reader.get(`SELECT 1 FROM execution_attempt WHERE thread_id=?
    UNION ALL SELECT 1 FROM pipeline_run WHERE main_thread=?
    UNION ALL SELECT 1 FROM meta WHERE key=? LIMIT 1`, [id, id, `imperium-thread:${id}`]) !== undefined;
}

async function ordinaryThread(context: TransportsContext, threadId: string, projectId: string, signal: AbortSignal): Promise<boolean> {
  const ancestry = new Set([threadId]);
  for (const id of ancestry) {
    if (ancestry.size > 32 || signal.aborted) return false;
    if (context.storage.uow.read(reader => managedThread(reader, id))) return false;
    const seen = await context.bb.sdk.threads.get({ threadId: id, signal });
    if (seen.id !== id || seen.projectId !== projectId || seen.originPluginId === context.bb.pluginId) return false;
    const metadata = await context.bb.sdk.threads.getPluginMetadata({ threadId: id, signal });
    if (metadata.imperium !== undefined) return false;
    if (seen.parentThreadId) ancestry.add(seen.parentThreadId);
    if (seen.sourceThreadId) ancestry.add(seen.sourceThreadId);
  }
  return true;
}

function portsOf(context: TransportsContext, ports: CodeGraphToolSource): CodeGraphToolPorts {
  const branch = createRequestBranch(context.bb);
  return {
    ...ports,
    source: ports.source ?? (async (projectId, signal) => (await introductionSource(context.bb.sdk, projectId, undefined, signal)) ?? undefined),
    workspace: ports.workspace ?? (async (_threadId, environmentId, signal) => {
      const room = await context.bb.sdk.environments.get({ environmentId, signal });
      return room.path === null ? undefined : { ...room, path: room.path };
    }),
    changed: ports.changed ?? (async (scope, source, copy, commit, signal) => {
      if (!scope.campaign || source.hostId !== copy.hostId) return undefined;
      const changed = await branch.readCopyChangedPaths({ hostId: source.hostId, repository: source.path, request: scope.campaign }, copy.path, commit, { signal });
      return changed.ok ? changed.value : undefined;
    }),
    schemeBasis: ports.schemeBasis ?? (async (scope, source, copy, signal) => {
      if (!scope.campaign || source.hostId !== copy.hostId) return undefined;
      const read = await branch.schemeGraphBasis({ hostId: source.hostId, repository: source.path, request: scope.campaign }, { path: copy.path }, { signal });
      return read.ok ? read.value : undefined;
    }),
  };
}

function resolveAt(context: TransportsContext, reader: SqlReader, threadId: string, projectId: string) {
  const binding = bindingOf(reader, context.nodeId, projectId);
  const card = cardOf(reader, context.nodeId, threadId);
  if (!binding || (card && !cardAllowed(reader, context.nodeId, binding, card))) return undefined;
  const scope: GraphScope = { projectId: binding.projectId, bbProjectId: projectId,
    ...(card ? { campaign: card.campaign, hostId: card.hostId } : {}) };
  return { binding, card, scope };
}

function resolve(context: TransportsContext, threadId: string, projectId: string) {
  return context.storage.uow.read(reader => resolveAt(context, reader, threadId, projectId));
}

function unchanged(initial: NonNullable<ReturnType<typeof resolve>>, current: ReturnType<typeof resolve>): boolean {
  return current?.binding.id === initial.binding.id && current.binding.rev === initial.binding.rev
    && current.binding.sourceRef === initial.binding.sourceRef
    && current.binding.projectId === initial.binding.projectId && current.card?.attemptId === initial.card?.attemptId
    && current.card?.campaign === initial.card?.campaign && current.card?.hostId === initial.card?.hostId
    && current.card?.fenceEpoch === initial.card?.fenceEpoch && current.card?.fenceAttempt === initial.card?.fenceAttempt;
}

async function authorized(context: TransportsContext, threads: ThreadsPort, caller: PluginAgentToolContext, signal: AbortSignal) {
  const { threadId, projectId } = caller;
  const thread = await threads.getThread({ threadId }, { signal });
  if (!thread.ok || thread.value.id !== threadId || thread.value.projectId !== projectId) return undefined;
  if (thread.value.archivedAt !== null || thread.value.deletedAt !== null) return undefined;
  const access = resolve(context, threadId, projectId);
  if (!access) return undefined;
  if (!access.card && (thread.value.imperium.state !== "absent" || !await ordinaryThread(context, threadId, projectId, signal))) return undefined;
  const { environmentId } = thread.value;
  const remembered = access.card && context.storage.uow.read(reader => rememberedEnvironment(reader, threadId));
  if (remembered !== undefined && remembered !== environmentId) return undefined;
  const toolsetCopy = access.card && environmentId && context.storage.uow.read(reader => reader.get(
    `SELECT 1 FROM meta WHERE key GLOB 'toolset-copy:*'
      AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.environmentId')=? LIMIT 1`, [environmentId],
  ) !== undefined);
  return { ...access, environmentId, toolsetCopy };
}

type Access = NonNullable<Awaited<ReturnType<typeof authorized>>>;
type Workspace = NonNullable<Awaited<ReturnType<CodeGraphToolPorts["workspace"]>>>;
type Location = NonNullable<Awaited<ReturnType<CodeGraphToolPorts["source"]>>>;

const samePlace = (a: Location | undefined, b: Location | undefined): boolean => a?.hostId === b?.hostId && a?.path === b?.path;

function ownedCopy(copy: Workspace, environmentId: string, threadId: string, { card, scope, toolsetCopy }: Access): boolean {
  // BB может не заполнить heldBy. Тогда принадлежность подтверждает окружение действующей попытки.
  return copy.id === environmentId && copy.projectId === scope.bbProjectId && copy.hostId === card?.hostId
    && (copy.heldBy === null || copy.heldBy === `thread:${threadId}` || (copy.heldBy === "user" && toolsetCopy === true)) && copy.status === "ready" && copy.path.startsWith("/")
    && (copy.workspaceProvisionType === "managed-worktree" || (copy.managed && copy.isWorktree));
}

async function graphLocation(ports: CodeGraphToolPorts, access: Access, graph: GraphSnapshot,
  threadId: string, signal: AbortSignal) {
  const { binding, card, scope, environmentId } = access;
  const source = await ports.source(scope.bbProjectId, signal);
  if (!source || (graph.bindingId !== undefined && graph.bindingId !== binding.id)) return undefined;
  if (graph.sourceKey !== undefined && graph.sourceKey !== projectSourceKey({ type: "local_path", ...source })) return undefined;
  if (!card) return { source };
  if (!environmentId || signal.aborted) return undefined;
  const copy = await ports.workspace(threadId, environmentId, signal);
  return copy && ownedCopy(copy, environmentId, threadId, access) && !samePlace(source, copy) ? { source, copy } : undefined;
}

async function stillReadable(context: TransportsContext, threads: ThreadsPort, ports: CodeGraphToolPorts,
  caller: PluginAgentToolContext, access: Access, graph: GraphSnapshot, place: NonNullable<Awaited<ReturnType<typeof graphLocation>>>, signal: AbortSignal) {
  const active = () => !signal.aborted && !context.stopping();
  if (!active()) return false;
  const fresh = await authorized(context, threads, caller, signal);
  if (!fresh || fresh.environmentId !== access.environmentId || !unchanged(access, fresh)) return false;
  const checked = await graphLocation(ports, fresh, graph, caller.threadId, signal);
  return checked !== undefined && samePlace(checked.source, place.source) && samePlace(checked.copy, place.copy)
    && active() && unchanged(access, resolve(context, caller.threadId, caller.projectId));
}

async function ask(context: TransportsContext, threads: ThreadsPort, ports: CodeGraphToolPorts, input: NonNullable<ReturnType<typeof parseQuestion>>,
  caller: PluginAgentToolContext, signal: AbortSignal): Promise<PluginAgentToolResult> {
  const { threadId, projectId } = caller;
  const stopped = () => signal.aborted || context.stopping();
  const access = await authorized(context, threads, caller, signal);
  if (!access || stopped()) return denied();
  const { binding, scope } = access;
  const route = graphRoute(binding, projectId);
  const stillAllowed = () => !stopped() && unchanged(access, resolve(context, threadId, projectId));
  await ports.refresh?.(route, signal);
  if (!stillAllowed()) return denied();
  const graph = context.storage.uow.read(reader => ports.read(reader, scope.projectId, route));
  if (!hasBuilder(graph)) return text(graphReason("not_installed"), true);
  const place = await graphLocation(ports, access, graph, threadId, signal);
  if (!place || !stillAllowed()) return denied();
  const mapContext = input.ask === "impact" ? context.storage.uow.read(reader => {
    const map = readProjectMap(reader, scope.projectId);
    if (!map) return { parts: [] };
    if (graph.bindingId === binding.id && map.bindingId === binding.id && graph.sourceKey && map.sourceKey === graph.sourceKey) {
      return { parts: map.map.parts };
    }
    return { parts: [], partsNote: "Карта пропущена: привязка или источник отличаются от графа." };
  }) : { parts: [] };
  const result = await answerGraph({ ports, scope, graph, ...place, ...mapContext, signal }, input);
  if (!await stillReadable(context, threads, ports, caller, access, graph, place, signal)) return denied();
  return result.ok ? text(limited(result.value)) : text(graphReason(result.code), true);
}

export function registerCodeGraphTool(context: TransportsContext, threads: ThreadsPort, source: CodeGraphToolSource): void {
  const ports = portsOf(context, source);
  registerImperiumTool(context.bb.agents, { name: CODE_GRAPH_TOOL, parameters: PARAMETERS,
    description: "Связи файлов, функции и последствия правки в своём проекте. Вывод подтверди кодом." },
  async (body, caller) => {
    const input = parseQuestion(body);
    if (!input) return text("Укажи вид запроса и относительный путь или имя функции. Для path укажи обе точки.", true);
    const result = await read({ signal: caller.signal }, signal => ask(context, threads, ports, input, caller, signal));
    if (result.ok) return result.value;
    if (result.error.code === "AdapterTimeout") return text("Граф не ответил за 15 секунд.", true);
    return text("Не удалось прочитать граф кода.", true);
  });
}
