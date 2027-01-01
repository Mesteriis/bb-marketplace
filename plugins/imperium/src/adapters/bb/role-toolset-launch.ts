import { posix, win32 } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { InstalledTools, RoleToolset } from "../../core/domain/role-toolset.ts";
import type { SpawnRequest } from "../../core/ports/threads.ts";
import type { AttemptToolsetObservation } from "../../core/storage/attempt-toolset.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";

import type { AppliedToolsetFiles } from "./role-toolset-settings.ts";

type Branch = { kind: "default" } | { kind: "named"; name: string };
type Skill = { name: string; scope: string; pluginId: string | null; filePath: string };
export type ToolsetEnvironment = { id: string; status: string; path: string | null; baseBranch?: string | null };
export type ToolsetCopy = {
  name: string; projectId: string; hostId: string; touched: number; environmentId?: string; baseHead?: string; applied?: AppliedToolsetFiles;
  /** Вызов пуска в эту копию начат: до проверки занятости прежний путь закрыт. */
  spawning?: true;
};
type HostInput = { cwd: string; selected: RoleToolset; skills: InstalledTools["skills"]; legacyBuiltins: boolean; languageFallback?: true; previous?: AppliedToolsetFiles };
type Role = { selected: RoleToolset; legacyBuiltins: boolean; languageFallback?: true };
export interface ToolsetLaunchDeps {
  create(name: string, projectId: string, hostId: string, branch: Branch, signal: AbortSignal): Promise<ToolsetEnvironment>;
  get(id: string, signal: AbortSignal): Promise<ToolsetEnvironment | undefined>;
  find(copy: ToolsetCopy, signal: AbortSignal): Promise<ToolsetEnvironment | undefined>;
  occupied(id: string, signal: AbortSignal, includeArchived?: true): Promise<boolean>;
  head(hostId: string, cwd: string, signal: AbortSignal): Promise<string | null>;
  skills(projectId: string, environmentId: string, signal: AbortSignal): Promise<Skill[]>;
  prepare(hostId: string, input: HostInput, signal: AbortSignal): Promise<{ baseHead: string; missing: string[]; applied?: AppliedToolsetFiles }>;
  clean(copy: ToolsetCopy, environmentId: string, path: string, signal: AbortSignal, baseBranch?: string): Promise<boolean>;
  remove(id: string): Promise<void>;
  load(name: string): ToolsetCopy | undefined;
  save(copy: ToolsetCopy): void;
  list(): ToolsetCopy[];
  forget(name: string): void;
  role(attemptId: string): Role | undefined;
  observe(attemptId: string, value: AttemptToolsetObservation): void;
  observeMain?(reason: string): void;
  now(): number;
}

const EMPTY: Role = { selected: { strict: true, bridge: [], builtins: [], skills: [], servers: [] }, legacyBuiltins: false };
const GRACE_MS = 120_000;
/** Столько пуск ждёт свой набор, возвращаясь в очередь; потом идёт с полным. */
const LATE_MS = 60_000;
const CREATION_PENDING = "toolset_creation_pending";
const CLEANUP_COPY_MS = 8000;
const CLEANUP_PASS_MS = 15_000;
const HEAD = /^[a-f0-9]{40,64}$/u;

function choice(deps: ToolsetLaunchDeps, request: SpawnRequest): Role | undefined {
  if ("stopAtOnce" in request) return EMPTY;
  return "attemptId" in request.metadata ? deps.role(request.metadata.attemptId) : undefined;
}

function copyName(request: SpawnRequest, intentId?: string): string {
  // Главный тред заявки пускают заново с теми же данными: его пуски различает только намерение.
  const identity = "dispatchId" in request.metadata ? request.metadata.dispatchId : intentId ?? request.metadata;
  return "Imperium toolset " + sha256Hex(JSON.stringify([request.projectId, request.environment, identity])).slice(0, 32);
}

function skillDirectories(rows: Skill[]): InstalledTools["skills"] {
  const localFirst = (scope: string) => Number(scope.endsWith("-project"));
  return [...rows].sort((a, b) => localFirst(b.scope) - localFirst(a.scope)).flatMap(({ name, filePath, pluginId }) => {
    const path = posix.isAbsolute(filePath) ? posix : win32;
    return path.isAbsolute(filePath) ? [{ name, plugin: pluginId, path: path.dirname(filePath) }] : [];
  });
}

