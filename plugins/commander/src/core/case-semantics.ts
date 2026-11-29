import { CommanderError } from "./errors.ts";
import type { EndpointId, PlanItem } from "./model.ts";
import { parent, type NameSegment, type ResourcePath } from "./path.ts";
import type { FileProvider } from "./provider.ts";

/**
 * Case semantics belong to the volume of a directory, not to the host (S26): the volume of HOME says nothing about
 * /mnt/usb, a nested mount point, or an ext4 directory with casefold. A provider that can tell (`caseSensitiveAt`) is
 * asked LAZILY: only for a directory where two targets differ in case alone (Makefile and makefile), which must be
 * proven case-sensitive. Ordinary trees are never probed and nothing is limited by a count. A directory that cannot be
 * proven counts as possibly case-insensitive: the pair is a collision (invalid_path), never silence. A provider without
 * the probe keeps its endpoint flag. Names that really coexist in a source listing prove that directory themselves.
 */
export interface DirRef { endpoint: EndpointId; path: ResourcePath }

/** The effective case-sensitivity for one directory: the endpoint flag, narrowed by the probe of this directory. */
export async function directoryCase(provider: FileProvider, dir: ResourcePath, signal: AbortSignal): Promise<boolean> {
  if (!provider.endpoint.caseSensitive || typeof provider.caseSensitiveAt !== "function") return provider.endpoint.caseSensitive;
  try {
    return (await provider.caseSensitiveAt(dir, signal)) === true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

const fold = (name: NameSegment) => "b" in name ? "b:" + name.b : "t:" + name.t.normalize("NFC").toLowerCase();
const exact = (name: NameSegment) => "b" in name ? "b:" + name.b : "t:" + name.t;

/** The nearest directory at or above `dir` that exists (the plan may be about to create `dir`). */
async function existingAncestor(provider: FileProvider, dir: ResourcePath, signal: AbortSignal): Promise<ResourcePath> {
  let current: ResourcePath | null = dir;
  while (current) {
    signal.throwIfAborted();
    try {
      const entry = await provider.stat(current, signal);
      if (entry?.kind === "dir") return current;
    } catch {
      signal.throwIfAborted();
    }
    current = parent(current);
  }
  return { segments: [] };
}

/**
 * Two targets on one endpoint whose paths fold to one but are not the same spelling can only both exist on a
 * case-sensitive directory. For each such group the directory where the spellings first diverge (its existing ancestor)
 * is asked; anything but a proven "case-sensitive" refuses the plan as a colliding target.
 */
export async function assertCaseCollisionsProven(
  items: readonly PlanItem[], provider: (endpoint: EndpointId) => FileProvider, signal: AbortSignal,
): Promise<void> {
  const groups = new Map<string, { endpoint: EndpointId; paths: ResourcePath[] }>();
  for (const item of items) {
    if (item.target === null) continue;
    const key = item.target.endpoint + "\u0001" + item.target.path.segments.map(fold).join("\u0000");
    const group = groups.get(key) ?? { endpoint: item.target.endpoint, paths: [] };
    group.paths.push(item.target.path);
    groups.set(key, group);
  }
  const asked = new Map<string, boolean>();
  for (const { endpoint, paths } of groups.values()) {
    if (paths.length < 2) continue;
    const first = paths[0].segments.map(exact);
    if (paths.every((path) => path.segments.map(exact).join("\u0000") === first.join("\u0000"))) continue;
    const target = provider(endpoint);
    if (!target.endpoint.caseSensitive || typeof target.caseSensitiveAt !== "function") continue; // the flag decides
    let common = 0;
    while (paths.every((path) => path.segments[common] !== undefined && exact(path.segments[common]) === first[common])) common++;
    const dir = await existingAncestor(target, { segments: paths[0].segments.slice(0, common) }, signal);
    const key = endpoint + "\u0001" + JSON.stringify(dir.segments);
    let proven = asked.get(key);
    if (proven === undefined) {
      proven = await directoryCase(target, dir, signal);
      asked.set(key, proven);
    }
    if (!proven) throw new CommanderError("invalid_path", "Two items would write to the same target");
  }
}

/** For one directory pair (synchronization): the two directories themselves are asked, not their hosts. */
export async function withDirectoryCase<D extends { provider(endpoint: EndpointId): FileProvider }>(
  deps: D, dirs: readonly DirRef[], signal: AbortSignal,
): Promise<D> {
  const effective = new Map<EndpointId, FileProvider>();
  for (const { endpoint, path } of dirs) {
    let provider: FileProvider;
    try {
      provider = deps.provider(endpoint);
    } catch {
      continue;
    }
    if (effective.has(endpoint) || await directoryCase(provider, path, signal)) continue;
    const view = { ...provider.endpoint, caseSensitive: false };
    effective.set(endpoint, new Proxy(provider, {
      get(target, key) {
        if (key === "endpoint") return view;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }));
  }
  if (effective.size === 0) return deps;
  return { ...deps, provider: (endpoint: EndpointId) => effective.get(endpoint) ?? deps.provider(endpoint) };
}
