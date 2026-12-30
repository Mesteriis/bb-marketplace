// T1441-r1: сбор не запирается. Файл, подменённый перед самым открытием, не вешает чтение; ожидающий очереди слышит отмену
// и срок; SIGKILL получает вся группа процесса git.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { closeSync, constants, openSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSandbox, type Sandbox } from "../../../tests/support/p3c-repo-facts.ts";
import { collectRepoFacts, createGitLaunch, type CollectDeps, type GitLaunch } from "./projects-repo-facts-host.ts";

/** Подмены «на место пути перед его открытием»: путь → заранее созданная запись другого вида. */
const swaps = vi.hoisted(() => new Map<string, () => void>());

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const swapped = <Args extends unknown[], Result>(call: (...args: Args) => Result) => (...args: Args): Result => {
    const path = String(args[0]);
    swaps.get(path)?.();
    swaps.delete(path);
    return call(...args);
  };
  return { ...actual, open: swapped(actual.open), readFile: swapped(actual.readFile as never) };
});

let s: Sandbox;
let fifos: string[];
let rescued: boolean;
let rescuer: NodeJS.Timeout;

beforeEach(() => {
  s = createSandbox();
  fifos = [];
  rescued = false;
  // Запасной писатель: зависшее открытие FIFO отпускается, а тест краснеет по признаку `rescued`, не по сроку.
  rescuer = setInterval(() => {
    for (const fifo of fifos) {
      try {
        closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
        rescued = true;
      } catch {
        // читателя нет
      }
    }
  }, 2_000);
});
afterEach(() => {
  clearInterval(rescuer);
  swaps.clear();
  s.close();
});

const collect = (path: string, deps: CollectDeps = {}, signal?: AbortSignal) =>
  collectRepoFacts({ path }, { log: () => undefined, ...(signal === undefined ? {} : { signal }), ...deps });
const pause = (ms: number) => new Promise<"ждёт">((resolve) => setTimeout(() => resolve("ждёт"), ms));
const REFUSED = { ok: false, reason: "repo_layout_not_allowed" };

async function emptyRepo(name: string): Promise<string> {
  const dir = await s.repo(name);
  s.write(join(dir, ".git", "packed-refs"), "# pack-refs with: peeled fully-peeled sorted\n");
  s.configure(dir, "core", "repositoryformatversion = 1");
  s.configure(dir, "extensions", "worktreeConfig = true");
  s.write(join(dir, ".git", "config.worktree"), "[core]\n\tbare = false\n");
  return dir;
}

async function fifoAt(name: string): Promise<string> {
  const fifo = s.path(name);
  await processSdk.experimental_execHostFile("mkfifo", [fifo], { cwd: s.path(), env: {}, encoding: "utf8" });
  return fifo;
}

async function swapForFifo(target: string): Promise<void> {
  const spare = await fifoAt(`spare-${fifos.length}`);
  fifos.push(target);
  swaps.set(target, () => renameSync(spare, target));
}

const READ_FILES = [".git/config", ".git/config.worktree", ".git/HEAD", ".git/packed-refs"];

describe("T1441-r1 (1): тип проверяется по открытому дескриптору", () => {
  it.each(READ_FILES)("FIFO на месте %s перед открытием — отказ сразу, после починки проект отвечает", async (file) => {
    const dir = await emptyRepo("repo");
    const target = join(dir, file);
    const content = s.read(target);
    await swapForFifo(target);
    expect(await collect(dir)).toEqual(REFUSED);
    expect(swaps.has(target)).toBe(false);
    expect(rescued).toBe(false);
    s.remove(target);
    s.write(target, content);
    expect(await collect(dir)).toMatchObject({ ok: true });
  });

  // Цель ссылки такова, что прочитанная по ссылке дала бы другой отказ: различить «не читали» и «прочли и отклонили потом».
  const POISON: Record<string, string> = {
    ".git/config": "[credential]\n\thelper = x\n",
    ".git/config.worktree": "[credential]\n\thelper = x\n",
    ".git/HEAD": "junk\n",
    ".git/packed-refs": "0123456789012345678901234567890123456789 refs/heads/main\n",
  };

  it.each(READ_FILES)("ссылка на месте %s перед открытием — по ней не читают", async (file) => {
    const dir = await emptyRepo("repo");
    const target = join(dir, file);
    s.write(s.path("copy"), POISON[file]!);
    s.link(s.path("copy"), s.path("link"));
    swaps.set(target, () => renameSync(s.path("link"), target));
    expect(await collect(dir)).toEqual(REFUSED);
    expect(swaps.has(target)).toBe(false);
  });

  it("четыре проекта с подменой не мешают пятому и сами отвечают после починки", async () => {
    const broken: { dir: string; target: string; content: string }[] = [];
    for (let i = 0; i < 4; i += 1) {
      const dir = await emptyRepo(`p${i}`);
      const target = join(dir, ".git", "config");
      broken.push({ dir, target, content: s.read(target) });
      await swapForFifo(target);
    }
    const healthy = await emptyRepo("healthy");
    expect(await Promise.all(broken.map(({ dir }) => collect(dir)))).toEqual([REFUSED, REFUSED, REFUSED, REFUSED]);
    expect(await collect(healthy)).toMatchObject({ ok: true });
    expect(rescued).toBe(false);
    for (const { target, content } of broken) {
      s.remove(target);
      s.write(target, content);
    }
    expect((await Promise.all(broken.map(({ dir }) => collect(dir)))).every((answer) => answer.ok)).toBe(true);
  });
});

