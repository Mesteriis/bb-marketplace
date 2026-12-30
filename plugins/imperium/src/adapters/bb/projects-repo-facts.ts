import { projectCodeBranch } from "./project-code-ref.ts";
// P3C-09: источник доверенных фактов репозитория для `project.bind` (P3B-09) — серверная часть. Выбирает источник проекта
// BB, вызывает host и разбирает ответ. Из вызова берутся только идентификатор проекта BB и проверяемый коммит; путь — из
// `sources`, узел — свой. Каждый отказ — причина из закрытого перечня, без пути и адреса.
import type { BbPluginApi, PluginBbSdk } from "@get-bb/plugin-sdk";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { BbProject } from "../../core/application/projects/project-read.ts";
import type { RepoAnswer, RepoFacts, RepoFactsRequest, RepoFactsSource, RepoRefusal } from "../../core/application/projects/repo-facts.ts";
import type { IntroductionObservation } from "../../core/application/ops/project-introduce.ts";
import { estimateTokens, type IntroductionFlags, type IntroductionPreview, type InventoryAnswer } from "../../core/domain/introduction.ts";
import { inventoryContract } from "./project-inventory.ts";
import { projectSourceKey } from "./pipeline-files.ts";
import { createHostReader, type HostRead } from "./host-read.ts";
import { HostRepoAnswerSchema, normalizeRemote, repoFactsContract, type HostRepoAnswer } from "./projects-repo-facts-host.ts";

export interface RepoFactsBb {
  readonly sdk: {
    readonly projects: Pick<PluginBbSdk["projects"], "get" | "list"> & Partial<Pick<PluginBbSdk["projects"], "branches">>;
    readonly hosts: Pick<PluginBbSdk["hosts"], "list">;
  };
  readonly hosts: Pick<BbPluginApi["hosts"], "experimental_client">;
}

export interface RepoFactsSourceDeps {
  /** Свой узел: факты снимаются только со своих host. */
  readonly nodeId: string;
  readonly readTimeoutMs?: number;
}

export interface ProjectsRepoFactsSource extends RepoFactsSource {
  /** Проекты BB своего узла для выбора в диалоге привязки; не прочитаны — отказ, а не пустой перечень. */
  projects(includePaths?: boolean): Promise<readonly BbProject[]>;
  observeIntroduction(request: RepoFactsRequest, full: boolean, cancelled: () => boolean, signal?: AbortSignal): Promise<IntroductionObservation>;
  previewIntroduction(bbProjectId: string, flags: IntroductionFlags, signal?: AbortSignal): Promise<IntroductionPreview>;
}

const READ_MS = 30_000;
const HOST_CALL_MS = 30_000;

type Reason = RepoRefusal["refused"];
const refused = (reason: Reason): RepoRefusal => ({ refused: reason });

const Local = z.object({ id: z.string().min(1), type: z.literal("local_path"), hostId: z.string().min(1), path: z.string(), isDefault: z.boolean().optional() });
const Source = z.union([Local, z.object({ type: z.string().refine((type) => type !== "local_path") })]);
const Project = z.object({ id: z.string().min(1), name: z.string(), sources: z.array(Source) });
const Hosts = z.array(z.object({ id: z.string() }));
type LocalSource = z.infer<typeof Local>;

interface Ctx {
  readonly bb: RepoFactsBb;
  readonly deps: RepoFactsSourceDeps;
  readonly read: HostRead;
}

async function parsed<T>(ctx: Ctx, schema: z.ZodType<T>, call: (signal: AbortSignal) => Promise<unknown>, outside?: AbortSignal): Promise<T | undefined> {
  const raw = await ctx.read<unknown>({ signal: outside }, call);
  const value = raw.ok ? schema.safeParse(raw.value) : undefined;
  return value?.success === true ? value.data : undefined;
}

const localSources = (sources: z.infer<typeof Source>[]): LocalSource[] => sources.filter((s): s is LocalSource => s.type === "local_path");

/** Таблица выбора источника: первая подходящая строка. */
function selected(sources: z.infer<typeof Source>[]): LocalSource | RepoRefusal {
  const local = localSources(sources);
  if (local.length === 0) return refused("source_missing");
  const marked = local.filter((s) => s.isDefault === true);
  const chosen = marked.length === 0 ? local : marked;
  return chosen.length === 1 ? (chosen[0] as LocalSource) : refused("source_ambiguous");
}