async function environment(deps: ToolsetLaunchDeps, copy: ToolsetCopy, found: ToolsetCopy | undefined, branch: Branch, signal: AbortSignal) {
  const known = copy.environmentId ? await deps.get(copy.environmentId, signal) : found && await deps.find(copy, signal);
  if (known) return known;
  // Не повторяем создание, пока BB ещё может закончить первый вызов.
  if (found && copy.environmentId) throw Error("toolset_workspace_unavailable");
  if (found && deps.now() - found.touched < GRACE_MS) throw Error(CREATION_PENDING);
  signal.throwIfAborted();
  deps.save(copy);
  return deps.create(copy.name, copy.projectId, copy.hostId, branch, signal);
}

async function ready(deps: ToolsetLaunchDeps, initial: ToolsetEnvironment, signal: AbortSignal): Promise<string> {
  let value: ToolsetEnvironment | undefined = initial;
  while (value?.status === "creating" || value?.status === "provisioning") {
    await pause(150, undefined, { signal });
    value = await deps.get(initial.id, signal);
  }
  if (value?.status !== "ready" || !value.path) throw Error("toolset_workspace_unavailable");
  return value.path;
}

function reason(cause: unknown): string {
  const codes = ["toolset_workspace_unavailable", "toolset_claude_unavailable", "toolset_tracked_settings", "toolset_path_conflict", "toolset_settings_invalid", "toolset_not_ignored"];
  return cause instanceof Error ? codes.find(code => cause.message.includes(code)) ?? "toolset_preparation_failed" : "toolset_preparation_failed";
}

/** Одна копия на намерение пуска. До треда только подготовка, после него запись остаётся до безопасной уборки. */
export function createRoleToolsetLaunch(deps: ToolsetLaunchDeps) {
  const preparing = new Map<string, "preparing" | "spawning">();
  const waiting = new Map<string, number>();
  /** Ещё есть смысл подождать: первый отказ этого намерения был недавно. */
  function early(name: string, limit: number): boolean {
    const since = waiting.get(name) ?? deps.now();
    waiting.set(name, since);
    return deps.now() - since < limit;
  }

  async function prepare(request: SpawnRequest, signal: AbortSignal,
    keep?: (release: () => void, spawning: () => void) => void, caller?: AbortSignal, intentId?: string) {
    const env = request.environment;
    if (request.providerId !== "claude-code" || env.type !== "host" || env.workspace.type !== "managed-worktree") return;
    const name = copyName(request, intentId);
    const held = preparing.get(name);
    if (held) return held === "spawning" ? "occupied" as const : "busy" as const;
    preparing.set(name, "preparing");
    const release = () => { preparing.delete(name); };
    let inCopy = false;
    const spawning = () => {
      preparing.set(name, "spawning");
      const copy = inCopy ? deps.load(name) : undefined;
      // Отметка переживает падение: без неё треда в копии быть не может.
      if (copy) deps.save({ ...copy, spawning: true });
    };
    let transferred = false;
    const handoff = () => {
      if (!keep) return;
      keep(release, spawning);
      transferred = true;
    };
    const attemptId = "attemptId" in request.metadata ? request.metadata.attemptId : undefined;
    try {
      const role = choice(deps, request);
      if (!role?.selected.strict) {
        const refused = await fallbackBlock(deps, name, caller);
        if (!refused) handoff();
        return refused;
      }
      signal.throwIfAborted();
      const prepared = await prepareCopy(deps, { name, projectId: request.projectId, hostId: env.hostId, touched: deps.now() },
        env.workspace.baseBranch, role, attemptId, signal);
      waiting.delete(name);
      inCopy = prepared !== "occupied";
      if (inCopy) handoff();
      return prepared;
    } catch (error) {
      const refused = await fallbackBlock(deps, name, caller);
      if (refused) return refused;
      // После перезапуска BB машина подключается не сразу: прежний путь упрётся в ту же машину.
      if (error instanceof Error && error.message === CREATION_PENDING) return "busy" as const;
      if (error instanceof Error && /host is not connected/iu.test(error.message) && early(name, GRACE_MS)) return "busy" as const;
      // Срок общий на проход очереди, а копия большого репозитория создаётся дольше: повтор продолжит с ней же.
      if (signal.aborted && !caller?.aborted && early(name, LATE_MS)) return "busy" as const;
      waiting.delete(name);
      const code = signal.aborted ? "toolset_budget_exhausted" : reason(error);
      try {
        if (attemptId) deps.observe(attemptId, { state: "full", missing: [], reason: code });
        else if ("stopAtOnce" in request) deps.observeMain?.(code);
      } catch { /* Пуск остаётся доступен. */ }
      handoff();
    } finally { if (!transferred) release(); }
  }

  let cursor: string | undefined;
  async function sweep(signal: AbortSignal) {
    const end = deps.now() + CLEANUP_PASS_MS;
    const copies = deps.list().sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
    const last = cursor;
    const at = last === undefined ? 0 : copies.findIndex(copy => copy.name > last);
    const order = at > 0 ? [...copies.slice(at), ...copies.slice(0, at)] : copies;
    for (const { name } of order) {
      if (signal.aborted || deps.now() >= end) return;
      cursor = name;
      if (preparing.has(name)) continue;
      preparing.set(name, "preparing");
      try {
        const copy = deps.load(name);
        if (!copy || deps.now() - copy.touched < GRACE_MS) continue;
        await sweepCopy(deps, copy, AbortSignal.any([signal, AbortSignal.timeout(CLEANUP_COPY_MS)]));
      } catch { /* Копия остаётся для следующей сверки. */ }
      finally { preparing.delete(name); }
    }
  }

  return { prepare, sweep };
}

