#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateSubtrees } from "./check-subtrees.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const problems = validateSubtrees(root);
if (problems.length) throw new Error(problems.join("\n"));
const registry = JSON.parse(readFileSync(new URL("../subtrees.json", import.meta.url), "utf8"));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const known = new Set(git("remote").split("\n"));
const missing = [];
for (const p of registry.plugins) {
  const remotes = [[p.upstreamRemote, p.upstream]];
  if (p.maintenance !== "aggregate") remotes.push([p.remote, p.fork]);
  for (const [name, url] of remotes) {
    if (!known.has(name)) missing.push([name, url]);
    else if (git("remote", "get-url", name) !== url) {
      throw new Error(`Remote ${name} already points elsewhere; inspect it before changing it`);
    }
  }
}
for (const [name, url] of missing) git("remote", "add", name, url);
console.log(`Added ${missing.length} remotes for ${registry.plugins.length} imported plugins`);
