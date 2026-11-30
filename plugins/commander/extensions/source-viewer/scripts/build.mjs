import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const target = process.argv[2] ? resolve(process.argv[2]) : join(source, "dist");
const bundle = join(target, "dist");
await mkdir(bundle, { recursive: true });
execFileSync(process.execPath, [
  join(source, "../sdk/scripts/bundle-extension.mjs"),
  join(source, "src/index.ts"),
  join(bundle, "index.mjs"),
  join(source, "vendor/prismjs/LICENSE"),
], { stdio: "inherit" });
await copyFile(join(source, "commander-extension.json"), join(target, "commander-extension.json"));
