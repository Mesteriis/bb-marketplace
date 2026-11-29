import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { CommanderError, type ErrorCode } from "../../../src/core/errors.ts";
import type { Capability, Endpoint, Entry, Fingerprint } from "../../../src/core/model.ts";
import { parent, type ResourcePath } from "../../../src/core/path.ts";
import type { FileProvider, ListPage, WriteSession } from "../../../src/core/provider.ts";
import { StandRpcError, type Ref, type StandRpc } from "./rpc.ts";

/**
 * A FileProvider whose every call is an owner RPC of the Commander on a live stand (S26): the second BB host is reached
 * only through the Commander of the stand, never directly. What a plan decides for the owner (conflicts, the order of
 * removal, the temp name) is the stand's behaviour; what cannot be expressed through a plan is reported by the test as
 * `unreachable` and stays covered by the provider's own run on real files.
 *
 * A write is staged as a file in `stageDir` on the Mac host (the test process runs on the Mac), then published by a copy plan
 * from the Mac endpoint to the target endpoint.
 */
export function createRpcProvider(options: {
  endpoint: Endpoint; stageEndpoint: string; stageDir: string; rpc: StandRpc; capabilities: readonly Capability[];
}) {
  const { endpoint, rpc } = options;
  const at = (path: ResourcePath): Ref => ({ endpoint: endpoint.id, path: path as Ref["path"] });
  const lastName = (path: ResourcePath) => path.segments.at(-1)!;
  const dirOf = (path: ResourcePath) => {
    const directory = parent(path);
    if (!directory) throw new CommanderError("permission_denied", "Cannot modify a filesystem root");
    return directory;
  };
  const guard = (signal: AbortSignal) => {
    if (signal.aborted) throw new CommanderError("cancelled", "Call cancelled before dispatch");
  };

  function translate(error: unknown): never {
    if (error instanceof StandRpcError) {
      // The Commander puts its own error shape into the message of the reply; the reply's `code` is only the HTTP class.
      try {
        const shape = JSON.parse(error.raw);
        if (typeof shape?.code === "string") throw new CommanderError(shape.code as ErrorCode, String(shape.message), shape.retryable === true, shape.reason);
      } catch (parsed) {
        if (parsed instanceof CommanderError) throw parsed;
      }
      throw new CommanderError(error.code as ErrorCode, error.message);
    }
    throw error;
  }
  async function call<T>(method: string, input: unknown, signal: AbortSignal): Promise<T> {
    guard(signal);
    try {
      return await rpc.rpc<T>(method, input, signal);
    } catch (error) {
      return translate(error);
    }
  }

  /** Runs a plan; a conflict the plan raises is answered by cancelling (nothing is overwritten) and refused as already_exists. */
  async function runPlan(input: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    guard(signal);
    let job: any;
    try {
      job = await rpc.run(input);
    } catch (error) {
      return translate(error);
    }
    if (job.state === "completed") return;
    if (job.state === "awaiting_decision") {
      await rpc.rpc("job_cancel", { jobId: job.id }).catch(() => undefined);
      throw new CommanderError("already_exists", "The target exists");
    }
    const shape = job.error ?? job.items?.find((item: any) => item.error)?.error;
    throw new CommanderError((shape?.code ?? "internal") as ErrorCode, String(shape?.message ?? `job ${job.state}`));
  }

  const staged = new Set<string>();
  const provider = {
    endpoint,
    capabilities: new Set(options.capabilities) as ReadonlySet<Capability>,
    writeKind: "direct" as const,
    list: (path, opts, signal) => call<ListPage>("dir_list", { ref: at(path), cursor: opts.cursor, limit: opts.limit }, signal),
    stat: (path, signal) => call<Entry | null>("entry_stat", { ref: at(path) }, signal),
    async read(path, offset, length, expect, signal) {
      const reply = await call<any>("file_read", {
        ref: at(path), offset: String(offset), length, mode: "text",
        ...(expect ? { expect: { size: expect.size, mtimeNs: expect.mtimeNs, ...(expect.version !== undefined ? { version: expect.version } : {}) } } : {}),
      }, signal);
      if (reply.view.kind !== "text") throw new CommanderError("unsupported", "The stand reads text only");
      return new TextEncoder().encode(reply.view.text);
    },
    async openWrite(target, _opts, signal): Promise<WriteSession> {
      guard(signal);
      // A copy plan keeps the source's name, so the staged file carries the target's name inside a directory of its own.
      const name = lastName(target);
      if (!("t" in name)) throw new CommanderError("unsupported", "The stand stages names that are text only");
      const directory = joinPath(options.stageDir, "stage", randomUUID());
      const file = joinPath(directory, name.t);
      await mkdir(directory, { recursive: true });
      staged.add(directory);
      const chunks: Buffer[] = [];
      return {
        kind: "direct",
        uploadId: null,
        async write(_offset, bytes) { chunks.push(Buffer.from(bytes)); },
        async commit(opts, commitSignal): Promise<Fingerprint> {
          await writeFile(file, Buffer.concat(chunks));
          try {
            await runPlan({
              kind: "copy", sources: [{ endpoint: options.stageEndpoint, path: pathOfAbsolute(file) }],
              targetDir: at(dirOf(target)), conflictPolicy: opts.replace ? "overwrite" : "ask",
            }, commitSignal);
          } finally {
            await rm(directory, { recursive: true, force: true });
            staged.delete(directory);
          }
          const entry = await provider.stat(target, commitSignal);
          if (!entry) throw new CommanderError("outcome_unknown", "The target is missing after the copy completed");
          return { size: entry.size, mtimeNs: entry.mtimeNs!, ...(entry.version !== undefined ? { version: entry.version } : {}) };
        },
        async abort() {
          await rm(directory, { recursive: true, force: true });
          staged.delete(directory);
        },
      };
    },
    mkdir: (path, signal) => runPlan({ kind: "mkdir", targetDir: at(dirOf(path)), newName: lastName(path) }, signal),
    rename: (from, to, _opts, signal) => runPlan({ kind: "rename", sources: [at(from)], newName: lastName(to) }, signal),
    remove: (path, _opts, signal) => runPlan({ kind: "delete", sources: [at(path)] }, signal),
  } satisfies FileProvider;
  return { provider, staged: () => staged.size };
}

const pathOfAbsolute = (absolute: string) => ({ segments: absolute.split("/").filter(Boolean).map((t) => ({ t })) });
