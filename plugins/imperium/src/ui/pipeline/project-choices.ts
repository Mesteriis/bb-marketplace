import type { ProjectRow } from "../ports.ts";

const lastPart = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;

function counts(values: readonly string[]) {
  const found = new Map<string, number>();
  for (const value of values) found.set(value, (found.get(value) ?? 0) + 1);
  return found;
}

export function projectChoices(projects: readonly ProjectRow[]) {
  const names = counts(projects.map(({ name }) => name));
  const named = projects.map(({ projectId, name, bindings }) => {
    const path = bindings.find((one) => one.path && one.state === "active" && one.refState === "ok")?.path;
    const label = (names.get(name) ?? 0) > 1 ? `${name} — ${path ? lastPart(path) : projectId.slice(-8)}` : name;
    return { id: projectId, projectId, name, path, label };
  });
  const short = counts(named.map(({ label }) => label));
  const expanded = named.map((one) => ({
    ...one, label: (short.get(one.label) ?? 0) > 1 && one.path ? `${one.name} — ${one.path}` : one.label,
  }));
  const full = counts(expanded.map(({ label }) => label));
  return expanded.map(({ id, projectId, name, label }) => ({
    id, projectId, name,
    label: (full.get(label) ?? 0) > 1 ? `${label} · ${id}` : label,
  }));
}
