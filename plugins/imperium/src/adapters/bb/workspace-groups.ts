import { z } from "zod";
import { IDEAS_BINDING } from "../../core/application/projects/ideas.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";

const Stamp = z.union([
  z.number().int(),
  z.iso.datetime({ offset: true }).transform((text) => Date.parse(text)).pipe(z.number().int()),
]).nullable();

// SDK и адаптер отбрасывают поля, которые окну Империума не нужны.
const Dashboard = z.object({
  workspaces: z.array(z.object({
    id: z.string().min(1), name: z.string().min(1), archivedAt: Stamp,
    repositories: z.array(z.object({ projectId: z.string().min(1) })),
  })),
}).refine(({ workspaces }) => new Set(workspaces.map(({ id }) => id)).size === workspaces.length);

const InstalledPlugins = z.object({ plugins: z.array(z.object({ id: z.string() })) });
const readPlugin = createHostReader({ defaultTimeoutMs: 10_000 });

export function activeWorkspaceProjects(reader: SqlReader, nodeId: string) {
  return reader.all<{ projectId: string; bbProjectId: string }>(
    `SELECT p.id AS projectId, current.bb_project_id AS bbProjectId
     FROM project_binding current JOIN project p ON p.id = current.project_id
     WHERE current.node_id = ? AND current.state = 'active' AND current.ref_state = 'ok'
       AND p.id NOT IN (SELECT b.project_id FROM project_binding b WHERE ${IDEAS_BINDING})`, [nodeId],
  );
}

async function dashboardOf(context: TransportsContext, signal: AbortSignal | undefined) {
  const result = await readPlugin({ signal }, (callSignal) => context.bb.sdk.plugins.callRpc({
    pluginId: "workspaces", method: "dashboard", input: null, outputSchema: Dashboard, signal: callSignal,
  }));
  if (!result.ok || signal?.aborted) return undefined;
  const answer = Dashboard.safeParse(result.value);
  return answer.success ? answer.data : undefined;
}

async function installedOnServer(context: TransportsContext, signal: AbortSignal | undefined): Promise<boolean> {
  const result = await readPlugin({ signal }, (callSignal) => context.bb.sdk.plugins.list({ signal: callSignal }));
  if (!result.ok) return true;
  const parsed = InstalledPlugins.safeParse(result.value);
  return !parsed.success || parsed.data.plugins.some(({ id }) => id === "workspaces");
}

export async function readWorkspaceGroups(
  context: TransportsContext, allowed: (reader: SqlReader, id: string) => boolean, signal?: AbortSignal,
) {
  const dashboard = await dashboardOf(context, signal);
  if (dashboard === undefined) return { available: false, installed: await installedOnServer(context, signal), groups: [] };
  const wanted = new Set(dashboard.workspaces.flatMap(({ repositories }) => repositories.map(({ projectId }) => projectId)));
  const mapped = wanted.size === 0 ? new Map<string, string>() : context.storage.uow.read((reader) => {
    const checked = new Map<string, boolean>();
    return new Map(activeWorkspaceProjects(reader, context.nodeId)
      .filter(({ bbProjectId, projectId }) => {
        if (!wanted.has(bbProjectId)) return false;
        if (!checked.has(projectId)) checked.set(projectId, allowed(reader, projectId));
        return checked.get(projectId);
      }).map(({ projectId, bbProjectId }) => [bbProjectId, projectId]));
  });
  return { available: true, installed: true, groups: dashboard.workspaces.map(({ id, name, archivedAt, repositories }) => ({
    id, name, archivedAt, projectIds: Array.from(new Set(repositories.flatMap(({ projectId }) => mapped.get(projectId) ?? []))).sort(),
  })) };
}
