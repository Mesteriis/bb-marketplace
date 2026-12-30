import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { mkdir, realpath } from "node:fs/promises";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { IDEAS_BINDING, IDEAS_NAME, ideasKey, ideasPendingKey, readIdeasPending, type IdeasPending } from "../../core/application/projects/ideas.ts";
import type { Tx, UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { RepoGitRefused } from "./projects-repo-facts-host.ts";
import { entryAt, normalizedPath, publishRepository, repositoryParent, RepositoryGitFailed, RepositoryPathTaken, stageRepository } from "./empty-repository.ts";

type Projects = Awaited<ReturnType<PluginBbSdk["projects"]["list"]>>;
export type IdeasStep = "settings" | "directory" | "git" | "bb_project" | "binding";
export class IdeasUnavailable extends Error {
  constructor(readonly step: IdeasStep) { super(step); }
}

const AUTO_PATH = "ideas-project.default-path";

interface Deps {
  readonly sdk: Pick<PluginBbSdk, "system" | "projects">;
  readonly uow: Pick<UnitOfWork, "read" | "run">;
  readonly nodeId: string;
  readonly now: () => number;
  readonly settings: () => Promise<string>;
}

const valid = (path: string) => isAbsolute(path) && !/[\x00-\x1f]/u.test(path) && dirname(path) !== path;
const localSources = (project: Projects[number], hostId: string) =>
  project.sources.filter((s) => s.type === "local_path" && s.hostId === hostId && valid(s.path));

const localPath = (project: Projects[number], hostId: string) => {
  const local = localSources(project, hostId);
  return local.find((s) => s.isDefault)?.path ?? local[0]?.path;
};

const stored = (deps: Deps, key: string) => deps.uow.read((reader) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value);
const knownPath = (deps: Deps, id: string) => stored(deps, ideasKey(deps.nodeId, id));

function lastUse(project: Projects[number]): number {
  const threads = "threads" in project ? project.threads : [];
  return threads.reduce((last, thread) => Math.max(last, thread.updatedAt), project.updatedAt ?? 0);
}

async function defaultPath(deps: Deps, projects: Projects, hostId: string) {
  const recent = deps.uow.read((reader) => reader.all<{ id: string; at: number }>(
    `SELECT b.bb_project_id AS id, MAX(b.updated_at, COALESCE((SELECT MAX(c.updated_at) FROM campaign c WHERE c.project_id = b.project_id), 0)) AS at
     FROM project_binding b WHERE b.node_id = ? AND b.state = 'active' AND NOT ${IDEAS_BINDING}`, [deps.nodeId],
  ));
  const byId = new Map(recent.map(({ id, at }) => [id, at]));
  const ordinary = projects.filter((p) => p.kind !== "personal" && knownPath(deps, p.id) === undefined);
  const ranked = ordinary.map((project) => ({ path: localPath(project, hostId), at: Math.max(byId.get(project.id) ?? 0, lastUse(project)) }));
  for (const { path } of ranked.sort((a, b) => b.at - a.at)) {
    if (path === undefined) continue;
    const parent = await repositoryParent(dirname(path)).catch(() => undefined);
    if (parent !== undefined) return { path: join(parent, IDEAS_NAME), createParent: false };
  }
  return { path: join(homedir(), "Projects", IDEAS_NAME), createParent: true };
}

async function selected(deps: Deps) {
  const setting = (await deps.settings().catch(() => { throw new IdeasUnavailable("settings"); })).trim();
  const saved = setting || stored(deps, AUTO_PATH);
  if (saved === undefined) return { path: undefined, automatic: true };
  const path = normalizedPath(saved);
  if (!valid(saved) || !valid(path)) throw new IdeasUnavailable("settings");
  return { path, automatic: setting === "" };
}

async function contextOf(deps: Deps, needActivity: boolean) {
  try {
    const [config, projects] = await Promise.all([
      deps.sdk.system.config({ signal: AbortSignal.timeout(10_000) }),
      deps.sdk.projects.list({ ...(needActivity ? { include: "threads" } : {}), signal: AbortSignal.timeout(10_000) }),
    ]);
    if (!config.primaryHostId) throw new Error("host_unavailable");
    return { projects, hostId: config.primaryHostId };
  } catch {
    throw new IdeasUnavailable("bb_project");
  }
}

async function matches(projects: Projects, hostId: string, requested: string) {
  const canonical = (path: string) => realpath(path).catch(() => normalize(path));
  const target = await canonical(requested);
  return (await Promise.all(projects.map(async (project) => {
    const paths = await Promise.all(localSources(project, hostId).map((s) => canonical(s.path)));
    return paths.includes(target) ? project : undefined;
  }))).filter((project) => project !== undefined);
}

function write(deps: Deps, change: (tx: Tx, put: (key: string, value: string) => void) => void) {
  const at = deps.now();
  const wrote = deps.uow.run((tx) => change(tx, (key, value) => tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'ideas-project') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, at, at],
  )));
  if (!wrote.ok) throw new IdeasUnavailable("binding");
}

function advance(deps: Deps, plan: IdeasPending, phase = plan.phase) {
  write(deps, (_tx, put) => put(ideasPendingKey(deps.nodeId), JSON.stringify({ ...plan, phase })));
}

function finish(deps: Deps, plan: IdeasPending, id: string) {
  write(deps, (tx, put) => {
    put(ideasKey(deps.nodeId, id), plan.path);
    if (plan.automatic) put(AUTO_PATH, plan.path);
    tx.run("DELETE FROM meta WHERE key = ?", [ideasPendingKey(deps.nodeId)]);
  });
}

