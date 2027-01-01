import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { focusedFileEdges, MAX_OVERLAY_PATHS, touchesFile } from "../../../core/domain/code-graph.ts";
import type { BuildAnswer, CodeGraphBuilder, FileEdge } from "../../../core/ports/code-graph.ts";
import { endPrevious, runRecord } from "../check-previous-run.ts";
import { killProcess, systemProcesses } from "../check-processes.ts";
import { astOutput, BuilderError, requireSuccess } from "./ast-bro.ts";
import { acquireGraphLock } from "./file-lock.ts";
import { graphQuery, rebuildGraphicle, savedGraphicle } from "./graphicle.ts";
import { installTool, releases, supported, toolPath, verifiedTool, type ToolId } from "./install.ts";
import { runSandbox } from "./sandbox.ts";
import { cleanGraphScratch, graphScratch } from "./scratch.ts";
import { copyCard, graphPath, readySnapshot, SnapshotChanged, syncSnapshot } from "./snapshot.ts";

const Builder = z.enum(["ast-bro", "graphicle"]);
const Project = z.string().min(1).max(128);
const Absolute = z.string().min(1).max(4096).refine(path => isAbsolute(path) && !path.includes("\0"));
const Commit = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const Count = z.number().int().nonnegative();
const File = z.object({ from: z.string(), to: z.string(), line: z.number().int().positive().nullable() });
const Node = z.object({ id: z.string(), name: z.string(), file: z.string(), line: z.number().int().positive().nullable() });
const Failed = z.object({ ok: z.literal(false), code: z.enum(["not_installed", "unsupported", "timed_out", "failed", "bad_output", "source_changed"]), detail: z.string() });
const Build = z.discriminatedUnion("ok", [Failed, z.object({ ok: z.literal(true), commit: Commit, files: z.array(File).readonly().optional(),
  counts: z.object({ files: Count, symbols: Count, edges: Count, discardedEdges: Count.optional() }), bytes: Count, ms: Count })]);
const SymbolName = z.string().min(1).max(4096);
const FilesAsk = z.union([
  z.strictObject({ kind: z.literal("files") }),
  z.strictObject({ kind: z.literal("files"), focus: z.array(SymbolName.refine(graphPath)).max(128).readonly(),
    direction: z.enum(["from", "to", "both"]), depth: z.union([z.literal(1), z.literal(2), z.literal(3)]) }),
]);
export type CodeGraphFilesAsk = z.infer<typeof FilesAsk>;
// Пути здесь — ключи для отбора рёбер. Git может вернуть имена, которые построитель пропускает.
const CardFilesAsk = z.union([FilesAsk,
  z.strictObject({ kind: z.literal("files"), changedPaths: z.array(SymbolName).max(MAX_OVERLAY_PATHS).readonly() }),
]);
const Ask = z.union([
  FilesAsk,
  z.strictObject({ kind: z.enum(["calls", "callers"]), symbol: SymbolName }),
  z.strictObject({ kind: z.literal("affected"), symbol: SymbolName, depth: z.union([z.literal(1), z.literal(2), z.literal(3)]) }),
  z.strictObject({ kind: z.literal("path"), from: SymbolName, to: SymbolName }),
]);
const Query = z.union([
  z.strictObject({ builder: Builder, projectId: Project, ask: Ask }),
  z.strictObject({ builder: z.literal("ast-bro"), cardPath: Absolute, ask: CardFilesAsk }),
  z.strictObject({ builder: z.literal("ast-bro"), repository: Absolute, commit: Commit, ask: CardFilesAsk }),
]);
const BuildInput = z.strictObject({ builder: Builder, projectId: Project, repository: Absolute, commit: Commit });

export const codeGraphContract = {
  codeGraphInstall: { input: z.strictObject({ builder: Builder, approved: z.boolean() }), output: z.discriminatedUnion("ok", [
    Failed, z.object({ ok: z.literal(true), version: z.string() }),
  ]) },
  codeGraphBuild: { input: BuildInput, output: Build },
  codeGraphQuery: { input: Query, output: z.discriminatedUnion("ok", [
    Failed, z.object({ ok: z.literal(true), commit: Commit.optional(), files: z.array(File).optional(), nodes: z.array(Node).optional(), hidden: Count }),
  ]) },
  codeGraphForget: { input: z.strictObject({ projectId: Project }), output: z.object({ ok: z.boolean() }) },
  codeGraphState: { input: z.strictObject({}), output: z.object({ supported: z.boolean(), builders: z.array(z.object({
    id: Builder, version: z.string(), installed: z.boolean(),
  })) }) },
};

