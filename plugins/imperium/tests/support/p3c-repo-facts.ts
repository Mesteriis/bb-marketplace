// Помощник тестов P3C-09: репозитории теста, программа-свидетель и двойник SDK. Репозитории создаются только во временном
// каталоге теста; настройки пользователя и системы не читаются, сеть не нужна. Git запускается модулем SDK, как в адаптере.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { RepoFactsBb } from "../../src/adapters/bb/projects-repo-facts.ts";
import type { RepoFactsSource } from "../../src/core/application/projects/repo-facts.ts";

export interface Sandbox {
  readonly root: string;
  /** Окружение git теста: ничего из настроек пользователя и системы. */
  readonly env: Record<string, string>;
  git(cwd: string, ...args: string[]): Promise<string>;
  /** Запуск с кодом выхода, без отказа: для контролей, где команда вправе упасть. */
  run(cwd: string, args: readonly string[], env?: Record<string, string | undefined>, input?: string): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Заставляет граф коммитов записать `parent` родителем `child`: объекты не меняются, меняется только файл графа. */
  poisonGraph(dir: string, child: string, parent: string): Promise<void>;
  repo(name: string, format?: "sha1" | "sha256"): Promise<string>;
  commit(dir: string, message: string): Promise<string>;
  /** Дописывает строки в `.git/config` как есть: так задаётся любой ключ. */
  configure(dir: string, section: string, ...lines: string[]): void;
  write(path: string, content: string, mode?: number): void;
  read(path: string): string;
  exists(path: string): boolean;
  link(target: string, path: string): void;
  remove(path: string): void;
  path(...parts: string[]): string;
  /** Программа, оставляющая след при запуске. */
  witness(name: string): { readonly script: string; ran(): boolean };
  close(): void;
}

export function createSandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p3c-")));
  const env: Record<string, string> = {
    // Временные файлы git (внешнее сравнение) — тоже внутри каталога теста.
    PATH: process.env.PATH ?? "/usr/bin:/bin", TMPDIR: root, HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Тест", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Тест",
    GIT_COMMITTER_EMAIL: "test@example.invalid", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C",
  };
  const run: Sandbox["run"] = async (cwd, args, over = {}, input = "") => {
    const merged = Object.fromEntries(Object.entries({ ...env, ...over }).filter(([, value]) => value !== undefined)) as Record<string, string>;
    try {
      const started = processSdk.experimental_execHostFile("git", args, { cwd, env: merged, encoding: "utf8", timeout: 10_000 });
      // Вход закрывается всегда: команды вроде `credential fill` иначе ждут его до предела.
      // Команда могла уже завершиться, не читая входа: такая ошибка записи исхода команды не меняет.
      started.child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") throw error;
      });
      started.child.stdin?.end(input);
      const { stdout, stderr } = await started;
      return { code: 0, stdout, stderr };
    } catch (error) {
      const { code, stdout, stderr } = error as { code?: unknown; stdout?: string; stderr?: string };
      return { code: typeof code === "number" ? code : -1, stdout: stdout ?? "", stderr: stderr ?? "" };
    }
  };
  const git: Sandbox["git"] = async (cwd, ...args) => {
    const result = await run(cwd, args);
    if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write: Sandbox["write"] = (path, content, mode) => {
    writeFileSync(path, content);
    if (mode !== undefined) chmodSync(path, mode);
  };
  const poisonGraph: Sandbox["poisonGraph"] = async (dir, child, parent) => {
    await git(dir, "branch", "-f", "poison", parent);
    await git(dir, "-c", "commitGraph.generationVersion=1", "commit-graph", "write", "--reachable");
    const file = join(dir, ".git", "objects", "info", "commit-graph");
    chmodSync(file, 0o644);
    writeFileSync(file, reparented(readFileSync(file), child, parent));
  };
  let n = 0;
  return {
    root, env, run, git, write, poisonGraph,
    async repo(name, format = "sha1") {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      await git(dir, "init", "-q", "-b", "main", `--object-format=${format}`);
      return dir;
    },
    async commit(dir, message) {
      writeFileSync(join(dir, `f${++n}.txt`), `${message}\n`);
      await git(dir, "add", "-A");
      await git(dir, "commit", "-q", "-m", message);
      return git(dir, "rev-parse", "HEAD");
    },
    configure: (dir, section, ...lines) => appendFileSync(join(dir, ".git", "config"), `[${section}]\n${lines.map((l) => `\t${l}\n`).join("")}`),
    read: (path) => readFileSync(path, "utf8"),
    exists: (path) => existsSync(path),
    link: (target, path) => symlinkSync(target, path),
    remove: (path) => rmSync(path, { recursive: true, force: true }),
    path: (...parts) => join(root, ...parts),
    witness(name) {
      const script = join(root, `${name}.sh`);
      const mark = join(root, `${name}.ran`);
      write(script, `#!/bin/sh\n: > "${mark}"\n`, 0o755);
      return { script, ran: () => existsSync(mark) };
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

// Формат commit-graph (sha1): заголовок 8 байт, таблица частей по 12 байт, части `OIDL` и `CDAT`, в конце SHA-1 всего.
function reparented(source: Buffer, child: string, parent: string): Buffer {
  const file = Buffer.from(source);
  const chunk = new Map<string, number>();
  for (let i = 0; i <= (file[6] as number); i++) {
    const at = 8 + i * 12;
    chunk.set(file.toString("latin1", at, at + 4), Number(file.readBigUInt64BE(at + 4)));
  }
  const ids = chunk.get("OIDL") as number;
  const data = chunk.get("CDAT") as number;
  const position = (id: string): number => {
    for (let i = 0; ids + i * 20 < data; i++) if (file.toString("hex", ids + i * 20, ids + i * 20 + 20) === id) return i;
    throw new Error(`коммита ${id} нет в графе`);
  };
  file.writeUInt32BE(position(parent), data + position(child) * 36 + 20);
  const body = file.subarray(0, file.length - 20);
  return Buffer.concat([body, createHash("sha1").update(body).digest()]);
}

export const OWN_HOST = "host-own";

/** Двойник `bb` для композиции: проект BB с одним локальным источником, host отвечает фактами подставного источника. */
export function bbOfSource(source: RepoFactsSource, nodeId: string): RepoFactsBb {
  const project = (id: string) => ({ id, name: id, sources: [{ id: `src-${id}`, type: "local_path", hostId: OWN_HOST, path: `/srv/${id}`, isDefault: true }] });
  return {
    sdk: {
      projects: {
        get: async ({ projectId }: { projectId: string }) => project(projectId) as never,
        list: async () => [] as never,
      },
      hosts: { list: async () => [{ id: OWN_HOST }] as never },
    },
    hosts: {
      experimental_client: () => ({
        call: async (_name: string, input: { path: string; anchorCommit?: string; checkTree?: boolean }) => {
          const request = { nodeId, bbProjectId: input.path.slice("/srv/".length), ...(input.anchorCommit === undefined ? {} : { anchorCommit: input.anchorCommit }) };
          const answer = await source.collect(request);
          if (answer === undefined) throw new Error("host не ответил");
          if ("refused" in answer) return { ok: false, reason: answer.refused, ...(answer.setting === undefined ? {} : { setting: answer.setting }) };
          const { objectFormat, headCommit, roots, incomplete, sourceRef, anchor } = answer;
          return { ok: true, objectFormat, headCommit: headCommit ?? null, roots, incomplete, sourceRef, ...(input.checkTree ? { emptyTree: headCommit === undefined } : {}), ...(anchor === undefined ? {} : { anchor }) };
        },
      }),
    } as never,
  };
}
