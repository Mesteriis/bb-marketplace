import { spawn } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CommanderError } from "../../core/errors.ts";
import type { ExtensionSource } from "../../core/wire/rpc.ts";

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function diskBytes(root: string, limit: number): number {
  const pending = [root];
  let bytes = 0;
  while (pending.length) {
    const path = pending.pop()!;
    let stat;
    try { stat = lstatSync(path); }
    catch (error) {
      // Git renames pack files while writing them.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    bytes += stat.size;
    if (bytes > limit) return bytes;
    if (stat.isDirectory()) {
      try {
        for (const name of readdirSync(path)) pending.push(join(path, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return bytes;
}

function safeDiagnostic(stderr: string, url: URL): string {
  return stderr.replaceAll(url.href, "[source]").replaceAll(url.host || url.href, "[source]")
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|[^\s@]+@)[^\s'"]+/gi, "[source]")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 400);
}

function runGit(args: string[], options: {
  cwd?: string;
  signal: AbortSignal;
  url: URL;
  watch?: { path: string; bytes: number };
  onOutput?: (chunk: Buffer) => void;
}): Promise<string> {
  const { cwd, signal, url, watch, onOutput } = options;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const detached = watch !== undefined && process.platform !== "win32";
    const child = spawn("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd, detached, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ALLOW_PROTOCOL: "file:http:https:git",
      },
    });
    let failure: unknown;
    let stdout = "";
    let stderr = "";
    function stop(error: unknown) {
      if (failure !== undefined) return;
      failure = error;
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (detached) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          try { child.kill("SIGKILL"); }
          catch { /* Keep the original refusal if the process has already exited. */ }
        }
      }
    }
    const abort = () => stop(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    function checkDisk() {
      if (!watch || failure !== undefined) return;
      try {
        if (diskBytes(watch.path, watch.bytes) > watch.bytes) {
          stop(new CommanderError("limit_exceeded", "Git extension fetch exceeds the temporary storage limit", false, "total_bytes"));
        }
      } catch (error) { stop(error); }
    }
    const patrol = watch ? setInterval(checkDisk, 100) : undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      if (failure !== undefined) return;
      try {
        if (onOutput) onOutput(chunk);
        else if (stdout.length < 8192) stdout += chunk.toString("utf8").slice(0, 8192 - stdout.length);
      } catch (error) { stop(error); }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
    child.once("error", stop);
    child.once("close", (code) => {
      clearInterval(patrol);
      signal.removeEventListener("abort", abort);
      checkDisk();
      if (failure !== undefined) reject(failure);
      else if (code !== 0) {
        const detail = safeDiagnostic(stderr, url);
        reject(new CommanderError("connection_failed", detail ? `Git extension: ${detail}` : "Git extension command failed"));
      } else resolve(stdout.trim());
    });
  });
}

export async function checkoutExtension(
  source: Extract<ExtensionSource, { kind: "git" }>, dest: string, signal: AbortSignal,
  limits: { files: number; bytes: number },
) {
  const url = new URL(source.url);
  if (!["file:", "https:", "http:", "git:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new CommanderError("invalid_path", "Expected a public Git URL or file URL");
  }
  const context = { signal, url };
  const watch = { path: dest, bytes: limits.bytes * 2 };
  const byCommit = COMMIT.test(source.ref);
  let tree = "HEAD";
  if (byCommit) {
    await runGit(["init", "--template=", `--object-format=${source.ref.length === 64 ? "sha256" : "sha1"}`, "--", dest], context);
    await runGit(["fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", "--", url.href, source.ref],
      { ...context, cwd: dest, watch });
    tree = "FETCH_HEAD";
  } else {
    await runGit(["clone", "--template=", "--depth", "1", "--no-checkout", `--branch=${source.ref}`,
      "--no-recurse-submodules", "--", url.href, dest], { ...context, watch });
  }
  const local = { ...context, cwd: dest };
  let count = 0;
  let size = 0;
  let pending = "";
  await runGit(["ls-tree", "-r", "-l", "-z", tree], {
    ...local,
    onOutput(chunk) {
      pending += chunk.toString("latin1");
      let end = pending.indexOf("\0");
      while (end >= 0) {
        const header = /^(\d+) (\w+) [0-9a-f]+\s+(\d+|-)$/.exec(pending.slice(0, end).split("\t", 1)[0]);
        if (!header || header[2] !== "blob") {
          throw new CommanderError("unsupported", "Git extension tree contains a non-file entry", false, "special_file");
        }
        if (++count > limits.files) {
          throw new CommanderError("limit_exceeded", "Git extension tree exceeds the file limit", false, "too_many_entries");
        }
        size += Number(header[3]);
        if (!Number.isSafeInteger(size) || size > limits.bytes) {
          throw new CommanderError("limit_exceeded", "Git extension tree exceeds the byte limit", false, "total_bytes");
        }
        pending = pending.slice(end + 1);
        end = pending.indexOf("\0");
      }
      if (pending.length > 64 * 1024) throw new CommanderError("invalid_path", "Git extension tree path is too long");
    },
  });
  if (pending) throw new CommanderError("invalid_path", "Git extension tree listing is incomplete");
  const head = await runGit(["rev-parse", "--verify", tree], local);
  if (!COMMIT.test(head) || byCommit && head !== source.ref.toLowerCase()) {
    throw new CommanderError("connection_failed", "Git did not resolve the requested commit");
  }
  const branch = !byCommit && (await runGit(["rev-parse", "--symbolic-full-name", "HEAD"], local)).startsWith("refs/heads/");
  await runGit(["checkout", "--detach", head, "--"], local);
  const commit = await runGit(["rev-parse", "--verify", "HEAD"], local);
  if (commit !== head) throw new CommanderError("connection_failed", "Git checked out a different commit");
  const refType = byCommit ? "commit" as const : branch ? "branch" as const : "tag" as const;
  return { ...source, commit, refType, mutable: branch };
}
