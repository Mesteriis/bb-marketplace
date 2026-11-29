import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import type { ExtensionManifest } from "../../../src/core/extension/manifest.ts";

const fixture = fileURLToPath(new URL("./fixture.ts", import.meta.url));

export const manifest = {
  id: "test.sdk", name: "SDK fixture", version: "1.0.0", api: "1", author: "Tests",
  description: "SDK tests", permissions: ["read"], entry: { kind: "node", main: "fixture.mjs" },
  contributes: {
    providers: [{ kind: "demo", title: "Demo", profileSchema: {}, capabilities: {} }],
  },
} satisfies ExtensionManifest;

export async function bundleModule(input: string, file: string) {
  const bundle = await rolldown({ input, platform: "node" });
  try {
    await bundle.write({ file, format: "esm" });
  } finally {
    await bundle.close();
  }
}

export async function bundleFixture() {
  const dir = await mkdtemp(join(tmpdir(), "commander-s39-"));
  try {
    await bundleModule(fixture, join(dir, "fixture.mjs"));
    await writeFile(join(dir, "commander-extension.json"), JSON.stringify(manifest));
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
