import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireGraphLock } from "./file-lock.ts";
import { installTool, type ToolRelease } from "./install.ts";
import { syncSnapshot } from "./snapshot.ts";
import { runSandbox } from "./sandbox.ts";
import { runRecord } from "../check-previous-run.ts";
import { killProcess, RUN_MARK } from "../check-processes.ts";

const roots: string[] = [];
const scratch = async () => {
  const path = await mkdtemp(join(tmpdir(), "imperium-graph-test-"));
  roots.push(path);
  return path;
};
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const signal = () => new AbortController().signal;
const release: ToolRelease = {
  id: "ast-bro", version: "fixture", url: "https://github.com/acme/test/releases/download/v1/archive.zip",
  member: "program", archiveSha: "0eb3e36bfb24dcd9bb1d1bece1531216b59539a8fde17ee80224af0653c92aa3",
  binarySha: "1310ca2c8932dbd118668bd97442558a3e1f546b5e15c69699dfbd6024f548d8",
};
const available = { platform: "darwin" as const, arch: "arm64" as const };
describe("установка графа", () => {
  it("без согласия не обращается к сети, чужой архив не распаковывает", async () => {
    const dir = await scratch();
    const download = vi.fn(async () => Buffer.from("wrong"));
    const extract = vi.fn(async () => Buffer.from("program"));
    expect(await installTool(dir, release, false, signal(), { ...available, download, extract })).toMatchObject({ ok: false, code: "not_installed" });
    expect(download).not.toHaveBeenCalled();
    expect(await installTool(dir, release, true, signal(), { ...available, download, extract })).toMatchObject({ ok: false, code: "failed" });
    expect(extract).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it("обрыв и битая программа не оставляют файлов, повтор ставит проверенную программу", async () => {
    const dir = await scratch();
    const download = vi.fn()
      .mockRejectedValueOnce(new Error("обрыв"))
      .mockResolvedValue(Buffer.from("archive"));
    const extract = vi.fn().mockResolvedValueOnce(Buffer.from("bad")).mockResolvedValue(Buffer.from("program"));
    const attempt = () => installTool(dir, release, true, signal(), { ...available, download, extract });
    expect(await attempt()).toMatchObject({ ok: false, code: "failed" });
    expect(await attempt()).toMatchObject({ ok: false, code: "failed" });
    expect(await readdir(dir)).toEqual([]);
    expect(await attempt()).toMatchObject({ ok: true, version: "fixture" });
    expect(download).toHaveBeenCalledTimes(3);
    expect(await readFile(join(dir, "bin", "ast-bro"), "utf8")).toBe("program");
  });
});

const git = async (root: string, ...args: string[]) => {
  const child = spawn("/opt/homebrew/bin/git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_EMAIL: "test@example.invalid" } });
  const chunks: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
  if ((await once(child, "close"))[0] !== 0) throw new Error("Команда Git стенда не прошла");
  return Buffer.concat(chunks).toString().trim();
};
describe("снимок Git", () => {
  it("незаконченный снимок целиком пишет заново даже при старом паспорте", async () => {
    const dir = await scratch();
    const repo = join(dir, "repo"), graph = join(dir, "graph");
    await mkdir(repo);
    await git(repo, "init", "-q");
    await writeFile(join(repo, "a.ts"), "export const a = 1;");
    await git(repo, "add", "a.ts");
    await git(repo, "commit", "-qm", "первый");
    const commit = await git(repo, "rev-parse", "HEAD");
    await syncSnapshot(repo, graph, commit, signal());
    await writeFile(join(graph, "snapshot.pending"), "");
    await writeFile(join(graph, "tree", "a.ts"), "порча");
    await syncSnapshot(repo, graph, commit, signal());
    expect(await readFile(join(graph, "tree", "a.ts"), "utf8")).toBe("export const a = 1;");
    await expect(stat(join(graph, "snapshot.pending"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("читает коммит, сохраняет неизменённый файл, учитывает перенос и переименование", async () => {
    const dir = await scratch();
    const root = join(dir, "репо с пробелами");
    const graph = join(dir, "граф");
    await mkdir(root);
    await git(root, "init", "-q");
    await writeFile(join(root, "старый.ts"), "old");
    await writeFile(join(root, "путь\n и пробел.ts"), "first");
    await writeFile(join(root, "stable.ts"), "same");
    await writeFile(join(root, "delete.ts"), "gone");
    await writeFile(join(root, ".env"), "SYNTHETIC");
    await symlink(join(dir, "outside"), join(root, "link"));
    await git(root, "add", ".");
    await git(root, "commit", "-qm", "первый");
    await syncSnapshot(root, graph, await git(root, "rev-parse", "HEAD"), signal());
    const stable = await stat(join(graph, "tree", "stable.ts"));
    await git(root, "mv", "старый.ts", "новый.ts");
    await git(root, "rm", "delete.ts");
    await writeFile(join(root, "путь\n и пробел.ts"), "second");
    await git(root, "add", ".");
    await git(root, "commit", "-qm", "второй");
    await writeFile(join(root, "путь\n и пробел.ts"), "working tree");
    const config = await readFile(join(root, ".git", "config"));
    const status = await git(root, "status", "--porcelain");
    const index = await readFile(join(root, ".git", "index"));
    await syncSnapshot(root, graph, await git(root, "rev-parse", "HEAD"), signal());
    expect((await readdir(join(graph, "tree"))).sort()).toEqual(["stable.ts", "новый.ts", "путь\n и пробел.ts"]);
    expect(await readFile(join(graph, "tree", "путь\n и пробел.ts"), "utf8")).toBe("second");
    expect(await readFile(join(graph, "tree", "новый.ts"), "utf8")).toBe("old");
    expect((await stat(join(graph, "tree", "stable.ts"))).ino).toBe(stable.ino);
    expect(await git(root, "status", "--porcelain")).toBe(status);
    expect(await readFile(join(root, ".git", "index"))).toEqual(index);
    expect(await readFile(join(root, ".git", "config"))).toEqual(config);
  });
});

it.skipIf(process.platform !== "darwin")("блокировка ждёт живой процесс и доступна после его гибели", async () => {
  const root = await scratch();
  const path = join(root, "machine.lock");
  const owner = spawn("/usr/bin/lockf", ["-k", path, "/bin/bash", "-c", "echo ready; exec /bin/sleep 30"], {
    cwd: "/", detached: true, stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" },
  });
  const done = once(owner, "close");
  try {
    expect((await once(owner.stdout!, "data"))[0].toString()).toBe("ready\n");
    await expect(acquireGraphLock(path, AbortSignal.timeout(200))).rejects.toMatchObject({ name: "TimeoutError" });
    if (owner.pid !== undefined) killProcess(-owner.pid);
    await done;
    const unlock = await acquireGraphLock(path, AbortSignal.timeout(1_000));
    await unlock();
    expect((await stat(path)).isFile()).toBe(true);
  } finally { if (owner.pid !== undefined) killProcess(-owner.pid); }
});

describe.skipIf(process.platform !== "darwin")("песочница", () => {
  it.each(["timeout", "abort"] as const)("снимает процесс и его потомка при %s", async mode => {
    const root = await scratch();
    const controller = new AbortController();
    await mkdir(join(root, "out"));
    const work = runSandbox({ root, cwd: root, command: "/bin/bash",
      args: ["-c", 'sleep 30 & printf "%s %s" "$$" "$!" > "$1"; wait', "probe", "out/pids"],
      writable: [join(root, "out")], helpers: ["/bin/sleep"] }, controller.signal, mode === "timeout" ? 800 : 4_000);
    const pids = await vi.waitFor(() => readFile(join(root, "out", "pids"), "utf8"));
    if (mode === "abort") controller.abort();
    expect(await work).toMatchObject({ code: null, timedOut: mode === "timeout", cancelled: mode === "abort" });
    for (const pid of pids.split(" ").map(Number)) {
      expect(pid).toBeGreaterThan(1);
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    }
  });

  it("новый запуск снимает оставшийся процесс из журнала прежнего запуска", async () => {
    const root = await scratch();
    const mark = "graph-restart-fixture";
    const previous = spawn("/bin/bash", ["-c", 'echo ready; sleep 30 & wait', `${RUN_MARK}=${mark}`], {
      detached: true, cwd: root, stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" },
    });
    const pid = previous.pid!;
    const record = runRecord(root, "restart");
    try {
      await once(previous.stdout!, "data");
      await record.write({ mark });
      const result = await runSandbox({
        root, cwd: root, command: "/bin/bash", args: ["-c", "echo replacement"], writable: [], record: "restart",
      }, signal());
      expect(result).toMatchObject({ stdout: "replacement\n", code: 0 });
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await record.read()).toBeUndefined();
    } finally { killProcess(-pid); }
  });
  it("настоящая песочница закрывает чужое чтение, запись и сеть", async () => {
    const dir = await scratch();
    const root = join(dir, "graph");
    const tree = join(root, "tree");
    await mkdir(tree, { recursive: true });
    const outside = join(dir, "private.txt");
    await writeFile(outside, "private fixture");
    await writeFile(join(tree, "code.txt"), "code fixture");
    const program = "/bin/bash";
    let connected = false;
    const server = createServer(socket => { connected = true; socket.end(); }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("Нет порта тестового сервера");
    const result = await runSandbox({
      root, cwd: tree, command: program,
      args: ["-c", 'test "$PATH" = /usr/bin:/bin && test -z "${HTTPS_PROXY-}${https_proxy-}${SSL_CERT_FILE-}" && echo clean-env; cat code.txt; cat "$1" >/dev/null 2>&1 || echo read-denied; touch "$2" >/dev/null 2>&1 || echo write-denied; if [ -e "$1" ]; then echo metadata-visible; fi; /usr/bin/curl -fSs --max-time 2 "$3" >/dev/null 2>&1 || echo network-denied; cat "$4" >/dev/null 2>&1 || echo volume-read-denied', "probe", outside, join(dir, "unexpected"), `http://127.0.0.1:${address.port}/`, "/System/Volumes/Data" + await realpath(outside)],
      writable: [], helpers: ["/bin/cat", "/usr/bin/touch", "/usr/bin/curl"],
    }, signal()).finally(() => server.close());
    expect(connected).toBe(false);
    expect(result).toMatchObject({ code: 0, stdout: "clean-env\ncode fixtureread-denied\nwrite-denied\nnetwork-denied\nvolume-read-denied\n" });
    await expect(stat(join(dir, "unexpected"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