describe("T1441-r1 (2): ожидание очереди прерывается", () => {
  /** Четыре сбора держат все места, пока тест их не отпустит. */
  async function occupied() {
    const real = createGitLaunch();
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const launch: GitLaunch = async (args, options) => {
      await open;
      return real(args, options);
    };
    let started = 0;
    const holders: ReturnType<typeof collect>[] = [];
    for (let i = 0; i < 4; i += 1) {
      holders.push(collect(await emptyRepo(`h${i}`), { launch: (args, options) => ((started += 1), launch(args, options)) }));
    }
    await vi.waitFor(() => expect(started).toBe(4));
    return { release: async () => (release(), await Promise.all(holders)), fifth: await emptyRepo("fifth") };
  }

  it("отмена ждущего — host_no_answer сразу, место ему не нужно", async () => {
    const { release, fifth } = await occupied();
    const controller = new AbortController();
    const answer = collect(fifth, {}, controller.signal);
    expect(await Promise.race([answer, pause(100)])).toBe("ждёт");
    controller.abort();
    expect(await Promise.race([answer, pause(1_000)])).toEqual({ ok: false, reason: "host_no_answer" });
    expect((await release()).every((held) => held.ok)).toBe(true);
    expect(await collect(fifth)).toMatchObject({ ok: true });
  });

  it("срок ждущего истёк — git_timeout, не дожидаясь места", async () => {
    const { release, fifth } = await occupied();
    const answer = collect(fifth, { limits: { commandMs: 10_000, totalMs: 300 } });
    expect(await Promise.race([answer, pause(2_000)])).toEqual({ ok: false, reason: "git_timeout" });
    expect((await release()).every((held) => held.ok)).toBe(true);
  });
});

describe("T1441-r1 (4): SIGKILL получает вся группа процесса", () => {
  /** Вместо git — оболочка с потомком, унаследовавшим вывод. */
  const withGrandchild = (): GitLaunch => {
    const real = createGitLaunch();
    const script = `sleep 8 & echo $! > '${s.path("grandchild")}'; wait`;
    return (_args, options) => real(["-c", script], { ...options, command: "/bin/sh" });
  };
  const grandchild = () => Number(s.read(s.path("grandchild")));
  const gone = () => vi.waitFor(() => expect(() => process.kill(grandchild(), 0)).toThrow("ESRCH"), { timeout: 2_000 });

  it("предел команды: потомок снят, ответ не ждёт его вывода", async () => {
    const dir = await emptyRepo("repo");
    const started = Date.now();
    expect(await collect(dir, { launch: withGrandchild(), limits: { commandMs: 500, totalMs: 20_000 } })).toEqual({ ok: false, reason: "git_timeout" });
    expect(Date.now() - started).toBeLessThan(4_000);
    await gone();
  });

  it("потомок, ушедший в свою группу и держащий вывод, ответа не задерживает", async () => {
    const dir = await emptyRepo("repo");
    const real = createGitLaunch();
    // `set -m`: фоновая задача получает собственную группу, снятие группы git её не достаёт.
    const script = `set -m; sleep 8 & echo $! > '${s.path("grandchild")}'; wait`;
    const launch: GitLaunch = (_args, options) => real(["-c", script], { ...options, command: "/bin/sh" });
    const started = Date.now();
    try {
      expect(await collect(dir, { launch, limits: { commandMs: 500, totalMs: 20_000 } })).toEqual({ ok: false, reason: "git_timeout" });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(() => process.kill(grandchild(), 0)).not.toThrow();
    } finally {
      process.kill(grandchild(), "SIGKILL");
    }
  });

  it("отмена: потомок снят, ответ не ждёт его вывода", async () => {
    const dir = await emptyRepo("repo");
    const controller = new AbortController();
    const answer = collect(dir, { launch: withGrandchild() }, controller.signal);
    await vi.waitFor(() => expect(s.exists(s.path("grandchild"))).toBe(true), { timeout: 3_000 });
    const cancelled = Date.now();
    controller.abort();
    expect(await answer).toEqual({ ok: false, reason: "host_no_answer" });
    expect(Date.now() - cancelled).toBeLessThan(3_000);
    await gone();
  });
});
