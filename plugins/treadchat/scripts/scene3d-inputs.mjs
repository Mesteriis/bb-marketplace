// What the separately served 3D module is built from, and the hash of it. The
// build script (vendor-scene3d.mjs) writes the hash into generated/scene3d.ts;
// a test compares it with the sources as they are now, so a change to any of
// them without a rebuild fails.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The plugin's own files the module bundles (the build fails if it bundles another). */
export const INPUTS = [
  "ui/components/scene3d.entry.ts",
  "ui/components/sceneWorld.ts",
  "ui/components/sceneAssets.ts",
  "ui/components/sceneMath.ts",
  "ui/components/colorTokens.ts",
  "ui/values.ts",
  "core/scene.ts",
  "core/validate.ts",
  "core/types.ts",
];

export function sourceHash() {
  const hash = createHash("sha256");
  for (const file of INPUTS) hash.update(`${file}\0`).update(readFileSync(root + file)).update("\0");
  const three = JSON.parse(readFileSync(`${root}node_modules/three/package.json`, "utf8"));
  hash.update(`three@${three.version}`);
  return hash.digest("hex");
}
