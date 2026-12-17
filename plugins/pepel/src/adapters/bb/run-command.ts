/**
 * Running other programs (`bb`, `docker`, `pepel`) from the plugin server.
 * Always an argument vector, never a shell.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunCommand = (
  file: string,
  args: readonly string[],
  options?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<RunResult>;

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * A runner with a fixed environment. A program that exits non-zero resolves
 * with its code; one that cannot be started, times out or is aborted rejects.
 */
export function createSystemRun(env: NodeJS.ProcessEnv): RunCommand {
  return (file, args, options = {}) =>
    new Promise((resolve, reject) => {
      execFile(
        file,
        [...args],
        { env, timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal: options.signal, maxBuffer: MAX_OUTPUT_BYTES },
        (error, stdout, stderr) => {
          if (error === null) return resolve({ code: 0, stdout, stderr });
          if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
          reject(error);
        },
      );
    });
}

/**
 * The plugin server is started by the BB app, so its PATH may lack `bb`.
 * `BB_CLI` wins, then the usual install paths.
 */
export function resolveBb(
  env: NodeJS.ProcessEnv,
  home: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const candidates = [
    env.BB_CLI,
    join(home, "Library/Application Support/Makosh BB Backend/runtime/node_modules/bb-app/host-daemon/dist/bb"),
    "/opt/homebrew/bin/bb",
    "/usr/local/bin/bb",
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== "" && exists(candidate)) return candidate;
  }
  return "bb";
}

/** Environment that points every `bb` call at the server this plugin runs in, and at no thread. */
export function bbEnv(base: NodeJS.ProcessEnv, server: { url: string; dataDir: string }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, BB_SERVER_URL: server.url, BB_DATA_DIR: server.dataDir };
  delete env.BB_THREAD_ID;
  delete env.BB_ENVIRONMENT_ID;
  delete env.BB_PROJECT_ID;
  return env;
}

/**
 * A command-line tool the user installed (`docker`, `pepel`): the usual
 * install directories first, since the plugin server's PATH is the app's and
 * may lack them, then the bare name for PATH.
 */
export function resolveTool(name: string, home: string, exists: (path: string) => boolean = existsSync): string {
  const candidates = [
    join("/opt/homebrew/bin", name),
    join("/usr/local/bin", name),
    join(home, ".docker/bin", name),
    join(home, ".local/bin", name),
  ];
  return candidates.find((candidate) => exists(candidate)) ?? name;
}
