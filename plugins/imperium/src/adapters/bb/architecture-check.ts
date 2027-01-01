import { compareScheme } from "../../core/domain/scheme-check.ts";
import { safeReportPath } from "../../core/context/sensitive/mask.ts";
import type { Scheme } from "../../core/domain/project-scheme.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { readProjectMap } from "../../core/storage/project-map.ts";
import { projectedFileEdges, type CodeGraphToolPorts } from "./code-graph-tool-query.ts";
import { graphRoute, graphStillReadable, graphWorkspace, type graphThreadAccess } from "./code-graph-tool.ts";

type Access = NonNullable<Awaited<ReturnType<typeof graphThreadAccess>>>;
type Recheck = Parameters<typeof graphStillReadable>;
const unavailable = (reason: string) => ({ status: "not_checked", reason, results: [] });

function checkInput(reader: SqlReader, ports: CodeGraphToolPorts, access: Access) {
  const { projectId, bbProjectId } = access.scope;
  const graph = ports.read(reader, projectId, graphRoute(access.binding, bbProjectId));
  const map = readProjectMap(reader, projectId);
  if (!map || !graph.files?.edges || graph.bindingId !== map.bindingId || graph.sourceKey !== map.sourceKey) return undefined;
  if (graph.files.stale || graph.files.edges.some(edge => edge.stale)) return undefined;
  return { graph, parts: map.map.parts };
}

async function initialGraph(ports: CodeGraphToolPorts, graph: NonNullable<ReturnType<typeof checkInput>>["graph"],
  place: { source: { hostId: string; path: string } }, commit: string, signal: AbortSignal) {
  const saved = graph.files;
  const builder = graph.copyFiles === undefined ? saved?.builder : graph.copyFiles;
  if (!builder || !saved) return undefined;
  if (saved.commit === commit && saved.edges?.every(edge => (edge.commit ?? commit) === commit)) return saved.edges;
  const reply = await ports.query(place.source.hostId, { builder, repository: place.source.path, commit, ask: { kind: "files" } }, signal);
  return reply.ok && "files" in reply && reply.commit === commit && !reply.hidden ? reply.files : undefined;
}

const completeFiles = (answer: Awaited<ReturnType<typeof projectedFileEdges>>) =>
  answer.ok && "complete" in answer && answer.complete ? answer.files : undefined;

function displayPath(path: string): string {
  const signs = [...safeReportPath(path)];
  return signs.length <= 200 ? signs.join("") : signs.slice(0, 199).join("") + "…";
}

function checkedResult({ findings, unchecked }: ReturnType<typeof compareScheme>) {
  return { status: "checked", results: findings,
    ...(unchecked && { unchecked: { count: unchecked.count, paths: unchecked.paths.map(displayPath) } }),
  };
}

export async function checkArchitecture(context: Recheck[0], threads: Recheck[1], ports: CodeGraphToolPorts | undefined,
  caller: Recheck[3], access: Access, base: Scheme, scheme: Scheme, signal: AbortSignal) {
  if (!ports) return unavailable("Граф файлов недоступен.");
  const input = context.storage.uow.read(reader => checkInput(reader, ports, access));
  if (!input) return unavailable("Нужен свежий граф файлов для текущей карты.");
  const place = await graphWorkspace(ports, access, input.graph, caller.threadId, signal);
  if (!place?.copy) return unavailable("Рабочая копия карточки недоступна.");
  const basis = await ports.schemeBasis?.(access.scope, place.source, place.copy, signal);
  if (!basis) return unavailable("Исходный коммит рабочей копии недоступен.");
  const before = await initialGraph(ports, input.graph, place, basis.base, signal);
  if (!before) return unavailable("Нет точного исходного графа файлов.");
  const graph = { ...input.graph, files: { ...input.graph.files!, commit: basis.base, edges: before } };
  const after = completeFiles(await projectedFileEdges({ ports: { ...ports, changed: async () => basis.paths }, scope: access.scope, graph,
    parts: input.parts, ...place, signal }));
  const inherited = basis.inherited === undefined ? [] : await initialGraph(ports, input.graph, place, basis.inherited, signal);
  if (!await graphStillReadable(context, threads, ports, caller, access, input.graph, place, signal)) return undefined;
  if (!after || !inherited) return unavailable("Изменения рабочей копии не сверены.");
  return checkedResult(compareScheme(base, scheme, input.parts, before, after, inherited, basis.added));
}
