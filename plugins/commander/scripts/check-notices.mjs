// Every crate linked into a release helper must be a row (`| name | version |`) of that helper's table in the repository's
// THIRD_PARTY_NOTICES.md (the archive helper and the SMB helper each have their own). The list is cargo's normal dependency
// tree for aarch64-apple-darwin; a row that is not in Cargo.lock is an error too. Without cargo the lockfile alone is checked
// for stale rows.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const notices = readFileSync(join(root, "..", "..", "THIRD_PARTY_NOTICES.md"), "utf8");
const HELPERS = [
  { heading: "Commander archive helper (Rust crates)", dir: "helper", own: "commander-archive-helper" },
  { heading: "Commander SMB helper (Rust crates)", dir: "smb-helper", own: "commander-smb-helper" },
];
const problems = [];
let total = 0;
let warnedNoCargo = false;
for (const { heading, dir, own } of HELPERS) {
  const section = notices.split(`## ${heading}`)[1]?.split(/\n## /)[0];
  if (section === undefined) {
    problems.push(`THIRD_PARTY_NOTICES.md has no '${heading}' section`);
    continue;
  }
  const rows = new Set([...section.matchAll(/^\| ([A-Za-z0-9_-]+) \| ([0-9][^ |]*) \|/gm)].map((m) => `${m[1]} ${m[2]}`));
  total += rows.size;
  const lock = readFileSync(join(root, dir, "Cargo.lock"), "utf8");
  const locked = new Set([...lock.matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
  for (const row of rows) if (!locked.has(row)) problems.push(`${dir}: notices row not in Cargo.lock: ${row}`);
  let tree = null;
  try {
    tree = execFileSync("cargo", ["tree", "--locked", "-e", "normal", "--target", "aarch64-apple-darwin", "--prefix", "none", "--manifest-path", join(root, dir, "Cargo.toml")], { encoding: "utf8" });
  } catch {
    if (!warnedNoCargo) console.warn("warning: cargo is not available; only stale rows were checked");
    warnedNoCargo = true;
  }
  if (tree !== null) {
    for (const line of tree.split("\n")) {
      const m = /^([A-Za-z0-9_-]+) v([0-9][^ ]*)/.exec(line);
      if (!m || m[1] === own) continue;
      if (!rows.has(`${m[1]} ${m[2]}`)) problems.push(`${dir}: crate missing from notices: ${m[1]} ${m[2]}`);
    }
  }
}
const sdkHeading = "Commander Extension SDK (TypeScript)";
const sdkSection = notices.split(`## ${sdkHeading}\n`)[1]?.split(/\n## /)[0];
const require = createRequire(import.meta.url);
const zodLicense = readFileSync(join(dirname(require.resolve("zod/package.json")), "LICENSE"), "utf8").trim();
if (!sdkSection?.includes(zodLicense)) problems.push(`${sdkHeading}: missing complete Zod license`);

if (problems.length > 0) {
  for (const p of problems) console.error("error:", p);
  process.exit(1);
}
console.log(`notices ok (${total} crates, Commander SDK Zod license)`);
