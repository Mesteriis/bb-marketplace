import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, realpath, stat, unlink } from "node:fs/promises";
import { join, sep } from "node:path";
import { argvProblem, copyPathProblem, sanitizeTail, setupLimits, type CommandRow, type CopyRow, type SetupConfig, type SetupReport } from "../../core/worktree-setup/model.ts";
import { gitRunner } from "./git-process.ts";
import { listedWorktrees, validateWorktree } from "./local-git.ts";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

/**
 * The only variables a setup command sees: PATH (absolute folders outside the worktree), HOME, LANG, TMPDIR, and a few
 * harmless ones. Nothing else of this process is passed on: no token, credential, agent socket or BB variable.
 */
export function setupEnvironment(base: NodeJS.ProcessEnv, worktree: string): NodeJS.ProcessEnv {
  const path = (base.PATH ?? "").split(":").filter(entry => entry.startsWith("/") && !entry.split("/").includes("..") && !inside(worktree, entry)).join(":");
  const pick = (name: string) => base[name] !== undefined && !/[\0\r\n]/.test(base[name]!) ? {[name]: base[name]} : {};
  return {...(path ? {PATH: path} : {}), ...pick("HOME"), ...pick("LANG"), ...pick("LC_ALL"), ...pick("TMPDIR"), ...pick("TZ"), CI: "1", NO_COLOR: "1"};
}

async function tracked(root: string, path: string) {
  try { return (await gitRunner(root)(["ls-files", "--cached", "-z", "--", path])).text === path + "\0"; } catch { return false; }
}

const bad = (path: string, code: string): CopyRow => ({path, status: "rejected", code});

/** One listed file, from the copy to the new worktree. The row says what happened, never what the file holds. */
async function copyOne(source: string, target: string, path: string, beforeCreate?: (destination: string) => Promise<void> | void, afterCreate?: (destination: string) => Promise<void> | void): Promise<CopyRow> {
  try {
    if (copyPathProblem(path)) return bad(path, "INVALID_PATH");
    const parts = path.split("/");
    let current = source;
    let info;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      try { info = await lstat(current); } catch (error) { return missing(error) ? {path, status: "missing"} : bad(path, "UNREADABLE"); }
      if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) return bad(path, "NOT_REGULAR");
    }
    if (info!.size > setupLimits.fileBytes) return bad(path, "TOO_LARGE");
    if (await tracked(target, path)) return {path, status: "tracked"};
    let destination = target;
    for (const part of parts.slice(0, -1)) {
      destination = join(destination, part);
      const entry = await lstat(destination).catch(error => missing(error) ? null : Promise.reject(error));
      if (entry === null) { await mkdir(destination, {mode: 0o755}); continue; }
      if (!entry.isDirectory()) return bad(path, "DESTINATION_LINK");
    }
    const file = join(destination, parts.at(-1)!);
    if (await lstat(file).then(() => true, error => missing(error) ? false : Promise.reject(error))) return {path, status: "exists"};
    if (await realpath(destination) !== destination) return bad(path, "DESTINATION_LINK");
    const reader = await open(join(source, ...parts), constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    let mode: number;
    try {
      const opened = await reader.stat();
      if (!opened.isFile() || opened.ino !== info!.ino || opened.dev !== info!.dev) return bad(path, "NOT_REGULAR");
      if (opened.size > setupLimits.fileBytes) return bad(path, "TOO_LARGE");
      bytes = await reader.readFile();
      mode = opened.mode & 0o600;
    } finally { await reader.close(); }
    if (bytes.length > setupLimits.fileBytes) return bad(path, "TOO_LARGE");
    await beforeCreate?.(destination);
    let writer;
    try { writer = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EEXIST" ? {path, status: "exists"} : bad(path, "WRITE_FAILED"); }
    const expected = join(target, ...parts);
    // Remove a path only if it is still the very file this call created (same device and inode).
    const removeIfMine = async (where: string, mine: {ino: number; dev: number}) => {
      const there = await lstat(where).catch(() => null);
      if (there && there.isFile() && there.ino === mine.ino && there.dev === mine.dev) await unlink(where).catch(() => undefined);
    };
    let created: {ino: number; dev: number};
    try {
      // A folder on the way may have been swapped for a link after the check above (an agent can work in an existing
      // worktree meanwhile). Before one byte is written, the file at the expected path under the worktree must be the very
      // file this call created (same device and inode, one link) and its real path must be that path. Otherwise nothing
      // is written, and only the file this call created is removed.
      await afterCreate?.(destination);
      created = await writer.stat();
      const there = await lstat(expected).catch(() => null);
      const placed = await realpath(expected).catch(() => null);
      if (!there || !there.isFile() || there.ino !== created.ino || there.dev !== created.dev || there.nlink !== 1 || placed !== expected) {
        await writer.close().catch(() => undefined);
        if (placed !== null) await removeIfMine(placed, created);
        await removeIfMine(expected, created);
        return bad(path, "DESTINATION_LINK");
      }
      await writer.writeFile(bytes);
      await writer.chmod(mode);
    } catch { await writer.close().catch(() => undefined); writer = undefined; await removeIfMine(expected, created!); return bad(path, "WRITE_FAILED"); }
    finally { await writer?.close().catch(() => undefined); }
    return {path, status: "copied", bytes: bytes.length};
  } catch { return bad(path, "COPY_FAILED"); }
}

