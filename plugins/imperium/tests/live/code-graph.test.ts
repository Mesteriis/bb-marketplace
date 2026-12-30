import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { expect, it } from "vitest";
import { codeGraphHandlers } from "../../src/adapters/bb/code-graph/index.ts";
import { runSandbox } from "../../src/adapters/bb/code-graph/sandbox.ts";
import { rebuildGraphicle } from "../../src/adapters/bb/code-graph/graphicle.ts";
import { releases, verifiedTool } from "../../src/adapters/bb/code-graph/install.ts";
import type { FileEdge } from "../../src/core/ports/code-graph.ts";

const env = process.env;
const okay = process.platform === "darwin" && process.arch === "arm64" &&
  !!env.IMPERIUM_GRAPH_OKO && !!env.IMPERIUM_GRAPH_COMMIT && !!env.IMPERIUM_GRAPH_TOOLS && !!env.IMPERIUM_GRAPH_TRUTH;

async function files(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await files(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

function goTruth(text: string): Set<string> {
  const prefix = "github.com/Mesteriis/oko";
  const packages = JSON.parse("[" + text.trim().replace(/^}\n\{/gm, "},\n{") + "]") as { ImportPath: string; Imports?: string[] }[];
  return new Set(packages.flatMap(pkg => (pkg.Imports ?? []).filter(path => path.startsWith(prefix) && path !== pkg.ImportPath)
    .map(path => JSON.stringify([pkg.ImportPath.slice(prefix.length).replace(/^\//, ""), path.slice(prefix.length).replace(/^\//, "")]))));
}

async function tsTruth(tree: string): Promise<Set<string>> {
  const wanted = (await files(join(tree, "web", "src"))).filter(path => /\.tsx?$/.test(path));
  const names = new Set(wanted);
  const links = new Set<string>();
  for (const file of wanted) {
    // Те же относительные импорты и повторные экспорты, что в cmp.py.
    const source = (await readFile(file, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, target] of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      const base = join(dirname(file), target!);
      const to = [base, base + ".ts", base + ".tsx", join(base, "index.ts"), join(base, "index.tsx")].find(path => names.has(path) && file !== path);
      if (to !== undefined) links.add(JSON.stringify([relative(tree, file), relative(tree, to)]));
    }
  }
  return links;
}

const matched = (edges: ReadonlySet<string>, expected: ReadonlySet<string>) => [...expected].filter(link => edges.has(link)).length;
const edgeKey = ({ from, to }: FileEdge) => JSON.stringify([from, to]);

it.skipIf(!okay)("oko: две реальные программы, эталон cmp.py и 20 обновлений на месте", async () => {
  const root = await mkdtemp(join(tmpdir(), "imperium-code-graph-live-"));
  // Общий предел серии. У каждого запуска остаётся собственный предел 120 с.
  const signal = AbortSignal.timeout(480_000);
  const tools = env.IMPERIUM_GRAPH_TOOLS!;
  const host = { signal, experimental_paths: { dataDir: root } };
  const hostApi = codeGraphHandlers();
  const projectId = "oko-live", commit = env.IMPERIUM_GRAPH_COMMIT!;
  const graph = join(root, "code-graph"), project = join(graph, "projects", "8d42c8faafa0275c59a9b94207265bd4"), bin = join(graph, "bin");
  try {
    await mkdir(bin, { recursive: true });
    await copyFile(join(tools, "ast-bro", "ast-bro"), join(bin, "ast-bro"));
    const binary = join(bin, "graphicle");
    await copyFile(join(tools, "graphicle", "graphicle-0.1.29-aarch64-apple-darwin", "graphicle-graph"), binary);
    const input = { projectId, commit, repository: env.IMPERIUM_GRAPH_OKO! };
    const [ast, graphicle] = await Promise.all([
      hostApi.codeGraphBuild({ ...input, builder: "ast-bro" }, host),
      hostApi.codeGraphBuild({ ...input, builder: "graphicle" }, host),
    ]);
    if (!ast.ok || !graphicle.ok) throw new Error(JSON.stringify({ ast: ast.ok ? ast.counts : ast, graphicle: graphicle.ok ? graphicle.counts : graphicle }));
    const tree = join(project, "tree");
    const go = goTruth(await readFile(env.IMPERIUM_GRAPH_TRUTH!, "utf8"));
    const ts = await tsTruth(tree);
    const actual = ast.files ?? [];
    const goPackages = new Set(actual.filter(({ from, to }) => [from, to].every(path => path.endsWith(".go") && !path.endsWith("_test.go")))
      .map(({ from, to }) => edgeKey({ from: dirname(from).replace(/^\.$/, ""), to: dirname(to).replace(/^\.$/, ""), line: null })));
    const tsMatched = matched(new Set(actual.map(edgeKey)), ts);
    expect(go.size).toBe(286);
    expect(matched(goPackages, go)).toBe(286);
    expect(ts.size).toBeGreaterThan(0);
    expect(tsMatched / ts.size).toBeGreaterThanOrEqual(0.99);
    const dot = join(tree, ".graphicle");
    const bytes = async () => (await Promise.all((await files(dot)).map(async path => (await stat(path)).size))).reduce((a, b) => a + b, 0);
    const probe = join(tree, "imperium-live-probe.ts");
    const update = () => rebuildGraphicle(project, tree, (args, dir) => runSandbox({
      root: project, cwd: tree, command: binary, args, writable: [dir],
      checkProgram: async () => {
        if (await verifiedTool(graph, releases.graphicle, true) === undefined) throw new Error("Программа живой пробы повреждена");
      },
    }, signal), commit);
    await writeFile(probe, "export function imperiumLiveProbe() { return 100; }\n");
    let maxDiscardedDuringUpdate = (await update()).counts.discardedEdges;
    const before = await bytes();
    for (let count = 0; count < 20; count++) {
      await writeFile(probe, `export function imperiumLiveProbe() { return ${101 + count}; }\n`);
      maxDiscardedDuringUpdate = Math.max(maxDiscardedDuringUpdate, (await update()).counts.discardedEdges);
    }
    const after = await bytes();
    expect(after).toBeLessThanOrEqual(before * 1.05);
    expect((await readdir(tree)).filter(name => name.startsWith(".graphicle")).sort()).toEqual([".graphicle"]);
    expect(await hostApi.codeGraphForget({ projectId }, host)).toEqual({ ok: true });
    await expect(stat(project)).rejects.toMatchObject({ code: "ENOENT" });
    console.log(JSON.stringify({ go: `${matched(goPackages, go)}/${go.size}`, ts: `${tsMatched}/${ts.size}`, graphicle: graphicle.counts, maxDiscardedDuringUpdate, before, after }));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 490_000);
