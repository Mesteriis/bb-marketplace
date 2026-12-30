// Процессы измерителя получают фиксированные аргументы, ограниченный вывод и явное окружение.
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { lstat, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { withoutGitCredentialHelpers } from "./repo-config-policy.ts";

export type ProcessFailure = "tool_missing" | "timeout" | "deps_missing";
type ProcessResult = { readonly code: number; readonly stdout: string; readonly stderr: string } | { readonly reason: ProcessFailure };

interface ProcessOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly input?: string;
  readonly cache?: string;
  readonly searchPath?: string;
}

const MAX_OUTPUT = 4 * 1024 * 1024;
const MAX_CACHE = 256 * 1024 * 1024;
const CACHE_CHECK_MS = 500;

export function inside(path: string, root: string): boolean {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

async function cacheWithinLimit(cache: string): Promise<boolean> {
  const directories = [cache];
  let bytes = 0;
  let entries = 0;
  while (directories.length > 0) {
    const current = directories.pop()!;
    const items = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const item of items) {
      entries += 1;
      const path = join(current, item.name);
      if (item.isDirectory()) directories.push(path);
      if (item.isFile()) bytes += (await lstat(path).catch(() => undefined))?.size ?? 0;
      if (bytes > MAX_CACHE || entries > 20_000) return false;
    }
  }
  return true;
}

function stopGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Группа уже завершилась.
  }
}

export async function qualityProcess(command: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult> {
  if (options.signal.aborted) return { reason: "timeout" };
  try {
    const result = await capture(command, args, options);
    if (options.cache !== undefined && !(await cacheWithinLimit(options.cache))) return { reason: "deps_missing" };
    return result;
  } catch {
    return { reason: "tool_missing" };
  }
}

function capture(command: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult> {
  const child = experimental_spawnHostProcess(command, args, {
    cwd: options.cwd, env: { ...withoutGitCredentialHelpers(options.env), PATH: options.searchPath ?? dirname(command) },
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"], detached: true,
  });
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let stopped: ProcessFailure | undefined;
    let done = false;
    let monitor: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: ProcessFailure) => {
      if (done || stopped !== undefined) return;
      stopped = reason;
      stopGroup(child.pid);
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const abort = () => stop("timeout");
    const deadline = setTimeout(abort, options.timeoutMs);
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(monitor);
      options.signal.removeEventListener("abort", abort);
      resolve(stopped !== undefined || code === null ? { reason: stopped ?? "tool_missing" } :
        { code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    const take = (chunks: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) stop("deps_missing");
      else chunks.push(chunk);
    };
    const watch = (cache: string) => {
      monitor = setTimeout(async () => {
        if (!(await cacheWithinLimit(cache))) stop("deps_missing");
        if (!done && stopped === undefined) watch(cache);
      }, CACHE_CHECK_MS);
    };
    child.stdout?.on("data", take(out));
    child.stderr?.on("data", take(err));
    child.on("error", () => finish(null));
    child.on("close", finish);
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) abort();
    if (options.cache !== undefined) watch(options.cache);
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}
