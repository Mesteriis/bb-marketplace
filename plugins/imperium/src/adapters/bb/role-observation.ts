import { z } from "zod";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { observedSkill, type RoleCatalogObservation } from "../../core/domain/role-observation.ts";
import { resourceName, sameServer, type RoleSelection } from "../../core/domain/role-resources.ts";
import { createRoleObserver } from "../../core/orchestration/dispatch/role-observation.ts";
import type { RoleObservationTarget } from "../../core/storage/role-observation.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { listRoleServers } from "./role-catalog.ts";
import { createSkillsAdapter, type SkillWorkspace } from "./skills.ts";
import { readSkillTreeHash } from "./skills-catalog.ts";
import { createThreadsAdapter } from "./threads.ts";
import { ACTIVITY_CHANNEL } from "./executor-attention.ts";

const read = createHostReader({ defaultTimeoutMs: 3_000 });
const registrations = z.object({ skills: z.array(z.unknown()) });
const skillRow = observedSkill.omit({ treeHash: true }).strip().extend({
  providers: observedSkill.shape.providers.default([]), registrySkillId: resourceName.nullable().default(null),
});

async function skillsAt(sdk: PluginBbSdk, workspace: SkillWorkspace, names: readonly string[], signal: AbortSignal): Promise<RoleCatalogObservation["skills"]> {
  if (names.length === 0) return [];
  if (workspace.environmentId === null) return null;
  const raw = await read({ signal }, (bounded) => sdk.skills.list({ ...workspace, signal: bounded }));
  const items = registrations.safeParse(raw.ok ? raw.value : undefined).data;
  if (!items) return null;
  const choices = items.skills.flatMap((row) => {
    const item = skillRow.safeParse(row).data;
    return item && names.includes(item.name) ? [item] : [];
  });
  if (choices.length > 64) return null;
  const projectFirst = (scope: string) => Number(scope.endsWith("-project"));
  choices.sort((a, b) => a.name.localeCompare(b.name) || projectFirst(b.scope) - projectFirst(a.scope) || a.id.localeCompare(b.id));
  const port = createSkillsAdapter({ skills: sdk.skills, workspace: () => workspace, defaultTimeoutMs: 3_000 });
  const seen: NonNullable<RoleCatalogObservation["skills"]> = [];
  for (const one of choices) seen.push({ ...one, treeHash: signal.aborted ? null : await readSkillTreeHash(port, one.id, { signal }) });
  return seen;
}

async function serversAt(sdk: PluginBbSdk, pairs: RoleSelection["servers"], signal: AbortSignal): Promise<RoleCatalogObservation["servers"]> {
  if (pairs.length === 0) return [];
  const listed = await listRoleServers(sdk, { signal });
  if (listed === null) return null;
  return pairs.map((pair) => ({ ...pair, state: listed.find((item) => sameServer(item, pair))?.state ?? "absent" }));
}

export async function readRoleObservationAt(sdk: PluginBbSdk, target: RoleObservationTarget, selection: RoleSelection, signal: AbortSignal): Promise<RoleCatalogObservation> {
  const [workspace, servers] = await Promise.all([
    threadWorkspace(sdk, target, selection.skills, signal),
    serversAt(sdk, selection.servers, signal).catch(() => null),
  ]);
  return { ...workspace, servers };
}

async function threadWorkspace(sdk: PluginBbSdk, target: RoleObservationTarget, names: readonly string[], signal: AbortSignal) {
  const thread = await createThreadsAdapter(sdk).getThread({ threadId: target.threadId }, { signal, timeoutMs: 3_000 });
  if (!thread.ok) return { observed: null, skills: names.length === 0 ? [] : null };
  const { projectId, environmentId, providerId, model } = thread.value;
  const skills = await skillsAt(sdk, { projectId, environmentId }, names, signal).catch(() => null);
  return { observed: { providerId, model }, skills };
}

export function startRoleObservation(context: TransportsContext): void {
  const tick = createRoleObserver({ uow: context.storage.uow, now: context.clock.now,
    ready: () => !context.stopping() && context.status().outcome === "ready",
    read: (target, selection) => readRoleObservationAt(context.bb.sdk, target, selection, AbortSignal.timeout(3_000)),
    changed: (taskId) => context.bb.realtime?.publish(ACTIVITY_CHANNEL, { taskId }),
  });
  const timer = setInterval(() => { void tick().catch(() => undefined); }, 500);
  timer.unref();
  context.bb.onDispose(() => clearInterval(timer));
}
