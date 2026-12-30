import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { astOutput } from "./ast-bro.ts";
import { codeGraphContract, codeGraphHandlers } from "./index.ts";
import { verifiedTool } from "./install.ts";
import { runSandbox } from "./sandbox.ts";
import { syncSnapshot } from "./snapshot.ts";

vi.mock("./install.ts", async load => ({
  ...await load<typeof import("./install.ts")>(), supported: () => true, verifiedTool: vi.fn(),
}));
vi.mock("./sandbox.ts", async load => ({ ...await load<typeof import("./sandbox.ts")>(), runSandbox: vi.fn() }));
vi.mock("./snapshot.ts", async load => ({ ...await load<typeof import("./snapshot.ts")>(), syncSnapshot: vi.fn() }));

const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const hash = "18d3874aa33692144f8d6b2821717976";
const reply = (edges: { from: string; to: string; line: number }[] = []) => ({
  code: 0, stdout: JSON.stringify({ schema: "ast-bro.graph.v1", file_count: 7, edge_count: edges.length, edges }),
  timedOut: false, cancelled: false, oversized: false,
});
const graph = { nodes: [], edges: [] };
let root: string;
const data = () => join(root, "code-graph");
const context = (signal = new AbortController().signal) => ({ experimental_paths: { dataDir: root }, signal });
const input = { projectId: "fixture/p", repository: "/fixture", commit };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "imperium-graph-review-"));
  vi.resetAllMocks();
  vi.mocked(verifiedTool).mockResolvedValue("/fixture-binary");
  vi.mocked(runSandbox).mockImplementation(async ({ checkProgram }) => {
    await checkProgram?.();
    return reply();
  });
  vi.mocked(syncSnapshot).mockImplementation(async (_repo, project, commit) => {
    const tree = join(project, "tree");
    await mkdir(tree, { recursive: true });
    await writeFile(join(project, "snapshot.json"), JSON.stringify({ commit, files: [] }));
    return tree;
  });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe.skipIf(process.platform !== "darwin")("хост графа", () => {
  it("выбирает связи карточки до ограничения вывода и учитывает Go-пакет", async () => {
    const unrelated = Array.from({ length: 170 }, (_, n) => ({ from: `other-${n}.ts`, to: "other.ts", line: 1 }));
    vi.mocked(runSandbox).mockResolvedValue(reply([...unrelated,
      { from: "caller/main.go", to: "pkg/a.go", line: 4 },
      { from: "app/serve.go", to: "caller/worker.go", line: 9 },
      { from: "pkg/a.go", to: "base/first.go", line: 2 },
      { from: "pkg/a_test.go", to: "base/first.go", line: 1 },
    ]));
    const cardPath = join(root, "repo");
    await mkdir(join(cardPath, ".git"), { recursive: true });
    const ask = { kind: "files", focus: ["pkg/b.go"], direction: "both", depth: 2 } as const;
    const parsed = codeGraphContract.codeGraphQuery.input.safeParse({ builder: "ast-bro", cardPath, ask });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("Запрос карточки не прошёл схему");
    expect(await codeGraphHandlers().codeGraphQuery(parsed.data, context())).toEqual({
      ok: true, files: [
        { from: "caller/main.go", to: "pkg/a.go", line: 4 },
        { from: "app/serve.go", to: "caller/worker.go", line: 9 },
        { from: "pkg/a.go", to: "base/first.go", line: 2 },
      ], hidden: 0,
    });
    const raw = reply(unrelated);
    expect(astOutput(raw.stdout).counts.edges).toBe(170);
  });

  it("скрытые связи считаются от выборки, запрос без focus возвращает всё", async () => {
    const matching = Array.from({ length: 120 }, (_, n) => ({
      from: "focus.ts", to: `${"d".repeat(100)}${String(n).padStart(3, "0")}.ts`, line: 1,
    }));
    const other = Array.from({ length: 170 }, (_, n) => ({ from: `other-${n}.ts`, to: "other.ts", line: 1 }));
    vi.mocked(runSandbox).mockResolvedValue(reply([...other, ...matching]));
    const cardPath = join(root, "repo");
    await mkdir(join(cardPath, ".git"), { recursive: true });
    const host = codeGraphHandlers();
    const selected = await host.codeGraphQuery({
      builder: "ast-bro", cardPath, ask: { kind: "files", focus: ["focus.ts"], direction: "from", depth: 1 },
    }, context());
    const all = await host.codeGraphQuery({ builder: "ast-bro", cardPath, ask: { kind: "files" } }, context());
    expect(selected).toMatchObject({ ok: true, hidden: 67 });
    expect(selected.ok && selected.files?.length).toBe(53);
    expect(all).toMatchObject({ ok: true, hidden: 0 });
    expect(all.ok && all.files?.length).toBe(290);
  });

  it("отдаёт все рёбра изменённого файла для объединения, включая входящие", async () => {
    const outgoing = Array.from({ length: 120 }, (_, n) => ({
      from: "changed.ts", to: `${"d".repeat(100)}${String(n).padStart(3, "0")}.ts`, line: 1,
    }));
    vi.mocked(runSandbox).mockResolvedValue(reply([
      { from: "other.ts", to: "unrelated.ts", line: 1 },
      ...outgoing, { from: "caller.ts", to: "changed.ts", line: 2 },
    ]));
    const cardPath = join(root, "repo");
    await mkdir(join(cardPath, ".git"), { recursive: true });
    const parsed = codeGraphContract.codeGraphQuery.input.safeParse({
      builder: "ast-bro", cardPath, ask: { kind: "files", changedPaths: ["changed.ts"] },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("Запрос изменённых путей не прошёл схему");
    const answer = await codeGraphHandlers().codeGraphQuery(parsed.data, context());
    expect(answer).toMatchObject({ ok: true, hidden: 0 });
    if (!answer.ok) throw new Error(answer.code);
    expect(answer.files).toHaveLength(121);
    expect(answer.files?.at(-1)).toEqual({ from: "caller.ts", to: "changed.ts", line: 2 });
  });

  it.each(["pending", "no stamp"])("запрос отказывается читать снимок (%s)", async mode => {
    const host = codeGraphHandlers();
    const projectId = "fixture";
    expect(await host.codeGraphBuild({ ...input, projectId, builder: "ast-bro" }, context())).toMatchObject({ ok: true });
    const project = vi.mocked(syncSnapshot).mock.calls[0]![1];
    if (mode === "pending") await writeFile(join(project, "snapshot.pending"), "");
    else await rm(join(project, "snapshot.json"));
    vi.mocked(runSandbox).mockClear();
    expect(await host.codeGraphQuery({ projectId, builder: "ast-bro", ask: { kind: "files" } }, context())).toMatchObject({ ok: false, code: "source_changed" });
    expect(runSandbox).not.toHaveBeenCalled();
  });

  it("две копии обработчиков делят блокировку, ожидающая перестройка может отмениться", async () => {
    const first = codeGraphHandlers(), second = codeGraphHandlers();
    let entered!: () => void, release!: () => void;
    const executing = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(runSandbox).mockImplementation(async ({ writable, checkProgram }) => {
      await checkProgram?.();
      entered();
      await held;
      await writeFile(join(writable[0]!, "graph.json"), JSON.stringify(graph));
      return reply();
    });
    const old = first.codeGraphBuild({ ...input, projectId: "one", builder: "graphicle" }, context());
    await executing;
    try {
      const controller = new AbortController();
      const waiting = second.codeGraphBuild({ ...input, projectId: "two", builder: "graphicle" }, context(controller.signal));
      await vi.waitFor(() => expect(vi.mocked(verifiedTool).mock.calls.length).toBeGreaterThanOrEqual(3));
      controller.abort();
      expect(await waiting).toMatchObject({ ok: false });
      expect(runSandbox).toHaveBeenCalledTimes(1);
    } finally { release(); await old; }
  });

  it("отказывает при замене программы за время подготовки снимка", async () => {
    vi.mocked(syncSnapshot).mockImplementationOnce(async (_repo, project) => {
      vi.mocked(verifiedTool).mockResolvedValue(undefined);
      return join(project, "tree");
    });
    const host = codeGraphHandlers();
    expect(await host.codeGraphBuild({ ...input, projectId: "fixture", builder: "ast-bro" }, context())).toMatchObject({ ok: false, code: "not_installed" });
    expect(verifiedTool).toHaveBeenLastCalledWith(data(), expect.objectContaining({ id: "ast-bro" }), true);
  });

  it("убирает сирот на первом хостовом вызове и перед очередной постройкой", async () => {
    const old = new Date("2000-01-01T00:00:00Z");
    const scratch = async (name: string, time: Date) => {
      const path = join(data(), name);
      await mkdir(path, { recursive: true });
      await utimes(path, time, time);
      return path;
    };
    const host = codeGraphHandlers();
    const staleCard = await scratch("card-old", old);
    const recent = await scratch("card-new", new Date());
    await host.codeGraphState({}, context());
    await expect(stat(staleCard)).rejects.toMatchObject({ code: "ENOENT" });
    const staleInstall = await scratch(".install-old", old);
    const active = await scratch(`card-${process.pid}-old`, old);
    await host.codeGraphBuild({ ...input, projectId: "fixture", builder: "ast-bro" }, context());
    await expect(stat(staleInstall)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(recent)).isDirectory()).toBe(true);
    expect((await stat(active)).isDirectory()).toBe(true);
  });

  it("сам id не подставляется в файловый путь, каталог bin переживает удаление проекта", async () => {
    const host = codeGraphHandlers();
    const parsed = codeGraphContract.codeGraphBuild.input.safeParse({ ...input, builder: "ast-bro" });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("Произвольный непрозрачный id отклонён");
    expect(await host.codeGraphBuild(parsed.data, context())).toMatchObject({ ok: true });
    expect(await readdir(join(data(), "projects"))).toContain(hash);
    await mkdir(join(data(), "bin"));
    expect(await host.codeGraphForget({ projectId: "bin" }, context())).toEqual({ ok: true });
    expect((await stat(join(data(), "bin"))).isDirectory()).toBe(true);
    expect(await host.codeGraphForget({ projectId: "fixture/p" }, context())).toEqual({ ok: true });
    await expect(stat(join(data(), "projects", hash))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
