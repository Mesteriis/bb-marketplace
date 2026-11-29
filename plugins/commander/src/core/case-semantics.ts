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

/**
 * The nearest directory at or above `dir` that exists (the plan may be about to create `dir`), or null when that cannot be
 * told: we climb only on a confirmed absence (nothing there, or not_found). Any other error, or something that is not a
 * directory, is "unknown" and counts as possibly case-insensitive.
 */
async function existingAncestor(provider: FileProvider, dir: ResourcePath, signal: AbortSignal): Promise<ResourcePath | null> {
  let current: ResourcePath | null = dir;
  while (current) {
    signal.throwIfAborted();
    const here: ResourcePath = current;
    try {
      const entry = await provider.stat(here, signal);
      if (entry === null) {
        current = parent(here);
        continue;
      }
      return entry.kind === "dir" ? here : null;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CommanderError && error.code === "not_found") {
        current = parent(here);
        continue;
      }
      return null;
    }
  }
  return { segments: [] };
}

/**
 * Two targets on one endpoint whose paths fold to one but are not the same spelling can only both exist on a
 * case-sensitive directory. In each such group EVERY directory where the spellings first diverge is asked (D/Makefile,
 * D/makefile and d/Makefile need the root and D): the existing ancestor of it must be proven case-sensitive; anything else
 * (not proven, not asked, unreadable) refuses the plan as a colliding target.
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
  const collision = () => new CommanderError("invalid_path", "Two items would write to the same target");
  for (const { endpoint, paths } of groups.values()) {
    if (paths.length < 2) continue;
    const exacts = paths.map((path) => path.segments.map(exact));
    if (exacts.every((names) => names.join("\u0000") === exacts[0].join("\u0000"))) continue;
    const target = provider(endpoint);
    if (!target.endpoint.caseSensitive || typeof target.caseSensitiveAt !== "function") continue; // the flag decides
    // Level by level: where the members that share an exact prefix differ in spelling, that prefix directory is asked.
    const divergent = new Map<string, ResourcePath>();
    for (let level = 0; level < exacts[0].length; level++) {
      const byPrefix = new Map<string, Set<string>>();
      exacts.forEach((names, index) => {
        const prefix = names.slice(0, level).join("\u0000");
        const spellings = byPrefix.get(prefix) ?? new Set<string>();
        spellings.add(names[level]);
        byPrefix.set(prefix, spellings);
        if (spellings.size > 1) divergent.set(prefix, { segments: paths[index].segments.slice(0, level) });
      });
    }
    for (const dir of divergent.values()) {
      const existing = await existingAncestor(target, dir, signal);
      if (existing === null) throw collision();
      const key = endpoint + "\u0001" + JSON.stringify(existing.segments);
      let proven = asked.get(key);
      if (proven === undefined) {
        proven = await directoryCase(target, existing, signal);
        asked.set(key, proven);
      }
      if (!proven) throw collision();
    }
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
