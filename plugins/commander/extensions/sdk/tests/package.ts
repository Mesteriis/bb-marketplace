import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ExtensionManifest } from "../../../src/core/extension/manifest.ts";


export const manifest = {
  id: "test.sdk", name: "SDK fixture", version: "1.0.0", api: "1", author: "Tests",
  description: "SDK tests", permissions: ["read"], entry: { kind: "node", main: "fixture.mjs" },
  contributes: {
    providers: [{ kind: "demo", title: "Demo", profileSchema: {}, capabilities: {} }],
  },
} satisfies ExtensionManifest;

export async function bundleModule(input: string, file: string) {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL("../scripts/bundle-extension.mjs", import.meta.url)),
    input, file,
  ]);
}

export async function bundleFixture(entry = "fixture") {
  const dir = await mkdtemp(join(tmpdir(), "commander-s39-"));
  try {
    await bundleModule(fileURLToPath(new URL(`./${entry}.ts`, import.meta.url)), join(dir, "fixture.mjs"));
    await writeFile(join(dir, "commander-extension.json"), JSON.stringify(manifest));
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
