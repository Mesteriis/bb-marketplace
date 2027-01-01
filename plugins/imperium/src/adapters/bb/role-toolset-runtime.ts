import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { sameServer } from "../../core/domain/role-resources.ts";
import { isRoleCodeGraph } from "../../core/domain/role-toolset.ts";
import { tidyProof, tidyTarget } from "../../core/orchestration/pipeline/tidy.ts";
import { pinnedToolset, saveAttemptToolsetObservation } from "../../core/storage/attempt-toolset.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { checkCommandsContract } from "./check-commands-host.ts";
import { listRoleServers } from "./role-catalog.ts";
import { archivedSeat } from "./threads.ts";
import { appliedToolsetFiles } from "./role-toolset-settings.ts";
import { roleToolsetContract } from "./role-toolset-contract.ts";
import { createRoleToolsetLaunch, type ToolsetCopy, type ToolsetLaunchDeps } from "./role-toolset-launch.ts";

const prefix = "toolset-copy:";
const Record = z.object({
  name: z.string(), projectId: z.string(), hostId: z.string(), touched: z.number(),
  environmentId: z.string().optional(), baseHead: z.string().optional(), spawning: z.literal(true).optional(), applied: appliedToolsetFiles.optional(),
});
function row(value?: string): ToolsetCopy | undefined {
  if (value === undefined) return;
  try { return Record.safeParse(JSON.parse(value)).data; }
  catch { return undefined; }
}

function copyStore(uow: UnitOfWork, now: () => number): Pick<ToolsetLaunchDeps, "load" | "save" | "list" | "forget"> {
  return {
    load: name => uow.read(reader => row(reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [prefix + name])?.value)),
    list: () => uow.read(reader => reader.all<{ value: string }>("SELECT value FROM meta WHERE key GLOB ?", [prefix + "*"])
      .flatMap(({ value }) => row(value) ?? [])),
    save(copy) {
      // Обязательство принадлежит копии и переживает удаление заявки до проверки несданной работы.
      const saved = uow.run(tx => tx.run(
        "INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline') ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        [prefix + copy.name, JSON.stringify(copy), now(), now()],
      ));
      if (!saved.ok) throw Error("toolset_workspace_unavailable");
    },
    forget: name => { uow.run(tx => tx.run("DELETE FROM meta WHERE key=?", [prefix + name])); },
  };
}

type Sdk = BbPluginApi["sdk"];
const missing = (error: unknown) => typeof error === "object" && error !== null
  && Reflect.get(error, "status") === 404 && Reflect.get(error, "code") !== "route_not_found";

async function find(sdk: Sdk, { hostId, projectId, name }: ToolsetCopy, signal: AbortSignal) {
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    signal.throwIfAborted();
    const chunk = await sdk.environments.list({ heldBy: "user", environmentProviderId: "git-worktree", hostId, projectId, limit, offset, signal });
    const exact = chunk.filter(env => env.name === name && env.workspaceProvisionType === "managed-worktree");
    if (exact.length > 1) throw Error("toolset_workspace_unavailable");
    if (exact[0] || chunk.length < limit) return exact[0];
  }
}

type HostCall = ReturnType<typeof hostClient>;
const hostClient = (bb: BbPluginApi) => bb.hosts.experimental_client({ contract: roleToolsetContract });
type PrepareInput = z.input<typeof roleToolsetContract.prepareRoleToolset.input>;

export function warmRoleToolset(bb: BbPluginApi): void {
  const stop = new AbortController();
  bb.onDispose(() => stop.abort());
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(35_000)]);
  void (async () => {
    const hosts = (await bb.sdk.hosts.list({ signal })).filter(host => host.status === "connected");
    if (signal.aborted || hosts.length === 0) return;
    const client = hostClient(bb);
    await Promise.allSettled(hosts.map(async ({ id }) => client.call("warmClaudeProbe", {}, { hostId: id, signal })));
  })().catch(() => undefined);
}

async function prepare(bb: BbPluginApi, host: HostCall, hostId: string, input: PrepareInput, signal: AbortSignal) {
  const requested = input.selected.servers.filter(server => !isRoleCodeGraph(server));
  const listed = requested.length ? await listRoleServers(bb.sdk, { signal }) : [];
  const absent = requested.filter(server => !listed?.some(item => item.selectable && sameServer(item, server)));
  const selected = { ...input.selected, servers: input.selected.servers.filter(server => !absent.some(item => sameServer(item, server))) };
  signal.throwIfAborted();
  const result = await host.call("prepareRoleToolset", { ...input, selected }, { hostId, signal });
  return { ...result, missing: [...new Set([...result.missing, ...absent.map(({ serverId }) => serverId)])] };
}