async function runnable(file: string) {
  try { return (await stat(file)).isFile() && (await access(file, constants.X_OK).then(() => true, () => false)); } catch { return false; }
}

/** The program to run: a path inside the worktree with no link on the way, or a bare name found only in the cleaned PATH. */
async function resolveProgram(name: string, target: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (name.includes("/")) {
    let current = target;
    const parts = (name.startsWith("./") ? name.slice(2) : name).split("/");
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const info = await lstat(current).catch(() => null);
      if (!info || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) return null;
    }
    return await runnable(current) ? current : null;
  }
  for (const folder of (env.PATH ?? "").split(":")) {
    const candidate = join(folder, name);
    if (!(await runnable(candidate))) continue;
    const real = await realpath(candidate).catch(() => null);
    if (real && !inside(target, real)) return candidate;
  }
  return null;
}

function execute(program: string, args: string[], target: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal) {
  return new Promise<{status: CommandRow["status"]; exitCode: number | null; tail: string; truncated: boolean}>(resolve => {
    const started = signal?.aborted;
    if (started) return resolve({status: "cancelled", exitCode: null, tail: "", truncated: false});
    const child = spawn(program, args, {cwd: target, env, shell: false, stdio: ["ignore", "pipe", "pipe"], detached: true});
    let chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const keep = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > setupLimits.tailBytes * 2) {
        const all = Buffer.concat(chunks);
        chunks = [all.subarray(all.length - setupLimits.tailBytes)];
        size = chunks[0]!.length;
        truncated = true;
      }
    };
    child.stdout!.on("data", keep);
    child.stderr!.on("data", keep);
    let reason: "timeout" | "cancelled" | null = null;
    const killGroup = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } };
    const stop = (why: "timeout" | "cancelled") => { reason ??= why; killGroup(); setTimeout(() => finish(null), 1500).unref(); };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const onAbort = () => stop("cancelled");
    signal?.addEventListener("abort", onAbort, {once: true});
    let done = false;
    let code: number | null = null;
    function finish(exit: number | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      killGroup();
      let all = Buffer.concat(chunks);
      if (all.length > setupLimits.tailBytes) { all = all.subarray(all.length - setupLimits.tailBytes); truncated = true; }
      const status: CommandRow["status"] = reason ?? (exit === 0 ? "ok" : "failed");
      resolve({status, exitCode: reason ? null : exit, tail: sanitizeTail(all.toString("utf8")), truncated});
    }
    child.on("error", () => finish(null));
    child.on("exit", exit => { code = exit; setTimeout(() => finish(code), 1000).unref(); });
    child.on("close", exit => finish(exit ?? code));
  });
}

/**
 * The setup of a new linked worktree: the owner's list of files copied from `source`, then the owner's commands run in
 * `target`. Called only with the owner's own setting. Reports statuses, exit codes and the sanitized tail of each command
 * (for the owner); it never reports file content.
 */
export async function runSetup(input: {source: string; target: string; setup: SetupConfig; env?: NodeJS.ProcessEnv; signal?: AbortSignal; totalMs?: number; beforeCreate?: (destination: string) => Promise<void> | void; afterCreate?: (destination: string) => Promise<void> | void}): Promise<SetupReport> {
  const {setup} = input;
  if (!setup.enabled) return {state: "done", copy: [], commands: []};
  if (setup.copy.length > setupLimits.copy || setup.commands.length > setupLimits.commands) throw new Error("INVALID_INPUT");
  const source = await validateWorktree(input.source, input.signal);
  const target = await validateWorktree(input.target, input.signal);
  if (source === target || !(await listedWorktrees(gitRunner(source, input.signal))).some(tree => tree.path === target)) throw new Error("INVALID_WORKTREE");
  const copy: CopyRow[] = [];
  for (const path of setup.copy) copy.push(await copyOne(source, target, path, input.beforeCreate, input.afterCreate));
  const env = setupEnvironment(input.env ?? process.env, target);
  const commands: CommandRow[] = [];
  const deadline = Date.now() + (input.totalMs ?? setupLimits.totalMs);
  let stopped = false;
  for (const [index, item] of setup.commands.entries()) {
    const name = item.argv[0] ?? "";
    const row = (status: CommandRow["status"], extra: Partial<CommandRow> = {}): CommandRow =>
      ({index, name: sanitizeTail(name).slice(0, 200), status, exitCode: null, durationMs: 0, tail: "", truncated: false, ...extra});
    if (stopped) { commands.push(row("skipped")); continue; }
    const started = Date.now();
    const program = argvProblem(item.argv) || (item.timeoutMs !== undefined && !(item.timeoutMs >= setupLimits.minTimeoutMs && item.timeoutMs <= setupLimits.maxTimeoutMs)) ? null : await resolveProgram(name, target, env);
    if (!program) commands.push(row("rejected"));
    else {
      const left = deadline - started;
      const budget = Math.min(item.timeoutMs ?? setupLimits.defaultTimeoutMs, left);
      if (budget <= 0) commands.push(row("timeout"));
      else {
        const result = await execute(program, item.argv.slice(1), target, env, budget, input.signal);
        commands.push(row(result.status, {exitCode: result.exitCode, durationMs: Date.now() - started, tail: result.tail, truncated: result.truncated}));
      }
    }
    const last = commands.at(-1)!;
    if (last.status !== "ok" && (setup.onFailure === "stop" || last.status === "cancelled")) stopped = true;
  }
  return {state: commands.every(row => row.status === "ok") ? "done" : "failed", copy, commands};
}
