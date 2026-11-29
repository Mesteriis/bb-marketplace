/**
 * Known limits
 * Node has no openat/renameat2 API. Intermediate components can change between
 * lstat and an operation. Parent, leaf and descriptor checks narrow those windows.
 * Conditional mutations are serialized within this worker. External
 * processes can still change an entry between its final version check and
 * rename, unlink or rmdir.
 * POSIX directory/symlink rename without replacement uses a final absence check
 * followed by rename. That sequence can race with external target creation.
 * Filesystems that reject hard links use the same fallback and report it.
 * BB caps each host RPC at 30 minutes. copyWithin and sha256 may time out
 * for very large files.
 */
import type { ExperimentalHostRpcHandlers } from "@get-bb/plugin-sdk";
import { link, mkdir, opendir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { CommanderError } from "../../../core/errors.ts";
import { type Entry } from "../../../core/model.ts";
import { parsePosix, type ResourcePath } from "../../../core/path.ts";
import { type HostFsContract, type HostFsInput, type HostFsMethod, type HostFsOutput } from "../../../core/wire/host-fs.ts";
import { fsError, hasErrno, linkUnavailable } from "./errors.ts";
import { changed, describe, entryKind, forEachChunk, hashFile, matches, position, requireVersion, verifyVersionHash, withRegularFile,
  type ExpectedVersion } from "./files.ts";
import { validateTargetName, type NamePlatform } from "./names.ts";
import { childPath, decodeName, lstatOrNull, parseWindowsPath, recheckParent, requireDirectory, resolvePath, sameNode } from "./paths.ts";
// S16: the ordinary filesystem routes exclude the editor data on this host.
import { createEditPathPolicy } from "../edit-path-policy.ts";
import { join, parent } from "../../../core/path.ts";
import { WriteSessions, type WriteOptions } from "./writes.ts";
import { ListSessions } from "./list-sessions.ts";

interface Context {
  signal: AbortSignal;
  lifecycle?: { signal: AbortSignal };
  experimental_retainWorker?: () => { dispose(): Promise<void> };
  // S16
  experimental_paths?: { dataDir: string };
  editPaths?: Awaited<ReturnType<typeof createEditPathPolicy>>;
}

type Handler<M extends HostFsMethod> = (input: HostFsInput<M>, context: Context) => Promise<HostFsOutput<M>>;
type Handlers = { [M in HostFsMethod]: Handler<M> };

function indexFromCursor(cursor: string | null, version: string): number {
  if (!cursor) return 0;
  const match = /^(\d+):(\d+:\d+)$/u.exec(cursor);
  if (!match || !Number.isSafeInteger(Number(match[1]))) {
    throw new CommanderError("invalid_path", "Invalid directory cursor");
  }
  if (match[2] !== version) throw changed();
  return Number(match[1]);
}

function versionOf(stats: NonNullable<Awaited<ReturnType<typeof lstatOrNull>>>): string {
  return [stats.dev, stats.ino].join(":");
}

/** Per directory (device and inode): another directory of the same device may differ (ext4 casefold, a mount point). */
const caseByDirectory = new Map<string, boolean>();
const CASE_CACHE_MAX = 1024;
const CASE_PROBE_ENTRIES = 64;

/** Swaps the case of the first letter that has another case; null when the name has none. */
function toggledName(name: string): string | null {
  const toggled = name.replace(/[a-z]/iu, (letter) => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase());
  return toggled === name || name.includes("\uFFFD") ? null : toggled;
}

/**
 * Whether names that differ only in case are different names in this directory: look at one of its own entries and ask
 * whether the case-swapped spelling is the same node. Reads only. null when the directory itself offers no evidence
 * (empty, or no name with a letter to swap): the parent's answer is never borrowed, because a child may be another
 * volume or have another folding setting. Windows is reported case-insensitive.
 */
async function probeCase(
  full: Parameters<typeof lstatOrNull>[0], stats: NonNullable<Awaited<ReturnType<typeof lstatOrNull>>>,
  platform: NamePlatform, signal: AbortSignal,
): Promise<boolean | null> {
  if (platform === "win32") return false;
  const key = `${stats.dev}:${stats.ino}`;
  const known = caseByDirectory.get(key);
  if (known !== undefined) return known;
  let answer: boolean | null = null;
  const directory = await opendir(full);
  try {
    for (let seen = 0; seen < CASE_PROBE_ENTRIES && answer === null; seen++) {
      signal.throwIfAborted();
      const entry = await directory.read();
      if (!entry) break;
      const toggled = toggledName(entry.name);
      if (toggled === null) continue;
      const node = await lstatOrNull(childPath(full, { t: entry.name }));
      if (!node) continue;
      const alias = await lstatOrNull(childPath(full, { t: toggled }));
      answer = !alias || !sameNode(node, alias);
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
  if (answer !== null) {
    if (caseByDirectory.size >= CASE_CACHE_MAX) caseByDirectory.clear();
    caseByDirectory.set(key, answer);
  }
  return answer;
}

export function createHostFs(options: WriteOptions & { platform?: NamePlatform } = {}) {
  const platform = options.platform ?? (process.platform === "win32" ? "win32" : "posix");
  const writes = new WriteSessions(platform, options);
  const listings = new ListSessions();
  // BB can replace the copy reply with AbortError. Keep recent proofs in this worker.
  const cancelledCopies = new Set<string>();
  const runningCopies = new Set<string>();
  const shutdown = new AbortController();
  const pending = new Set<Promise<unknown>>();
  let lifecycle: AbortSignal | undefined;
  let disposing: Promise<void> | undefined;

  function dispose(): Promise<void> {
    if (disposing) return disposing;
    shutdown.abort();
    lifecycle?.removeEventListener("abort", onShutdown);
    disposing = (async () => {
      await Promise.allSettled(pending);
      await listings.closeAll();
      await writes.dispose().catch((error) => { throw fsError(error); });
    })();
    return disposing;
  }

  function onShutdown(): void {
    void dispose().catch(() => {});
  }

  function handle<M extends HostFsMethod>(fn: Handler<M>, cleanup = false, checkPaths = true): Handler<M> {
    return (input, context) => {
      if (!lifecycle && context.lifecycle) {
        lifecycle = context.lifecycle.signal;
        lifecycle.addEventListener("abort", onShutdown, { once: true });
        if (lifecycle.aborted) onShutdown();
      }
      const signal = AbortSignal.any([context.signal, shutdown.signal]);
      const task = (async () => {
        try {
          if (!cleanup) signal.throwIfAborted();
          // S16: BB supplies the private root via host context only.
          const editPaths = checkPaths && context.experimental_paths?.dataDir
            ? await createEditPathPolicy(context.experimental_paths.dataDir, platform, signal) : undefined;
          return await fn(input, {
            signal, editPaths,
            experimental_retainWorker: context.experimental_retainWorker?.bind(context),
          });
        } catch (error) {
          throw fsError(error, signal);
        }
      })();
      pending.add(task);
      void task.then(() => pending.delete(task), () => pending.delete(task));
      return task;
    };
  }

  async function resolveVersionedPath(
    path: ResourcePath, expect: ExpectedVersion, options: Parameters<typeof resolvePath>[2],
  ) {
    try {
      return await resolvePath(path, platform, options);
    } catch (error) {
      if (expect && expect !== "absent" && hasErrno(error, "ENOENT")) throw changed();
      throw error;
    }
  }

  const handlers: Handlers = {
    list: handle<"list">(async ({ path, cursor, limit }, { signal, editPaths }) => {
      await editPaths?.check(path);
      const { full, stats } = await resolvePath(path, platform);
      if (!stats) {
        if (cursor !== null) throw changed();
        throw new CommanderError("not_found", "Directory does not exist");
      }
      requireDirectory(stats);
      const version = versionOf(stats);
      const start = indexFromCursor(cursor, version);
      const entries: Entry[] = [];
      let seen = 0;
      let responseBytes = 0;
      let more = false;
      // A page that stopped at its limit leaves its handle for the next page (see ListSessions).
      const resumed = start > 0 ? listings.take(ListSessions.key(full, start, version)) : undefined;
      // Node accepts buffer encoding at runtime for byte-exact dirent names.
      const directory = resumed?.dir ?? await opendir(full, { encoding: "buffer" as BufferEncoding });
      let carry = resumed?.carry ?? null;
      if (resumed) seen = start;
      let keep = false;
      try {
        while (true) {
          signal.throwIfAborted();
          let rawName: Buffer;
          if (carry) {
            rawName = carry;
            carry = null;
          } else {
            const item = await directory.read();
            if (!item) break;
            // Node returns Buffer names with encoding=buffer, despite its Dirent declaration.
            rawName = Buffer.from(item.name);
          }
          if (!editPaths && seen++ < start) continue;
          const name = decodeName(rawName);
          const child = childPath(full, name);
          const childStats = await lstatOrNull(child);
          if (!childStats) throw changed();
          // S16: omit private entries before counting the cursor or page limit.
          if (editPaths && (await editPaths.hidden(child, childStats) || seen++ < start)) continue;
          if (entries.length === limit) {
            more = true;
            carry = rawName;
            break;
          }
          const entry = await describe(child, name, childStats);
          responseBytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
          // Leave space for the cursor and RPC envelope under BB's 8 MiB limit.
          if (responseBytes > 7 * 1024 * 1024) {
            more = true;
            carry = rawName;
            break;
          }
          entries.push(entry);
        }
        const current = await lstatOrNull(full);
        if (!current || versionOf(current) !== version) throw changed();
        if (more) {
          listings.put(ListSessions.key(full, start + entries.length, version), { dir: directory, carry });
          keep = true;
        }
      } finally {
        if (!keep) await directory.close();
      }
      return { entries, cursor: more ? (start + entries.length) + ":" + version : null };
    }),
    stat: handle<"stat">(async ({ path }, { editPaths }) => {
      await editPaths?.check(path);
      const resolved = await resolvePath(path, platform).catch((error) => {
        if (hasErrno(error, "ENOENT")) return null;
        throw error;
      });
      if (resolved?.stats && await editPaths?.hidden(resolved.full, resolved.stats)) {
        throw new CommanderError("permission_denied", "Path is outside the agent's grant");
      }
      return resolved?.stats ? describe(resolved.full, path.segments.at(-1) ?? { t: "root" }, resolved.stats) : null;
    }),
    read: handle<"read">(async ({ path, offset, length, expect }, { signal, editPaths }) => {
      await editPaths?.check(path);
      const { full, stats } = await resolvePath(path, platform);
      return withRegularFile(full, stats, signal, async (file, opened) => {
        if (await editPaths?.hidden(full, opened)) throw new CommanderError("permission_denied", "Path is outside the agent's grant");
        if (expect && !matches(opened, expect)) throw changed();
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await file.read(buffer, 0, length, position(offset));
        return { b64: buffer.subarray(0, bytesRead).toString("base64") };
      });
    }),
    writeOpen: handle<"writeOpen">(async ({ target, tempName, mtimeNs }, { signal, experimental_retainWorker, editPaths }) => {
      await editPaths?.check(target);
      const directory = parent(target);
      if (directory) await editPaths?.check(join(directory, tempName));
      return writes.open(target, tempName, signal, experimental_retainWorker, mtimeNs ?? null);
    }),
    writeChunk: handle<"writeChunk">(async ({ session, offset, b64 }, { signal }) => {
      await writes.write(session, position(offset), Buffer.from(b64, "base64"), signal);
      return {};
    }, false, false),
    writeCommit: handle<"writeCommit">(({ session, replace, expectTarget }, { signal }) =>
      writes.commit(session, replace, expectTarget, signal), false, false),
    writeAbort: handle<"writeAbort">(({ session }) => writes.abort(session), true, false),
    mkdir: handle<"mkdir">(({ path }, { signal, editPaths }) => writes.publish(async () => {
      await editPaths?.check(path);
      const target = await resolvePath(path, platform, { target: true });
      await recheckParent(target);
      signal.throwIfAborted();
      await mkdir(target.full);
      return {};
    })),
    rename: handle<"rename">(async ({ from, to, replace, expectTarget }, { signal, editPaths }) => {
      await editPaths?.check(from, true);
      await editPaths?.check(to, true);
      const name = to.segments.at(-1);
      if (name) validateTargetName(name, platform);
      // Inspect the leaf with lstat so a newly occupied target reports a version mismatch.
      const resolveTarget = () => resolveVersionedPath(to, expectTarget, { mutable: true });
      const hashed = await verifyVersionHash(resolveTarget, expectTarget, signal, options.hashTarget);
      const noReplace = !replace || expectTarget === "absent";

      return writes.publish(async () => {
        const source = await resolvePath(from, platform, { mutable: true });
        const target = await resolveTarget();
        if (!source.stats) throw new CommanderError("not_found", "Source does not exist");

        const checkTarget = async () => {
          const current = await lstatOrNull(target.full);
          requireVersion(current, expectTarget, hashed);
          if (current?.isSymbolicLink()) throw new CommanderError("permission_denied", "Symbolic link at target");
          if (noReplace && current) throw new CommanderError("already_exists", "Target exists");
        };

        if (noReplace && source.stats.isFile()) {
          await recheckParent(source);
          await recheckParent(target);
          await checkTarget();
          signal.throwIfAborted();
          let linked = false;
          try {
            await (options.link ?? link)(source.full, target.full);
            linked = true;
          } catch (error) {
            if (expectTarget === "absent" && hasErrno(error, "EEXIST")) throw changed();
            if (!linkUnavailable(error)) throw error;
          }
          if (linked) {
            try {
              await recheckParent(source);
              await recheckParent(target);
              const bound = await lstatOrNull(target.full);
              const current = await lstatOrNull(source.full);
              if (!bound || !current || !sameNode(bound, source.stats) || !sameNode(current, bound)) throw changed();
              await (options.unlink ?? unlink)(source.full);
            } catch {
              throw new CommanderError("outcome_unknown", "Rename could not confirm removal of the original source");
            }
            return {};
          }
        }

        // Recheck after a failed link. The rename syscall itself has no no-clobber flag on this API.
        await recheckParent(source);
        await recheckParent(target);
        const current = await lstatOrNull(source.full);
        if (!current || !sameNode(current, source.stats)) throw changed();
        await checkTarget();
        signal.throwIfAborted();
        await rename(source.full, target.full);
        return noReplace ? { atomicNoReplace: false as const } : {};
      });
    }),
    remove: handle<"remove">(async ({ path, kind, expect }, { signal, editPaths }) => {
      await editPaths?.check(path, true);
      const resolveEntry = () => resolveVersionedPath(path, expect, { mutable: true });
      const hashed = await verifyVersionHash(resolveEntry, expect, signal, options.hashTarget);
      return writes.publish(async () => {
        const resolved = await resolveEntry();
        const { full, stats } = resolved;
        await recheckParent(resolved);
        const current = await lstatOrNull(full);
        requireVersion(current, expect, hashed);
        if (current && (!stats || !sameNode(current, stats) || entryKind(current) !== kind)) throw changed();
        signal.throwIfAborted();
        if (kind === "dir") {
          // Task 3c: rmdir refuses a directory that holds anything, atomically (POSIX allows EEXIST for it as well).
          await rmdir(full).catch((error: unknown) => {
            if (hasErrno(error, "ENOTEMPTY") || hasErrno(error, "EEXIST")) {
              throw new CommanderError("is_a_directory", "Directory is not empty", false, "not_empty");
            }
            throw error;
          });
        } else await unlink(full);
        return {};
      });
    }),
    copyWithin: handle<"copyWithin">(async ({ from, to, replace, expectTarget, operationId }, { signal, editPaths }) => {
      await editPaths?.check(from);
      await editPaths?.check(to);
      const source = await resolvePath(from, platform);
      return withRegularFile(source.full, source.stats, signal, async (file, opened) => {
        if (await editPaths?.hidden(source.full, opened)) throw new CommanderError("permission_denied", "Path is outside the agent's grant");
        const { session, tempName } = await writes.open(to, undefined, signal).catch((error) => {
          if (signal.aborted) throw new CommanderError("outcome_unknown", "Copy staging could not be confirmed");
          throw error;
        });
        try {
          await forEachChunk(file, signal, (chunk, offset) => writes.write(session, offset, chunk, signal));
          if (!matches(await file.stat({ bigint: true }), {
            size: opened.size.toString(), mtimeNs: opened.mtimeNs.toString(),
          })) throw changed();
          return await writes.commit(session, replace, expectTarget, signal);
        } catch (error) {
          const cleanup = await writes.abort(session);
          if (cleanup.orphanedTempPath) {
            throw new CommanderError("outcome_unknown", "Copy staging cleanup could not be confirmed");
          }
          if (signal.aborted || fsError(error).code === "cancelled") {
            const absent = await resolvePath(to, platform).then(async (target) => {
              if (target.stats || !target.parent) return false;
              const staging = await lstatOrNull(childPath(target.parent, tempName));
              await recheckParent(target);
              return staging === null;
            }).catch(() => false);
            if (!absent) throw new CommanderError("outcome_unknown", "Copy destination or staging could not be confirmed absent");
            if (operationId) {
              cancelledCopies.add(operationId);
              if (cancelledCopies.size > 128) cancelledCopies.delete(cancelledCopies.values().next().value!);
            }
            throw new CommanderError("cancelled", "Copy cancelled; destination and staging file are absent");
          }
          throw error;
        }
      });
    }),
    copyCancelled: handle<"copyCancelled">(async ({ operationId }) => ({
      status: cancelledCopies.delete(operationId) ? "confirmed" : runningCopies.has(operationId) ? "pending" : "missing",
    }), false, false),
    sha256: handle<"sha256">(async ({ path }, { signal, editPaths }) => {
      await editPaths?.check(path);
      const { full, stats } = await resolvePath(path, platform);
      return { hex: await withRegularFile(full, stats, signal, async (file, opened) => {
        if (await editPaths?.hidden(full, opened)) throw new CommanderError("permission_denied", "Path is outside the agent's grant");
        return hashFile(file, signal);
      }) };
    }),
    caseAt: handle<"caseAt">(async ({ path }, { signal }) => {
      const { full, stats } = await resolvePath(path, platform);
      if (!stats) throw new CommanderError("not_found", "Directory does not exist");
      requireDirectory(stats);
      return { caseSensitive: await probeCase(full, stats, platform, signal) };
    }),
    home: handle<"home">(async (_input, { signal }) => {
      const home = await realpath(homedir()).catch((error) => {
        throw new CommanderError(fsError(error).code, "Could not resolve the host home directory");
      });
      const path = platform === "win32" ? parseWindowsPath(home) : parsePosix(home);
      const { full, stats } = await resolvePath(path, platform);
      if (!stats) throw new CommanderError("not_found", "Host home directory does not exist");
      requireDirectory(stats);
      // The endpoint-wide flag is only the home volume's; the planner asks about the directories it works in (caseAt).
      // A home that cannot be classified is reported as case-insensitive, the safe assumption.
      return { path, caseSensitive: (await probeCase(full, stats, platform, signal)) === true };
    }),
  };

  function rpcHandler<I, O>(fn: (input: I, context: Context) => Promise<O>) {
    return async (input: I, context: Context): Promise<O> => {
      try {
        return await fn(input, context);
      } catch (error) {
        // The host worker transports the message of a plain Error.
        throw new Error(JSON.stringify(fsError(error).toShape()));
      }
    };
  }

  const copyWithinRpc = rpcHandler(handlers.copyWithin);
  const rpcHandlers: ExperimentalHostRpcHandlers<typeof HostFsContract> = {
    list: rpcHandler(handlers.list),
    stat: rpcHandler(handlers.stat),
    read: rpcHandler(handlers.read),
    writeOpen: rpcHandler(handlers.writeOpen),
    writeChunk: rpcHandler(handlers.writeChunk),
    writeCommit: rpcHandler(handlers.writeCommit),
    writeAbort: rpcHandler(handlers.writeAbort),
    mkdir: rpcHandler(handlers.mkdir),
    rename: rpcHandler(handlers.rename),
    remove: rpcHandler(handlers.remove),
    async copyWithin(input, context) {
      const { operationId } = input;
      if (!operationId) return copyWithinRpc(input, context);
      cancelledCopies.delete(operationId);
      runningCopies.add(operationId);
      try {
        return await copyWithinRpc(input, context);
      } catch (error) {
        if (cancelledCopies.has(operationId)) throw new Error(JSON.stringify({ copyCancelled: operationId }));
        throw error;
      } finally {
        runningCopies.delete(operationId);
      }
    },
    copyCancelled: rpcHandler(handlers.copyCancelled),
    sha256: rpcHandler(handlers.sha256),
    caseAt: rpcHandler(handlers.caseAt),
    home: rpcHandler(handlers.home),
  };

  return { handlers, rpcHandlers, dispose };
}