async function clean(bb: BbPluginApi, uow: UnitOfWork, nodeId: string, copy: ToolsetCopy, environmentId: string, cwd: string, signal: AbortSignal, diagnose: (message: string) => void, baseBranch?: string) {
  const archived = await bb.sdk.threads.list({ environmentId, archived: true, includeHidden: true, limit: 2, signal });
  if (archived.length > 1) return false;
  const [thread] = archived;
  if (thread && (thread.originPluginId !== bb.pluginId || await archivedSeat(bb.sdk, thread.id, signal) !== "idle")) return false;
  const submitted = thread && uow.read(reader => {
    const row = reader.get<{ campaign: string }>(
      "SELECT t.campaign_id AS campaign FROM execution_attempt a JOIN task t ON t.id=a.task_id WHERE a.thread_id=? AND a.thread_node_id=?",
      [thread.id, nodeId],
    );
    const target = row && tidyTarget(reader, nodeId, row.campaign, thread.id);
    const submission = target && tidyProof(reader, target).submission;
    return submission?.accepted === 1 ? submission.head : undefined;
  });
  const heads = [copy.baseHead, submitted].flatMap(head => head ?? []);
  if (!heads.length && thread) return false;
  const result = await hostClient(bb).call("roleToolsetCopyClean", { cwd, heads, accepted: submitted !== undefined, baseBranch, applied: copy.applied },
    { hostId: copy.hostId, signal });
  if (result.reason) diagnose(`Копия ${environmentId} оставлена: не удалось сверить базовую ветку.`);
  return result.clean;
}

export function roleToolsetRuntime(bb: BbPluginApi, uow: UnitOfWork, nodeId: string, now: () => number, diagnose: (message: string) => void = () => {},
  observeMain?: (reason: string) => void) {
  const { sdk } = bb;
  const commands = () => bb.hosts.experimental_client({ contract: checkCommandsContract });
  return createRoleToolsetLaunch({
    ...copyStore(uow, now), now,
    create: (name, projectId, hostId, branch, signal) => sdk.environments.experimental_create({
      name, projectId, hostId, hold: "user", wait: false, signal, provider: { id: "git-worktree", inputs: { branch, folders: [] } },
    }),
    get: (environmentId, signal) => sdk.environments.get({ environmentId, signal }).catch(error => {
      if (!missing(error)) throw error;
      return undefined;
    }),
    find: (copy, signal) => find(sdk, copy, signal),
    occupied: async (environmentId, signal, includeArchived) => {
      const args = { environmentId, includeHidden: true, limit: 1, signal };
      if ((await sdk.threads.list({ ...args, archived: false })).length) return true;
      return includeArchived === true && (await sdk.threads.list({ ...args, archived: true })).length > 0;
    },
    head: async (hostId, cwd, signal) => (await commands().call("workspaceHead", { cwd }, { hostId, signal })).head,
    skills: async (projectId, environmentId, signal) => (await sdk.skills.list({ projectId, environmentId, signal })).skills,
    prepare: (hostId, input, signal) => prepare(bb, hostClient(bb), hostId, input, signal),
    clean: (copy, id, cwd, signal, baseBranch) => clean(bb, uow, nodeId, copy, id, cwd, signal, diagnose, baseBranch),
    remove: async environmentId => {
      const result = await sdk.environments.delete({ environmentId });
      if (!result.ok) throw Error("toolset_workspace_unavailable");
    },
    role: id => uow.read(reader => pinnedToolset(reader, id)),
    observe: (id, value) => saveAttemptToolsetObservation(uow, id, value, now()),
    observeMain,
  });
}

export function watchToolsetCopies(bb: BbPluginApi, writable: () => boolean, sweep: (signal: AbortSignal) => Promise<void>): void {
  const stop = new AbortController();
  let active = false;
  const timer = setInterval(() => {
    if (active || !writable()) return;
    active = true;
    void sweep(stop.signal).catch(() => undefined).finally(() => { active = false; });
  }, 30_000);
  timer.unref();
  bb.onDispose(() => { clearInterval(timer); stop.abort(); });
}
