import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { rolldown } from "rolldown";
import type { ExtensionManifest } from "../../../src/core/extension/manifest.ts";


export const manifest = {
  id: "test.sdk", name: "SDK fixture", version: "1.0.0", api: "1", author: "Tests",
  description: "SDK tests", permissions: ["read"], entry: { kind: "node", main: "fixture.mjs" },
  contributes: {
    providers: [{ kind: "demo", title: "Demo", address: "network", profileSchema: {}, capabilities: {} }],
  },
} satisfies ExtensionManifest;

export async function bundleModule(input: string, file: string) {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL("../scripts/bundle-extension.mjs", import.meta.url)),
    input, file,
  ]);
}

export async function bundleFixture(entry = "fixture", api?: number) {
  const dir = await mkdtemp(join(tmpdir(), "commander-s39-"));
  try {
    const input = fileURLToPath(new URL(`./${entry}.ts`, import.meta.url));
    const file = join(dir, "fixture.mjs");
    if (api === undefined) {
      await bundleModule(input, file);
    } else {
      const versionModule = fileURLToPath(new URL("../../../src/core/extension/api-version.ts", import.meta.url));
      const bundle = await rolldown({
        input, platform: "node",
        plugins: [{
          name: "test-sdk-api",
          transform(source, id) {
            if (id !== versionModule) return;
            const version = "export const COMMANDER_EXTENSION_API = 1;";
            if (!source.includes(version)) throw new Error("Missing fixture API version");
            return source.replace(version, `export const COMMANDER_EXTENSION_API = ${api};`);
          },
        }],
      });
      try {
        await bundle.write({ file, format: "esm" });
      } finally {
        await bundle.close();
      }
    }
    await writeFile(join(dir, "commander-extension.json"), JSON.stringify(manifest));
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
