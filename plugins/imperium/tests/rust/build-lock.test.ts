// PR-04b (QA T1207): на один ключ идёт не больше одной сборки; гибель владельца блокировки не подвешивает остальных.
// Настоящие процессы, без cargo: проверяется сама блокировка, а не компилятор.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOnce, removeOrphans, sleepSync } from "../support/build-lock.ts";

const child = join(dirname(fileURLToPath(import.meta.url)), "../support/build-lock-child.ts");
// Пределы с запасом под перегруженную машину: запуск процесса node при load 100+ занимает секунды.
const WAIT_MS = 120_000;
const TEST_MS = 180_000;

let dir: string;
let running: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "build-lock-"));
});
afterEach(() => {
  for (const process of running) process.kill("SIGKILL");
  running = [];
  rmSync(dir, { recursive: true, force: true });
});

const journal = (): string[] => (existsSync(join(dir, "journal")) ? readFileSync(join(dir, "journal"), "utf8").trim().split("\n") : []);

const COMPILER = "error[E0308]: подставная ошибка компиляции";

/** `error` — «сборка» падает с этим текстом; `runId` — запуск, которому принадлежит процесс. */
function start(holdMs: number, timeoutMs = WAIT_MS, { runId = "run-1", error = "" } = {}): { process: ChildProcess; done: Promise<{ code: number | null; out: string }> } {
  const spawned = spawn(process.execPath, [child, join(dir, "lock"), join(dir, "result"), join(dir, "journal"), String(holdMs), String(timeoutMs),
    join(dir, "failed"), runId, error]);
  running.push(spawned);
  let out = "";
  spawned.stdout.on("data", (chunk) => (out += String(chunk)));
  spawned.stderr.on("data", (chunk) => (out += String(chunk)));
  return { process: spawned, done: new Promise((resolve) => spawned.on("close", (code) => resolve({ code, out: out.trim() }))) };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("условие не наступило");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("блокировка сборки артефакта", () => {
  it("четыре процесса одновременно: сборка одна, все дожидаются результата", async () => {
    const results = await Promise.all([start(1500), start(1500), start(1500), start(1500)].map((p) => p.done));
    expect(results).toEqual(Array.from({ length: 4 }, () => ({ code: 0, out: "ok" })));
    expect(journal()).toHaveLength(1);
  }, TEST_MS);

  it("владелец убит во время сборки: второй процесс забирает блокировку и собирает сам", async () => {
    const owner = start(600_000);
    await until(() => journal().length === 1);
    const waiter = start(10);
    owner.process.kill("SIGKILL");
    await owner.done;
    expect(await waiter.done).toEqual({ code: 0, out: "ok" });
    expect(journal()).toHaveLength(2);
    expect(existsSync(join(dir, "result"))).toBe(true);
  }, TEST_MS);

  it("владелец жив и не заканчивает: ожидающий падает по пределу с путём блокировки и не собирает", async () => {
    start(600_000);
    await until(() => journal().length === 1);
    const { code, out } = await start(10, 300).done;
    expect(code).toBe(1);
    expect(out).toContain("Не дождались сборки артефакта");
    expect(out).toContain(join(dir, "lock"));
    expect(journal()).toHaveLength(1);
  }, TEST_MS);

  it.each(["", "мусор", "0", "-1"])("файл блокировки с содержимым %j не считается занятым: следующий процесс собирает сразу", async (content) => {
    mkdirSync(join(dir, "lock"));
    writeFileSync(join(dir, "lock", "0"), content);
    expect(await start(10, 3_000).done).toEqual({ code: 0, out: "ok" });
    expect(journal()).toHaveLength(1);
  }, TEST_MS);

  it("ошибка сборки: сборка одна, все ожидающие получают текст компилятора, а не «не дождались»", async () => {
    const failing = { error: COMPILER };
    const results = await Promise.all([1, 2, 3, 4].map(() => start(1500, WAIT_MS, failing).done));
    expect(results).toEqual(Array.from({ length: 4 }, () => ({ code: 1, out: COMPILER })));
    expect(journal()).toHaveLength(1);
  }, TEST_MS);

  it("после ошибки блокировка снята: живой владелец никого не держит", () => {
    const lockDir = join(dir, "lock");
    let built = 0;
    const attempt = (runId: string, build: () => void): void =>
      buildOnce({ lockDir, isDone: () => built > 0, build, timeoutMs: 2_000, pollMs: 20, failure: { file: join(dir, "failed"), run: runId } });
    expect(() => attempt("run-1", () => { throw new Error(COMPILER); })).toThrow(COMPILER);
    expect(readdirSync(lockDir)).toEqual([]);
    sleepSync(5); // неудача осталась в прошлом: новый запуск начал ждать после неё
    attempt("run-2", () => { built += 1; });
    expect(built).toBe(1);
  });

  it("ждущий из другого запуска получает ту же ошибку сразу, без своей сборки", async () => {
    const owner = start(3_000, WAIT_MS, { error: COMPILER });
    await until(() => journal().length === 1);
    const waiter = start(10, WAIT_MS, { runId: "run-2" });
    expect(await waiter.done).toEqual({ code: 1, out: COMPILER });
    expect(await owner.done).toEqual({ code: 1, out: COMPILER });
    expect(journal()).toHaveLength(1);
  }, TEST_MS);

  it("ошибка помнится только внутри запуска: тот же запуск не пересобирает, новый пробует снова и зеленеет", async () => {
    expect(await start(10, WAIT_MS, { error: COMPILER }).done).toEqual({ code: 1, out: COMPILER });
    expect(await start(10).done).toEqual({ code: 1, out: COMPILER });
    expect(journal()).toHaveLength(1);
    expect(await start(10, WAIT_MS, { runId: "run-2" }).done).toEqual({ code: 0, out: "ok" });
    expect(journal()).toHaveLength(2);
  }, TEST_MS);
});

describe("уборка каталогов убитой сборки", () => {
  const KEY = "imperium-core-0123456789abcdef";
  const OLD = new Date(Date.now() - 3_600_000);
  let dead: number;
  beforeEach(async () => {
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => gone.on("close", resolve));
    dead = gone.pid!;
  });
  const plant = (name: string, mtime = OLD): void => {
    mkdirSync(join(dir, name, "target"), { recursive: true });
    utimesSync(join(dir, name), mtime, mtime);
  };

  it("убирает только старые каталоги сборки и подготовки погибшего владельца", () => {
    const orphans = [`${KEY}.build-${dead}-0a1b2c3d`, `${KEY}.stage-${dead}-0a1b2c3d`];
    const kept = [
      KEY, `${KEY}.lock`, `${KEY}.build-${process.pid}-0a1b2c3d`, `${KEY}.stage-${dead}-0a1b2c3`, `${KEY}.build-${dead}-0a1b2c3d.bak`,
      `${KEY}.other-${dead}-0a1b2c3d`, `my-${KEY}.build-${dead}-0a1b2c3d`, `imperium-core-0123.build-${dead}-0a1b2c3d`, `other-0123456789abcdef.build-${dead}-0a1b2c3d`,
    ];
    for (const name of [...orphans, ...kept]) plant(name);
    plant(`${KEY}.build-${dead}-ffffffff`, new Date());
    removeOrphans(dir);
    expect(readdirSync(dir).sort()).toEqual([...kept, `${KEY}.build-${dead}-ffffffff`].sort());
  });

  it("каталога нет — создаётся; вместо каталога файл — предупреждение с путём, запуск не падает", () => {
    removeOrphans(join(dir, "нет", "tmp"));
    expect(existsSync(join(dir, "нет", "tmp"))).toBe(true);
    const file = join(dir, "not-a-directory");
    writeFileSync(file, "файл");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => removeOrphans(file)).not.toThrow();
    expect(warn.mock.calls.flat().join(" ")).toContain(file);
    warn.mockRestore();
  });

  it("не трогает симлинк, файл и чужого владельца", () => {
    plant("target-of-link");
    symlinkSync(join(dir, "target-of-link"), join(dir, `${KEY}.build-${dead}-11111111`));
    writeFileSync(join(dir, `${KEY}.stage-${dead}-22222222`), "файл");
    utimesSync(join(dir, `${KEY}.stage-${dead}-22222222`), OLD, OLD);
    plant(`${KEY}.build-${dead}-33333333`);
    const before = readdirSync(dir).sort();
    removeOrphans(dir, { uid: 999_999 });
    expect(readdirSync(dir).sort()).toEqual(before);
    removeOrphans(dir);
    expect(readdirSync(dir).sort()).toEqual(before.filter((name) => name !== `${KEY}.build-${dead}-33333333`));
    expect(readdirSync(join(dir, "target-of-link"))).toEqual(["target"]);
  });
});