type Host = { readonly experimental_paths: { readonly dataDir: string }; readonly signal: AbortSignal };
type Input = z.infer<typeof BuildInput>;
export type CodeGraphMachineQuery = z.infer<typeof Query>;
type Failure = Extract<BuildAnswer, { ok: false }>;
const fail = (code: Failure["code"], detail: string): Failure => ({ ok: false, code, detail });
const notInstalled = () => fail("not_installed", "Построитель не установлен");
const unsupported = () => fail("unsupported", "Поддерживается macOS arm64");
const noSnapshot = () => fail("source_changed", "Закреплённый снимок проекта недоступен");
const GRAPHICLE_RUN = "graphicle-machine";
const snapshotTimeout = 120_000;

type SharedSnapshot = {
  key: string;
  ready: Promise<string>;
  closed: Promise<void>;
  release: () => void;
  disk: Promise<() => Promise<void>>;
  cancel: AbortController;
  users: number;
};

async function directory(path: string): Promise<string> {
  await mkdir(path, { mode: 0o700, recursive: true });
  if (!(await lstat(path)).isDirectory()) throw new Error("Каталог графа заменён");
  return path;
}

function status(error: unknown, timer: AbortSignal): Failure {
  if (timer.aborted) return fail("timed_out", "Истёк срок операции графа");
  if (error instanceof BuilderError) return fail(error.code, error.message);
  if (error instanceof SnapshotChanged) return noSnapshot();
  return fail("failed", "Операция графа не завершилась");
}

function answerFiles(edges: readonly FileEdge[], ask: CodeGraphFilesAsk) {
  if (!("focus" in ask)) return { files: edges.slice(), hidden: 0 };
  const files = focusedFileEdges(edges, ask);
  let size = 0;
  let index = 0;
  for (; index < files.length; index += 1) {
    size += Buffer.byteLength(JSON.stringify(files[index])) + 1;
    if (size > 7600) break;
  }
  return { files: files.slice(0, index), hidden: files.length - index };
}

function answerCardFiles(edges: readonly FileEdge[], ask: z.infer<typeof CardFilesAsk>) {
  if (!("changedPaths" in ask)) return answerFiles(edges, ask);
  const paths = new Set(ask.changedPaths);
  return { files: edges.filter(edge => touchesFile(edge, paths)), hidden: 0 };
}