function repositoryFailure(error: unknown, path: string, step: "directory" | "git" = "directory"): never {
  if (error instanceof RepositoryPathTaken) throw new RepositoryPathTaken(path);
  if (error instanceof IdeasUnavailable) throw error;
  if (error instanceof RepoGitRefused || error instanceof RepositoryGitFailed) throw new IdeasUnavailable("git");
  throw new IdeasUnavailable(step);
}

async function parentOf(plan: IdeasPending, create: boolean) {
  const parent = dirname(plan.path);
  try {
    if (plan.createParent && !(await entryAt(parent))) {
      await repositoryParent(dirname(parent));
      if (!create) return parent;
      await mkdir(parent);
    }
    return await repositoryParent(parent);
  } catch (error) {
    return repositoryFailure(error, plan.path);
  }
}

async function ensureRepo(deps: Deps, plan: IdeasPending): Promise<IdeasPending> {
  await parentOf(plan, true);
  try {
    const staged = plan.staged ?? await stageRepository(plan.path);
    const ready = { ...plan, staged };
    advance(deps, ready);
    await publishRepository(plan.path, staged);
    return ready;
  } catch (error) {
    return repositoryFailure(error, plan.path, "git");
  }
}

async function createProject(deps: Deps, hostId: string, path: string): Promise<string> {
  try {
    const created = await deps.sdk.projects.create({ name: IDEAS_NAME, source: { type: "local_path", hostId, path } });
    if (!created.id || localPath(created, hostId) !== path) throw new Error("project_unreadable");
    return created.id;
  } catch {
    throw new IdeasUnavailable("bb_project");
  }
}

async function registeredAt(deps: Deps, plan: IdeasPending, projects: Projects, fresh: boolean) {
  const same = await matches(projects, plan.hostId, plan.path);
  if (same.length > 1) throw new RepositoryPathTaken(plan.path);
  const project = same[0];
  if (project === undefined) return { id: undefined, known: false };
  const path = knownPath(deps, project.id);
  if (path === plan.path) return { id: project.id, known: true };
  if (path !== undefined || fresh || plan.phase !== "bb_project") throw new RepositoryPathTaken(plan.path);
  if (project.name !== IDEAS_NAME || project.sources.length !== 1) throw new RepositoryPathTaken(plan.path);
  return { id: project.id, known: false };
}

async function beginPlan(deps: Deps, plan: IdeasPending) {
  await parentOf(plan, false);
  if (await entryAt(plan.path)) throw new RepositoryPathTaken(plan.path);
  advance(deps, plan);
}

const paired = (deps: Deps, id: string) => deps.uow.read((reader) =>
  reader.get("SELECT 1 FROM project_binding WHERE node_id = ? AND bb_project_id = ?", [deps.nodeId, id])) !== undefined;

async function keepRegisteredIdeas(deps: Deps, old: IdeasPending | undefined, projects: Projects, hostId: string) {
  if (old?.phase !== "bb_project" || old.hostId !== hostId) return;
  const found = await registeredAt(deps, old, projects, false).catch(() => undefined);
  if (found?.id === undefined || found.known || paired(deps, found.id)) return;
  const id = found.id;
  // Ответ BB мог потеряться. Сохраняем назначение уже созданного проекта при смене настройки.
  write(deps, (_tx, put) => put(ideasKey(deps.nodeId, id), old.path));
}

async function continuePlan(deps: Deps, plan: IdeasPending, projects: Projects, fresh: boolean) {
  const registered = await registeredAt(deps, plan, projects, fresh);
  if (registered.known) return registered.id!;
  if (fresh) await beginPlan(deps, plan);
  const ready = await ensureRepo(deps, plan);
  advance(deps, ready, "bb_project");
  const id = registered.id ?? await createProject(deps, plan.hostId, plan.path);
  // Пока ответ BB был неизвестен, другой вызов мог привязать проект как обычный.
  const key = ideasKey(deps.nodeId, id);
  if (paired(deps, id) && stored(deps, key) === undefined) throw new RepositoryPathTaken(plan.path);
  finish(deps, plan, id);
  return id;
}

export function createIdeasProject(deps: Deps) {
  const selection = async () => {
    const configured = await selected(deps);
    const pending = deps.uow.read((reader) => readIdeasPending(reader, deps.nodeId));
    if (pending === undefined) return { ...configured, current: undefined, previous: undefined };
    const path = normalizedPath(pending.path);
    if (!configured.automatic && configured.path !== path) return { ...configured, current: undefined, previous: { ...pending, path } };
    return { path, automatic: pending.automatic, current: { ...pending, path }, previous: undefined };
  };
  return {
    async path() {
      const { path } = await selection();
      if (path !== undefined) return path;
      const { projects, hostId } = await contextOf(deps, true);
      return (await defaultPath(deps, projects, hostId)).path;
    },
    async prepare() {
      const { current, previous, path, automatic } = await selection();
      const { projects, hostId } = await contextOf(deps, path === undefined);
      if (current !== undefined && current.hostId !== hostId) throw new IdeasUnavailable("bb_project");
      const target = path === undefined ? await defaultPath(deps, projects, hostId) : { path, createParent: false };
      const plan: IdeasPending = current ?? { ...target, hostId, automatic, phase: "directory" };
      await keepRegisteredIdeas(deps, previous, projects, hostId);
      return { id: await continuePlan(deps, plan, projects, current === undefined), path: plan.path, hostId };
    },
  };
}
