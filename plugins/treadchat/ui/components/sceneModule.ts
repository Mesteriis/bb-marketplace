// The 3D view's code (three.js and the scene renderer) is a separate server
// asset, /scene3d.js, because BB's app builder does not split imports: a thread
// that never shows a Scene never loads it. See scripts/vendor-scene3d.mjs.
import type * as SceneModuleExports from "./scene3d.entry";

export type SceneModule = typeof SceneModuleExports;

const loads = new Map<string, Promise<SceneModule | null>>();

/** The module, loaded once per plugin id; null when it cannot be loaded (a later call tries again). */
export function loadSceneModule(pluginId: string): Promise<SceneModule | null> {
  const url = `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/scene3d.js`;
  const cached = loads.get(url);
  if (cached) return cached;
  const pending = (import(/* @vite-ignore */ url) as Promise<SceneModule>).then(
    (module) => module,
    () => {
      loads.delete(url);
      return null;
    },
  );
  loads.set(url, pending);
  return pending;
}
