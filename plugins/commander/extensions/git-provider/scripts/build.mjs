import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fromScript = (path) => fileURLToPath(new URL(path, import.meta.url));
const output = resolve(process.argv[2] ?? fromScript("../dist/package"));
await mkdir(join(output, "dist"), { recursive: true });
execFileSync(process.execPath, [
  fromScript("../../sdk/scripts/bundle-extension.mjs"),
  fromScript("../src/index.ts"),
  join(output, "dist/index.mjs"),
], { stdio: "inherit" });
await copyFile(fromScript("../commander-extension.json"), join(output, "commander-extension.json"));
