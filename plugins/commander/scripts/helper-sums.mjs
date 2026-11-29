// Writes bin/SHA256SUMS (shasum -a 256 format) for the helper binaries that are present in bin/: the archive helper and the SMB
// helper. Run after `npm run build:helper` or `npm run build:smb-helper`.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HELPERS = ["commander-archive-helper", "commander-smb-helper"];
const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin");
const lines = [];
for (const name of HELPERS) {
  if (!existsSync(join(bin, name))) continue;
  const sum = createHash("sha256").update(readFileSync(join(bin, name))).digest("hex");
  lines.push(`${sum}  ${name}`);
  console.log(`bin/SHA256SUMS: ${sum}  ${name}`);
}
writeFileSync(join(bin, "SHA256SUMS"), lines.join("\n") + "\n");