/** Проверка перед старым путём имеет свой срок, даже если время подготовки закончилось. */
async function fallbackBlock(deps: ToolsetLaunchDeps, name: string, caller?: AbortSignal) {
  try {
    const copy = deps.load(name);
    if (!copy?.spawning) return;
    const timeout = AbortSignal.timeout(1500);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    const id = copy.environmentId ?? (await deps.find(copy, signal))?.id;
    if (id && await deps.occupied(id, signal, true)) return "occupied" as const;
  } catch { return "busy" as const; }
}

async function prepareCopy(deps: ToolsetLaunchDeps, draft: ToolsetCopy, branch: Branch, role: Role, attemptId: string | undefined, signal: AbortSignal) {
  const previous = deps.load(draft.name);
  const copy = { ...previous, ...draft };
  const host = await environment(deps, copy, previous, branch, signal);
  if (await deps.occupied(host.id, signal, previous ? true : undefined)) return "occupied" as const;
  const found = { ...copy, environmentId: host.id };
  deps.save(found);
  const cwd = await ready(deps, host, signal);
  const baseHead = found.baseHead ?? await deps.head(copy.hostId, cwd, signal);
  if (!baseHead || !HEAD.test(baseHead)) throw Error("toolset_workspace_unavailable");
  deps.save({ ...found, baseHead });
  const skills = skillDirectories(await deps.skills(copy.projectId, host.id, signal));
  const result = await deps.prepare(copy.hostId, { cwd, skills, ...role, ...(found.applied ? { previous: found.applied } : {}) }, signal);
  signal.throwIfAborted();
  if (result.baseHead !== baseHead) throw Error("toolset_workspace_unavailable");
  if (result.applied) deps.save({ ...found, baseHead, applied: result.applied });
  if (attemptId) deps.observe(attemptId, { state: "selected", missing: result.missing });
  return { type: "reuse" as const, environmentId: host.id };
}

async function sweepCopy(deps: ToolsetLaunchDeps, copy: ToolsetCopy, signal: AbortSignal): Promise<void> {
  const found = copy.environmentId ? await deps.get(copy.environmentId, signal) : await deps.find(copy, signal);
  if (!found || found.status === "destroyed") { deps.forget(copy.name); return; }
  if (found.status === "error" && !found.path && !copy.baseHead) {
    if (await deps.occupied(found.id, signal)) return;
    signal.throwIfAborted();
    await deps.remove(found.id);
    deps.forget(copy.name);
    return;
  }
  if (found.status !== "ready" || !found.path || await deps.occupied(found.id, signal)) return;
  const same = { ...copy, environmentId: found.id };
  if (!await deps.clean(same, found.id, found.path, signal, found.baseBranch ?? undefined)) return;
  if (!await deps.clean(same, found.id, found.path, signal, found.baseBranch ?? undefined)) return;
  if (await deps.occupied(found.id, signal)) return;
  if (deps.load(copy.name)?.touched !== copy.touched) return;
  signal.throwIfAborted();
  await deps.remove(found.id);
  deps.forget(copy.name);
}
