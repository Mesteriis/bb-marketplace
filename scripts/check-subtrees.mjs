#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const revision = /^[a-f0-9]{40}$/;
const repository = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/;
const isPluginId = value => typeof value === "string" && /^[a-z0-9][a-z0-9-]*$/.test(value);
// Packages with only build, documentation or test changes keep the author's name.
const originalNames = new Map([
  ["agent-instructions", "Agent instructions"],
  ["open-in-window", "Open in Window"],
  ["scott-secrets", "Secrets"],
  ["source-control", "Source Control"],
]);

export function validateSubtrees(root) {
  const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
  const registry = read("subtrees.json");
  const catalog = read("marketplace.json");
  const problems = [];
  const seen = new Set();
  const remotes = new Set();
  for (const p of registry.plugins) {
    if (seen.has(p.id)) problems.push(`duplicate subtree: ${p.id}`);
    seen.add(p.id);
    const validPrefix = isPluginId(p.id) && p.prefix === `plugins/${p.id}`;
    if (!validPrefix) problems.push(`invalid prefix: ${p.id}`);
    const entry = catalog.plugins.find((item) => item.source?.git?.subdir === p.prefix);
    const standalone = p.maintenance === "standalone";
    const aggregate = p.maintenance === "aggregate";
    const originalName = originalNames.get(p.id);
    if (originalName) {
      if (!standalone) problems.push(`expected standalone package: ${p.id}`);
      if (entry && entry.displayName !== originalName) problems.push(`invalid upstream display name: ${p.id}`);
    } else if (entry && !/^Makosh \S/.test(entry.displayName)) {
      problems.push(`missing Makosh display name: ${p.id}`);
    }
    if (!standalone && !aggregate && p.maintenance !== "fork") problems.push(`invalid maintenance mode: ${p.id}`);
    if (aggregate) {
      if ("fork" in p || "remote" in p || "branch" in p) problems.push(`aggregate has a maintained remote: ${p.id}`);
    } else {
      const repo = originalName
        ? entry?.id === p.id && `bb-plugin-${p.id}`
        : isPluginId(entry?.id) && `makosh-${entry.id.replace(/^makosh-/, "")}`;
      if (!repo || p.fork !== `https://github.com/avm-bb/${repo}.git`) problems.push(`invalid maintained fork: ${p.id}`);
      if (p.branch !== (standalone ? "main" : `marketplace/${p.id}`)) problems.push(`invalid maintained branch: ${p.id}`);
    }
    if (!repository.test(p.upstream)) problems.push(`invalid upstream: ${p.id}`);
    const validDirectory = standalone
      ? typeof p.upstreamSubdir === "string" && p.upstreamSubdir.split("/").every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))
      : p.upstreamSubdir === ".";
    if (!validDirectory) problems.push(`invalid upstream directory: ${p.id}`);
    if (!revision.test(p.upstreamRevision)) problems.push(`invalid upstream revision: ${p.id}`);
    if (!revision.test(p.commit)) problems.push(`invalid commit: ${p.id}`);
    for (const role of aggregate ? ["upstream"] : ["plugin", "upstream"]) {
      const remote = role === "plugin" ? p.remote : p.upstreamRemote;
      if (remote !== `${role}-${p.id}` || remotes.has(remote)) problems.push(`invalid or duplicate remote: ${remote}`);
      remotes.add(remote);
    }
    if (!validPrefix || !existsSync(join(root, p.prefix, "package.json"))) problems.push(`missing package: ${p.id}`);
    if (!entry || entry.source.git.ref !== "main" || entry.source.git.url !== "https://github.com/avm-bb/bb-marketplace.git") problems.push(`missing maintained catalog source: ${p.id}`);
  }
  return problems;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)));
  const problems = validateSubtrees(root);
  if (problems.length) { console.error(problems.join("\n")); process.exitCode = 1; }
  else console.log("Subtree provenance and catalog sources agree");
}
