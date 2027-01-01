import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { programHash, type HostProgram } from "./host-program.ts";

const assets = (() => {
  const dir = dirname(fileURLToPath(import.meta.url));
  return join(basename(dir) === "dist" ? dirname(dir) : join(dir, "../../.."), "assets");
})();
const sources = new Map<string, Promise<HostProgram>>();

export function readHostProgram(filename: string): Promise<HostProgram> {
  const cached = sources.get(filename);
  if (cached) return cached;
  const source = readFile(join(assets, filename), "utf8").then(text => ({ text, sha256: programHash(text) }))
    .catch(error => { sources.delete(filename); throw error; });
  sources.set(filename, source);
  return source;
}