async function sourceOf(ctx: Ctx, projectId: string, outside?: AbortSignal): Promise<LocalSource | RepoRefusal> {
  const project = await parsed(ctx, Project, (signal) => ctx.bb.sdk.projects.get({ projectId, signal }), outside);
  if (project === undefined || project.id !== projectId) return refused("project_unreadable");
  return selected(project.sources);
}

const ownHosts = (ctx: Ctx, outside?: AbortSignal) => parsed(ctx, Hosts, (signal) => ctx.bb.sdk.hosts.list({ signal }), outside);

/** Источник выбран, host свой, путь годен для передачи на host. */
async function usableSource(ctx: Ctx, projectId: string, stopped?: () => boolean, signal?: AbortSignal): Promise<LocalSource | RepoRefusal> {
  const source = await sourceOf(ctx, projectId, signal);
  if ("refused" in source) return source;
  if (stopped?.()) return refused("host_no_answer");
  const hosts = await ownHosts(ctx, signal);
  if (hosts === undefined) return refused("host_no_answer");
  if (!hosts.some((host) => host.id === source.hostId)) return refused("source_foreign_host");
  return isAbsolute(source.path) && !/[\r\n\0]/.test(source.path) ? source : refused("source_path_invalid");
}

async function hostAnswer(ctx: Ctx, source: LocalSource, anchorCommit: string | undefined, checkTree = false, signal?: AbortSignal, branch?: string): Promise<HostRepoAnswer | undefined> {
  try {
    const client = ctx.bb.hosts.experimental_client({ contract: repoFactsContract });
    const input = { path: source.path, ...(anchorCommit === undefined ? {} : { anchorCommit }), ...(checkTree ? { checkTree } : {}), ...(branch === undefined ? {} : { branch }) };
    const raw = await client.call("collectRepoFacts", input, { hostId: source.hostId, timeoutMs: HOST_CALL_MS, ...(signal === undefined ? {} : { signal }) });
    return HostRepoAnswerSchema.parse(raw);
  } catch {
    return undefined;
  }
}

function factsOf(ctx: Ctx, request: RepoFactsRequest, answer: Extract<HostRepoAnswer, { ok: true }>): RepoFacts | RepoRefusal {
  const { objectFormat, headCommit, roots, incomplete, anchor } = answer;
  // Host уже нормализовал адрес; здесь то же правило ещё раз: его ответ — не доказательство.
  const sourceRef = answer.sourceRef === null ? null : normalizeRemote(answer.sourceRef);
  if (sourceRef === undefined) return refused("repo_config_not_allowed");
  return {
    nodeId: ctx.deps.nodeId, bbProjectId: request.bbProjectId, sourceRef, objectFormat, headCommit: headCommit ?? undefined, roots, incomplete,
    ...(anchor === undefined ? {} : { anchor }),
  };
}

/** После чтения репозитория проект перечитывается: выбранный источник тот же. */
async function unchanged(ctx: Ctx, projectId: string, before: LocalSource, signal?: AbortSignal): Promise<RepoRefusal | undefined> {
  const after = await sourceOf(ctx, projectId, signal);
  if ("refused" in after) return after.refused === "project_unreadable" ? after : refused("source_changed");
  return after.id === before.id && after.hostId === before.hostId && after.path === before.path ? undefined : refused("source_changed");
}

async function collect(ctx: Ctx, request: RepoFactsRequest): Promise<RepoAnswer> {
  const source = await usableSource(ctx, request.bbProjectId);
  if ("refused" in source) return source;
  const expected = request.expectedSource;
  if (expected !== undefined && (source.hostId !== expected.hostId || source.path !== expected.path)) return refused("source_changed");
  const answer = await hostAnswer(ctx, source, request.anchorCommit);
  if (answer === undefined) return refused("host_no_answer");
  if (!answer.ok) {
    const { ok: _ok, reason, ...details } = answer;
    return { refused: reason, ...details };
  }
  return (await unchanged(ctx, request.bbProjectId, source)) ?? factsOf(ctx, request, answer);
}

const inventoryUnavailable = { ok: false, code: "git_unavailable" } as const;

async function inventory(ctx: Ctx, source: LocalSource, commit?: string, signal?: AbortSignal): Promise<InventoryAnswer> {
  try {
    const client = ctx.bb.hosts.experimental_client({ contract: inventoryContract });
    const input = { path: source.path, ...(commit === undefined ? {} : { commit }) };
    const raw = await client.call("readProjectInventory", input, { hostId: source.hostId, timeoutMs: HOST_CALL_MS, ...(signal === undefined ? {} : { signal }) });
    return inventoryContract.readProjectInventory.output.parse(raw);
  } catch {
    return inventoryUnavailable;
  }
}

