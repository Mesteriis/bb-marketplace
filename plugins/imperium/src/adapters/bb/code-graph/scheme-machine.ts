import type { z } from "zod";
import { isSchemeSource } from "../../../core/domain/scheme-check.ts";
import type { SchemeGraphFact, SchemeGraphInput, SchemeGraphPort } from "../../../core/orchestration/pipeline/scheme-check.ts";
import type { TransportsContext } from "../imperium-start.ts";
import type { createRequestBranch } from "../request-branch.ts";
import { projectSourceKey } from "../pipeline-files.ts";
import { activeRequestBinding } from "../../../core/storage/pipeline-introduction.ts";
import { readProjectMap } from "../../../core/storage/project-map.ts";
import { codeGraphContract } from "./index.ts";
import { graphBuilderEnabled } from "./settings.ts";

type Branch = Pick<ReturnType<typeof createRequestBranch>, "workspaceOf" | "schemeGraphBasis">;

const unavailable = (reason: string): SchemeGraphFact => ({ kind: "unavailable", reason });
const docs = /(?:^|\/)(?:README|LICENSE|NOTICE|CHANGELOG)$|\.(?:md|mdx|txt|rst|adoc|org)$/i;
const builder = "ast-bro" as const;

async function initialOf(branch: Branch, { target, head, initial }: SchemeGraphInput, signal: AbortSignal) {
  if ("commit" in initial) return branch.schemeGraphBasis(target, { base: initial.commit, head }, { signal });
  const place = await branch.workspaceOf(initial.thread, { signal });
  return place.ok && place.value.hostId === target.hostId
    ? branch.schemeGraphBasis(target, { path: place.value.path, head }, { signal }) : undefined;
}

export function schemeGraphOnMachine(context: TransportsContext, branch: Branch, stopped: () => boolean, stopping: AbortSignal): SchemeGraphPort {
  const client = () => context.bb.hosts.experimental_client({ contract: codeGraphContract });
  const request = (input: SchemeGraphInput, commit: string, signal: AbortSignal) => client().call("codeGraphQuery",
    { builder, repository: input.target.repository, commit, ask: { kind: "files" } },
    { hostId: input.target.hostId, signal, timeoutMs: 26_000 });
  const enabled = (host: string) => context.storage.uow.read(reader => graphBuilderEnabled(reader, host, builder));
  const mapped = (input: SchemeGraphInput) => context.storage.uow.read(reader => {
    const { projectId, target } = input;
    const binding = activeRequestBinding(reader, target.request, projectId, context.nodeId);
    const map = readProjectMap(reader, projectId);
    return map && binding && map.bindingId === binding.id
      && map.sourceKey === projectSourceKey({ type: "local_path", hostId: target.hostId, path: target.repository });
  });
  return async input => {
    const signal = AbortSignal.any([stopping, AbortSignal.timeout(48_000)]);
    try { return await measure(input, signal, { stopped, branch, enabled, mapped, request }); }
    catch { return unavailable("Машина не завершила построение графа"); }
  };
}

type GraphReply = z.output<typeof codeGraphContract.codeGraphQuery.output>;

type CompareDeps = { stopped: () => boolean; branch: Branch; enabled: (host: string) => boolean;
  mapped: (input: SchemeGraphInput) => boolean | undefined;
  request: (input: SchemeGraphInput, commit: string, signal: AbortSignal) => Promise<GraphReply> };

async function measure(input: SchemeGraphInput, signal: AbortSignal, deps: CompareDeps): Promise<SchemeGraphFact> {
  if (deps.stopped()) return unavailable("Работа приостановлена");
  const basis = await initialOf(deps.branch, input, signal);
  if (!basis?.ok) return unavailable("Не найдена исходная вершина рабочей копии");
  if (basis.value.paths.every(path => docs.test(path))) return { kind: "skipped" };
  if (!basis.value.paths.some(isSchemeSource)) return unavailable("Для изменённых файлов нет поддерживаемого языка");
  if (!deps.enabled(input.target.hostId)) return unavailable("Построитель графа выключен");
  if (!deps.mapped(input)) return unavailable("Карта частей для текущего источника недоступна");
  const before = await deps.request(input, basis.value.base, signal);
  if (!fresh(before, basis.value.base)) return unavailable("Нет точного исходного графа");
  const after = await deps.request(input, input.head, signal);
  if (!fresh(after, input.head)) return unavailable("Нет точного графа сданной вершины");
  return includeInherited(deps, input, signal, { kind: "graph", before: before.files, after: after.files, added: basis.value.added }, basis.value.inherited);
}

const fresh = (reply: GraphReply, commit: string): reply is Extract<GraphReply, { ok: true }> & { files: NonNullable<Extract<GraphReply, { ok: true }>["files"]> } =>
  reply.ok && reply.commit === commit && reply.hidden === 0 && reply.files !== undefined;

async function includeInherited(deps: CompareDeps, input: SchemeGraphInput, signal: AbortSignal, files: Extract<SchemeGraphFact, { kind: "graph" }>,
  inherited: string | undefined): Promise<SchemeGraphFact> {
  if (!inherited) return files;
  if (inherited === input.head) return { ...files, inherited: files.after };
  const graph = await deps.request(input, inherited, signal);
  return fresh(graph, inherited) ? { ...files, inherited: graph.files } : unavailable("Не сверены связи соседних карточек");
}