function afterTurn<T>(before: Promise<unknown>, work: () => Promise<T>, signal?: AbortSignal) {
  let started = false;
  const start = () => {
    signal?.throwIfAborted();
    started = true;
    return work();
  };
  const next = before.then(start, start);
  if (signal === undefined) return { next, result: next };
  const result = new Promise<T>((resolve, reject) => {
    const cancel = () => { if (!started) reject(signal.reason); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    void next.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
  return { next, result };
}

export function codeGraphHandlers() {
  const snapshots = new Map<string, SharedSnapshot>();
  const firstScan = new Map<string, Promise<void>>();
  const builders = new Map<string, Promise<unknown>>();
  function builderTurn<T>(project: string, builder: ToolId, work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const key = JSON.stringify([project, builder]);
    const { next, result } = afterTurn(builders.get(key) ?? Promise.resolve(), work, signal);
    builders.set(key, next);
    const clear = () => { if (builders.get(key) === next) builders.delete(key); };
    void next.then(clear, clear);
    return result;
  }

  async function recover(root: string, name: string) {
    const record = runRecord(root, name);
    const previous = await record.read();
    if (previous !== undefined) {
      if (!await endPrevious(previous, systemProcesses, killProcess)) throw new Error("Старая перестройка ещё работает");
      await record.remove(previous.mark);
    }
  }

  async function lease(root: string, project: string, key: string, prepare: (signal: AbortSignal) => Promise<string>,
    signal: AbortSignal): Promise<SharedSnapshot> {
    for (;;) {
      signal.throwIfAborted();
      let active = snapshots.get(project);
      if (active !== undefined && (active.key !== key || active.cancel.signal.aborted)) {
        await untilReleased(active.closed, signal);
        continue;
      }
      if (active === undefined) {
        const cancel = new AbortController();
        let release!: () => void;
        const closed = new Promise<void>(resolve => { release = resolve; });
        const disk = acquireGraphLock(join(root, "machine.lock"), cancel.signal);
        const ready = disk.then(() => prepare(cancel.signal));
        active = { key, users: 0, cancel, ready, closed, release, disk };
        snapshots.set(project, active);
      }
      active.users++;
      return active;
    }
  }

  function untilReleased<T>(ready: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      void ready.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
    });
  }

  async function snapshotUse<T>(root: string, project: string, key: string, prepare: (signal: AbortSignal) => Promise<string>,
    signal: AbortSignal, cb: (tree: string) => Promise<T>): Promise<T> {
    const session = await lease(root, project, key, prepare, signal);
    try { return await cb(await untilReleased(session.ready, signal)); }
    finally {
      if (--session.users === 0) {
        session.cancel.abort();
        try {
          await session.ready.catch(() => undefined);
          const unlock = await session.disk.catch(() => undefined);
          await unlock?.();
        } finally {
          snapshots.delete(project);
          session.release();
        }
      }
    }
  }

  async function rootOf(context: Host) {
    const root = await directory(join(context.experimental_paths.dataDir, "code-graph"));
    let scan = firstScan.get(root);
    if (scan === undefined) {
      scan = cleanGraphScratch(root).catch(error => { firstScan.delete(root); throw error; });
      firstScan.set(root, scan);
    }
    await scan;
    return root;
  }

  async function projectDirectory(root: string, projectId: string): Promise<string> {
    const projects = await directory(join(root, "projects"));
    return join(projects, createHash("sha256").update(projectId).digest("hex").slice(0, 32));
  }

  async function launch(root: string, builder: ToolId, command: Omit<Parameters<typeof runSandbox>[0], "command">,
    signal: AbortSignal, timeoutMs?: number) {
    signal.throwIfAborted();
    return runSandbox({ ...command, command: toolPath(root, builder), checkProgram: async () => {
      if (await verifiedTool(root, releases[builder], true) === undefined) {
        throw new BuilderError("not_installed", "Построитель не установлен");
      }
    } }, signal, timeoutMs);
  }

  async function localFiles(root: string, input: Extract<CodeGraphMachineQuery, { cardPath: string } | { repository: string }>, signal: AbortSignal) {
    const scratch = await graphScratch(root, "card");
    try {
      const tree = "repository" in input
        ? await syncSnapshot(input.repository, scratch, input.commit, signal)
        : await directory(join(scratch, "tree"));
      if ("cardPath" in input) await copyCard(input.cardPath, tree, signal);
      const output = await launch(root, "ast-bro", { root: scratch, cwd: tree, args: ["graph", ".", "--json"], writable: [], record: "card" }, signal, 13_000);
      requireSuccess(output);
      const graph = astOutput(output.stdout);
      const answer = answerCardFiles(graph.files, input.ask);
      return { ok: true as const, ...answer, ...("commit" in input ? { commit: input.commit } : {}) };
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }

  async function build(input: Input, context: Host): Promise<z.infer<typeof Build>> {
    if (!supported()) return unsupported();
    const timer = AbortSignal.timeout(snapshotTimeout);
    const signal = AbortSignal.any([timer, context.signal]);
    const start = performance.now();
    try {
      const root = await rootOf(context);
      await cleanGraphScratch(root);
      if (await verifiedTool(root, releases[input.builder]) === undefined) return notInstalled();
      const project = await projectDirectory(root, input.projectId);
      const stats = await snapshotUse(root, project, JSON.stringify([input.repository, input.commit]), async own => {
        await directory(project);
        // Старый процесс после сбоя BB не должен видеть изменяемое дерево.
        await recover(root, GRAPHICLE_RUN);
        await recover(project, "ast-bro");
        return syncSnapshot(input.repository, project, input.commit, AbortSignal.any([own, AbortSignal.timeout(snapshotTimeout)]));
      }, signal, tree => builderTurn(project, input.builder, async () => {
        if (input.builder === "ast-bro") {
          const output = await launch(root, "ast-bro", { root: project, cwd: tree, args: ["graph", ".", "--json"], writable: [], record: "ast-bro" }, signal);
          requireSuccess(output);
          return astOutput(output.stdout);
        }
        return rebuildGraphicle(project, tree, async (args, dir) => {
          const output = await launch(root, "graphicle", { root: project, cwd: tree, args, writable: [dir],
            record: GRAPHICLE_RUN, recordRoot: root }, signal);
          if (output.code === null || output.cancelled || output.timedOut || output.oversized) requireSuccess(output);
          return output;
        }, input.commit);
      }, signal));

      return { ok: true, commit: input.commit, files: stats.files, counts: stats.counts, bytes: stats.bytes, ms: Math.round(performance.now() - start) };
    } catch (error) { return status(error, timer); }
  }

  return {
    codeGraphInstall: async ({ builder, approved }: { builder: ToolId; approved: boolean }, context: Host) =>
      supported() ? installTool(await rootOf(context), releases[builder], approved, context.signal) : unsupported(),
    codeGraphBuild: build,
    codeGraphState: async (_input: Record<never, never>, context: Host) => {
      const root = supported() ? await rootOf(context) : undefined;
      return { supported: root !== undefined, builders: await Promise.all(Object.values(releases).map(async release => ({
        id: release.id, version: release.version, installed: root !== undefined && await verifiedTool(root, release) !== undefined,
      }))) };
    },
    codeGraphForget: async ({ projectId }: { projectId: string }, context: Host) => {
      try {
        if (!supported()) return { ok: true };
        const root = await rootOf(context);
        const project = await projectDirectory(root, projectId);
        return await snapshotUse(root, project, randomUUID(), async () => project, context.signal, async () => {
          await recover(root, GRAPHICLE_RUN);
          await recover(project, "ast-bro");
          await rm(project, { recursive: true, force: true });
          return { ok: true };
        });
      } catch { return { ok: false }; }
    },
    codeGraphQuery: async (input: CodeGraphMachineQuery, context: Host): Promise<z.infer<typeof codeGraphContract.codeGraphQuery.output>> => {
      if (!supported()) return unsupported();
      const timer = AbortSignal.timeout("repository" in input ? 25_000 : 14_000);
      const signal = AbortSignal.any([timer, context.signal]);
      try {
        const root = await rootOf(context);
        if (await verifiedTool(root, releases[input.builder]) === undefined) return notInstalled();
        if ("cardPath" in input || "repository" in input) return await localFiles(root, input, signal);
        const project = await projectDirectory(root, input.projectId);
        if (!await readySnapshot(project)) return noSnapshot();
        return await snapshotUse(root, project, randomUUID(), async () => join(project, "tree"), signal, async tree => {
          if (!await readySnapshot(project) || !(await lstat(tree).catch(() => undefined))?.isDirectory()) return noSnapshot();
          if (input.builder === "graphicle") {
            signal.throwIfAborted();
            await recover(root, GRAPHICLE_RUN);
            const saved = await savedGraphicle(project, tree);
            if (saved === undefined) return fail("source_changed", "Граф проекта ещё не построен");
            return { ok: true as const, commit: saved.commit, ...(input.ask.kind === "files" ? answerFiles(saved.graph.files, input.ask) : graphQuery(saved.graph, input.ask)) };
          }
          if (input.ask.kind !== "files") return unsupported();
          const output = await launch(root, "ast-bro", { root: project, cwd: tree, args: ["graph", ".", "--json"], writable: [], record: "ast-bro" }, signal, 13_000);
          requireSuccess(output);
          return { ok: true as const, ...answerFiles(astOutput(output.stdout).files, input.ask) };
        });
      } catch (error) { return status(error, timer); }
    },
  };
}

/** Сервер вызывает машину проекта. Удаление получает машины от владельца очереди. */
export const machineGraphCapabilities = Object.values(releases).map(release => ({
  id: release.id, version: release.version,
  gives: new Set<"files" | "symbols">(release.id === "graphicle" ? ["files", "symbols"] : ["files"]),
}));

export function machineGraphBuilders(bb: { hosts: Pick<BbPluginApi["hosts"], "experimental_client"> }, forgetHosts: (projectId: string) => Promise<readonly string[]>,
  stopping?: AbortSignal): readonly CodeGraphBuilder[] {
  const client = () => bb.hosts.experimental_client({ contract: codeGraphContract });
  const cleanups = new Map<string, Promise<void>>();
  const forget = (projectId: string): Promise<void> => {
    const current = cleanups.get(projectId);
    if (current !== undefined) return current;
    const pending = forgetHosts(projectId).then(async hosts => {
      const results = await Promise.allSettled([...new Set(hosts)].map(async hostId => {
        const answer = await client().call("codeGraphForget", { projectId },
          { hostId, timeoutMs: 125_000, ...(stopping === undefined ? {} : { signal: stopping }) });
        if (!answer.ok) throw new Error("Машина не удалила граф проекта");
      }));
      if (results.some(result => result.status === "rejected")) throw new Error("Не все машины удалили граф проекта");
    }).finally(() => cleanups.delete(projectId));
    cleanups.set(projectId, pending);
    return pending;
  };
  return machineGraphCapabilities.map(release => ({
    ...release,
    async build(input, signal) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        return await client().call("codeGraphBuild", { builder: release.id, projectId: input.projectId, repository: input.source.path, commit: input.commit },
          { hostId: input.source.hostId, timeoutMs: 125_000, signal: controller.signal });
      } catch { return fail("failed", "Машина проекта не ответила"); }
      finally { signal.removeEventListener("abort", cancel); }
    },
    forget,
  }));
}
