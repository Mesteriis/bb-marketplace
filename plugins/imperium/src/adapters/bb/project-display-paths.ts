import type { BbProject, ListedBinding, ListedProject } from "../../core/application/projects/project-read.ts";

const current = (binding: ListedBinding) => binding.state === "active" && binding.refState === "ok";
const localBinding = (binding: ListedBinding, nodeId: string) => binding.nodeId === nodeId && current(binding);

export async function localPathsForNames(
  projects: ListedProject[], nodeId: string, list: () => Promise<readonly BbProject[]>,
): Promise<ListedProject[]> {
  const names = new Map<string, number>();
  for (const { name, bindings } of projects) if (bindings.some(current)) names.set(name, (names.get(name) ?? 0) + 1);
  const repeated = (name: string) => (names.get(name) ?? 0) > 1;
  if (!projects.some((p) => repeated(p.name) && p.bindings.some((binding) => localBinding(binding, nodeId)))) return projects;

  const sources = await list().catch(() => []);
  const paths = new Map(sources.filter(({ paths }) => paths?.length === 1).map(({ id, paths }) => [id, paths![0]!.path]));
  return projects.map((project) => !repeated(project.name) ? project : {
    ...project,
    bindings: project.bindings.map((binding) => {
      const path = localBinding(binding, nodeId) ? paths.get(binding.bbProjectId) : undefined;
      return path === undefined ? binding : { ...binding, path };
    }),
  });
}

export async function hideOrphanProjects(
  projects: ListedProject[], nodeId: string, list: () => Promise<readonly BbProject[]>, hasHistory: (id: string) => boolean,
): Promise<ListedProject[]> {
  const localUnbound = ({ bindings }: ListedProject) =>
    bindings.length > 0 && bindings.every(binding => binding.nodeId === nodeId && binding.state === "unbound");
  const candidates = new Set(projects.filter(project => localUnbound(project) && !hasHistory(project.id)).map(project => project.id));
  if (candidates.size === 0) return projects;
  const sources = await list().catch(() => undefined);
  if (!sources) return projects;
  const known = new Set(sources.map(({ id }) => id));
  return projects.filter(project => !candidates.has(project.id)
    || project.bindings.some(binding => known.has(binding.bbProjectId)) || hasHistory(project.id));
}
