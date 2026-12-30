import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import type { FileEdge } from "../../../core/ports/code-graph.ts";
import { badOutput, BuilderError, type BuildStats } from "./ast-bro.ts";
import { graphPath } from "./snapshot.ts";

const MAX_GRAPH_BYTES = 192 * 1024 * 1024;
const Nodes = z.array(z.object({ id: z.string().min(1), label: z.string(), source_file: z.string().nullish(),
  source_location: z.string().nullish(), _callable: z.boolean().optional() }));
const Edges = z.array(z.object({ source: z.string(), target: z.string(), relation: z.string(), source_location: z.string().nullish() }));
const RawGraph = z.union([
  z.object({ nodes: Nodes, edges: Edges }),
  z.object({ nodes: Nodes, links: Edges, directed: z.boolean() }).transform(({ nodes, links }) => ({ nodes, edges: links })),
]);

export interface GraphNode { id: string; name: string; file: string; line: number | null }
type Link = { from: string; to: string };
type Graph = BuildStats & { counts: BuildStats["counts"] & { discardedEdges: number };
  files: readonly FileEdge[]; nodes: ReadonlyMap<string, GraphNode>; links: readonly Link[] };
class DanglingEdges extends BuilderError {
  constructor(count: number, total: number) {
    super("bad_output", `Граф содержит ${count} из ${total} рёбер без узла`);
  }
}

function lineOf(value: string | null | undefined): number | null {
  const match = /^L(\d+)/.exec(value ?? "");
  const line = Number(match?.[1]);
  return Number.isSafeInteger(line) && line > 0 ? line : null;
}

export function graphicleOutput(text: string): Graph {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw badOutput(); }
  const parsed = RawGraph.safeParse(raw);
  if (!parsed.success) throw badOutput();
  const byId = new Map<string, GraphNode>();
  const nodes = new Map<string, GraphNode>();
  const known = new Set<string>();
  for (const node of parsed.data.nodes) {
    known.add(node.id);
    const file = node.source_file?.replace(/^\.\//, "");
    if (file === undefined || !graphPath(file)) continue;
    const value = { id: node.id, name: node.label, file, line: lineOf(node.source_location) };
    byId.set(node.id, value);
    if (node._callable) nodes.set(node.id, value);
  }
  const imports = new Map<string, FileEdge>();
  const links: Link[] = [];
  let discardedEdges = 0;
  for (const edge of parsed.data.edges) {
    if (!known.has(edge.source) || !known.has(edge.target)) {
      discardedEdges++;
      continue;
    }
    const from = byId.get(edge.source), to = byId.get(edge.target);
    if (from === undefined || to === undefined) continue;
    if (edge.relation.startsWith("import") && from.file !== to.file) {
      const line = lineOf(edge.source_location);
      imports.set(JSON.stringify([from.file, to.file, line]), { from: from.file, to: to.file, line });
    }
    if (edge.relation === "calls" && nodes.has(from.id) && nodes.has(to.id)) links.push({ from: from.id, to: to.id });
  }
  if (discardedEdges * 100 > parsed.data.edges.length) {
    throw new DanglingEdges(discardedEdges, parsed.data.edges.length);
  }
  const files = [...imports.values()];
  return { files, nodes, links, bytes: Buffer.byteLength(text),
    counts: { files: new Set([...byId.values()].map(({ file }) => file)).size, symbols: nodes.size, edges: files.length + links.length, discardedEdges } };
}

const keys = (project: string, tree: string) => ({
  dir: join(tree, ".graphicle"),
  file: join(tree, ".graphicle", "graph.json"),
  backup: join(project, "graphicle.rollback"),
  pending: join(project, "graphicle.pending"),
  repair: join(project, "graphicle.repair"),
  stamp: join(project, "graphicle.commit"),
});

const regular = async (path: string) => (await lstat(path).catch(() => undefined))?.isFile() === true;
const commitId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
async function readStamp(path: string): Promise<string | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    if ((await file.stat()).size > 64) return undefined;
    const commit = await file.readFile("utf8");
    return commitId.test(commit) ? commit : undefined;
  } finally { await file.close(); }
}

export async function savedGraphicle(project: string, tree: string) {
  await recoverGraphicle(project, tree);
  const { file, stamp } = keys(project, tree);
  const commit = await readStamp(stamp);
  return commit === undefined ? undefined : { commit, graph: await readGraphicle(file) };
}

export async function readGraphicle(path: string): Promise<Graph> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_GRAPH_BYTES) throw badOutput();
    return graphicleOutput(await file.readFile("utf8"));
  } finally { await file.close(); }
}

