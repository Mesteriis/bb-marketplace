import type { EndpointId } from "./model.ts";
import { parent, type ResourcePath } from "./path.ts";
import type { FileProvider } from "./provider.ts";

/**
 * Case semantics belong to the volume of the directory an operation works in, not to the host (S26): the volume of
 * HOME says nothing about /mnt/usb. A provider that can tell (`caseSensitiveAt`) is asked about the directories of the
 * operation; the endpoint is treated as case-sensitive for the operation only if the endpoint flag says so AND every
 * asked directory is proven case-sensitive. "Could not tell" counts as possibly case-insensitive, so a/A is reported
 * as a collision (a conflict) and never passes silently. A provider without the probe keeps its endpoint flag.
 */
export interface DirRef { endpoint: EndpointId; path: ResourcePath }

const MAX_PROBED_DIRS = 16;

export function parentDirs(refs: readonly { endpoint: EndpointId; path: ResourcePath }[]): DirRef[] {
  const dirs: DirRef[] = [];
  for (const { endpoint, path } of refs) {
    try {
      const dir = parent(path);
      if (dir) dirs.push({ endpoint, path: dir });
    } catch {
      // A malformed path is refused by the planner's own validation.
    }
  }
  return dirs;
}

export async function withDirectoryCase<D extends { provider(endpoint: EndpointId): FileProvider }>(
  deps: D, dirs: readonly DirRef[], signal: AbortSignal,
): Promise<D> {
  const byEndpoint = new Map<EndpointId, Map<string, ResourcePath>>();
  for (const { endpoint, path } of dirs) {
    const seen = byEndpoint.get(endpoint) ?? new Map<string, ResourcePath>();
    seen.set(JSON.stringify(path.segments), path);
    byEndpoint.set(endpoint, seen);
  }
  const effective = new Map<EndpointId, FileProvider>();
  for (const [endpoint, paths] of byEndpoint) {
    let provider: FileProvider;
    try {
      provider = deps.provider(endpoint);
    } catch {
      continue;
    }
    if (!provider.endpoint.caseSensitive || typeof provider.caseSensitiveAt !== "function") continue;
    let sensitive = paths.size <= MAX_PROBED_DIRS;
    if (sensitive) {
      for (const path of paths.values()) {
        signal.throwIfAborted();
        let answer: boolean | null = null;
        try {
          answer = await provider.caseSensitiveAt(path, signal);
        } catch (error) {
          signal.throwIfAborted();
          void error;
        }
        if (answer !== true) {
          sensitive = false;
          break;
        }
      }
    }
    if (sensitive) continue;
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