async function observeIntroduction(ctx: Ctx, request: RepoFactsRequest, full: boolean, cancelled: () => boolean, signal?: AbortSignal): Promise<IntroductionObservation> {
  const stopped = () => cancelled() || signal?.aborted === true;
  if (stopped()) return inventoryUnavailable;
  const source = await usableSource(ctx, request.bbProjectId, stopped, signal);
  if ("refused" in source || stopped()) return inventoryUnavailable;
  const branch = await ctx.read({ signal }, bound => projectCodeBranch(ctx.bb.sdk, request.bbProjectId, source.hostId, bound));
  if (!branch.ok || stopped()) return inventoryUnavailable;
  const answer = await hostAnswer(ctx, source, request.anchorCommit, !full, signal, branch.value);
  if (answer?.ok !== true || stopped()) return inventoryUnavailable;
  if (answer.headCommit === null || answer.emptyTree === true) return { ok: false, code: "no_commits" };
  const facts = factsOf(ctx, request, answer);
  if ("refused" in facts || (!full && answer.emptyTree !== false)) return inventoryUnavailable;
  const read = full ? await inventory(ctx, source, answer.headCommit, signal) : undefined;
  if (stopped()) return inventoryUnavailable;
  if (read?.ok === false) return read;
  if (await unchanged(ctx, request.bbProjectId, source, signal) !== undefined || stopped()) return inventoryUnavailable;
  return { ok: true, facts, ...(read === undefined ? {} : { value: read.value, sourceKey: projectSourceKey(source) }) };
}

async function previewIntroduction(ctx: Ctx, bbProjectId: string, flags: IntroductionFlags, signal?: AbortSignal): Promise<IntroductionPreview> {
  const stopped = () => signal?.aborted === true;
  const source = await usableSource(ctx, bbProjectId, stopped, signal);
  if ("refused" in source || stopped()) return inventoryUnavailable;
  const branch = await ctx.read({ signal }, bound => projectCodeBranch(ctx.bb.sdk, bbProjectId, source.hostId, bound));
  if (!branch.ok || stopped()) return inventoryUnavailable;
  let commit: string | undefined;
  if (branch.value !== undefined) {
    const answer = await hostAnswer(ctx, source, undefined, false, signal, branch.value);
    if (answer?.ok !== true || stopped()) return inventoryUnavailable;
    if (answer.headCommit === null) return { ok: false, code: "no_commits" };
    commit = answer.headCommit;
  }
  const read = await inventory(ctx, source, commit, signal);
  if (!read.ok) return read;
  if (commit !== undefined && read.value.commit !== commit) return inventoryUnavailable;
  if (stopped() || await unchanged(ctx, bbProjectId, source, signal) !== undefined) return inventoryUnavailable;
  const { dirty, files } = read.value;
  return { ok: true, dirty, files: files.length, lines: files.reduce((total, file) => total + file.lines, 0), tokens: estimateTokens(files, flags) };
}

async function ownProjects(ctx: Ctx, includePaths: boolean): Promise<BbProject[]> {
  const [projects, hosts] = await Promise.all([parsed(ctx, z.array(Project), (signal) => ctx.bb.sdk.projects.list({ signal })), ownHosts(ctx)]);
  if (projects === undefined || hosts === undefined) throw new Error("project_unreadable");
  const own = new Set(hosts.map((host) => host.id));
  return projects.filter((p) => localSources(p.sources).some((s) => own.has(s.hostId))).map(({ id, name, sources }) =>
    ({ id, name, ...(includePaths ? { paths: localSources(sources).map(({ hostId, path }) => ({ hostId, path })) } : {}) }));
}

export function createProjectsRepoFactsSource(bb: RepoFactsBb, deps: RepoFactsSourceDeps): ProjectsRepoFactsSource {
  const ctx: Ctx = { bb, deps, read: createHostReader({ defaultTimeoutMs: deps.readTimeoutMs ?? READ_MS }) };
  return {
    collect: (request) => collect(ctx, request), projects: (includePaths = false) => ownProjects(ctx, includePaths),
    observeIntroduction: (request, full, cancelled, signal) => observeIntroduction(ctx, request, full, cancelled, signal),
    previewIntroduction: (bbProjectId, flags, signal) => previewIntroduction(ctx, bbProjectId, flags, signal),
  };
}