export async function recoverGraphicle(project: string, tree: string): Promise<void> {
  const { dir, file, backup, pending, repair, stamp } = keys(project, tree);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw badOutput();
  if (await regular(pending)) {
    const commit = await readStamp(pending);
    if (await regular(backup)) {
      const restored = join(project, "graphicle.restore");
      await rm(restored, { force: true });
      await copyFile(backup, restored, constants.COPYFILE_FICLONE);
      await rename(restored, file);
    }
    else await rm(file, { force: true });
    if (commit !== undefined) await writeFile(stamp, commit, { mode: 0o600 });
    else await rm(stamp, { force: true });
    await writeFile(repair, "", { mode: 0o600 });
    await rm(pending, { force: true });
  }
  await rm(backup, { force: true });
}

export async function rebuildGraphicle(project: string, tree: string, launch: (args: readonly string[], dir: string) => Promise<{ code: number | null }>, commit?: string): Promise<Graph> {
  await recoverGraphicle(project, tree);
  const { dir, file, backup, pending, repair, stamp } = keys(project, tree);
  const exists = await regular(file);
  const valid = exists && await readGraphicle(file).then(() => true, () => false);
  const update = valid && !await regular(repair);
  // Копия одного файла на время обновления. Папка и кэш graphicle остаются одни.
  if (valid) await copyFile(file, backup, constants.COPYFILE_FICLONE);
  await writeFile(pending, await readStamp(stamp) ?? "", { mode: 0o600, flag: "wx" });
  try {
    let graph: Graph | undefined;
    if (update && (await launch(["update", ".", "--no-cluster"], dir)).code === 0) {
      graph = await readGraphicle(file).catch(error => {
        if (error instanceof DanglingEdges) throw error;
        return undefined;
      });
    }
    if (graph === undefined) {
      // Откат хранится снаружи рабочей папки. Повреждённые кэши extract не наследует.
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { mode: 0o700 });
      if ((await launch(["extract", ".", "--code-only", "--no-cluster"], dir)).code !== 0) {
        throw new BuilderError("failed", "Сбой graphicle");
      }
      graph = await readGraphicle(file).catch(error => {
        throw error instanceof BuilderError ? error : badOutput();
      });
    }
    if (commit !== undefined) await writeFile(stamp, commit, { mode: 0o600 });
    await rm(repair, { force: true });
    await rm(pending, { force: true });
    await rm(backup, { force: true });
    return graph;
  } catch (error) {
    await recoverGraphicle(project, tree);
    throw error;
  }
}

export type SymbolAsk =
  | { kind: "callers" | "calls"; symbol: string }
  | { kind: "affected"; symbol: string; depth: 1 | 2 | 3 }
  | { kind: "path"; from: string; to: string };

const lookup = (graph: Graph, name: string) => [...graph.nodes.values()].filter(node => {
  const signature = node.name.replace(/\(\)$/, "");
  const short = signature.replace(/^\./, "");
  return name === node.id || name === node.name || name === signature || name === short || name === `${basename(dirname(node.file))}.${short}`;
}).map(({ id }) => id);

export function graphQuery(graph: Graph, ask: SymbolAsk): { nodes: GraphNode[]; hidden: number } {
  const reverse = ask.kind === "callers" || ask.kind === "affected";
  const adjacent = new Map<string, string[]>();
  for (const link of graph.links) {
    const from = reverse ? link.to : link.from;
    const to = reverse ? link.from : link.to;
    const next = adjacent.get(from) ?? [];
    next.push(to);
    adjacent.set(from, next);
  }
  const starts = lookup(graph, ask.kind === "path" ? ask.from : ask.symbol);
  const target = new Set(ask.kind === "path" ? lookup(graph, ask.to) : []);
  const distance = ask.kind === "affected" ? ask.depth : 1;
  const seen = new Map(starts.map(id => [id, { parent: null as string | null, depth: 0 }]));
  const queue = [...starts];
  let path: string[] | undefined;
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at]!;
    if (target.has(id)) {
      path = [];
      for (let step: string | null = id; step !== null; step = seen.get(step)!.parent) path.push(step);
      path.reverse();
      break;
    }
    const { depth } = seen.get(id)!;
    if (ask.kind !== "path" && depth >= distance) continue;
    for (const next of adjacent.get(id) ?? []) {
      if (seen.has(next)) continue;
      seen.set(next, { parent: id, depth: depth + 1 });
      queue.push(next);
    }
  }
  const found = ask.kind === "path" ? path ?? [] : queue.slice(starts.length);
  const nodes: GraphNode[] = [];
  let size = 0;
  for (const id of found) {
    const node = graph.nodes.get(id)!;
    size += Buffer.byteLength(JSON.stringify(node)) + 1;
    if (size > 7600) break;
    nodes.push(node);
  }
  return { nodes, hidden: found.length - nodes.length };
}
