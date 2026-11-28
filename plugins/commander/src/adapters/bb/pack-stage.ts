import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { CommanderError } from "../../core/errors.ts";
import type { Capability, Endpoint, Entry } from "../../core/model.ts";
import { isAncestorOrSelf, samePath, type NameSegment, type ResourcePath } from "../../core/path.ts";
import { PACK_STAGING_ENDPOINT, type PackPort, type StagedArchive } from "../../core/pack-port.ts";
import type { FileProvider, WriteSession } from "../../core/provider.ts";
import type { EndpointId } from "../../core/model.ts";
import { packToStaging, type PackEntry } from "./archive-writer.ts";
import type { ArchiveRpc } from "./archive-provider.ts";

/** Free space the staging directory keeps beyond the archive itself (S14 spec §6). */
const SPARE_BYTES = 64n * 1024n * 1024n;

const unsupported = () => new CommanderError("unsupported", "The staged archive is read-only");

/** Serves one finished staging file as a read-only provider; the runner publishes it like any source file. */
export function createStagingProvider(file: string, path: ResourcePath): FileProvider {
  const endpoint: Endpoint = {
    id: PACK_STAGING_ENDPOINT as EndpointId, provider: "local", label: "Commander", machine: "server", hostId: null,
    readOnly: true, caseSensitive: true,
  };
  const name = path.segments.at(-1) as NameSegment;
  const entry = async (): Promise<Entry> => {
    const info = await stat(file, { bigint: true });
    return {
      name, kind: "file", size: info.size.toString(), mtimeNs: info.mtimeNs.toString(), mtimePrecision: "ns",
      mode: Number(info.mode & 0o777n), linkTarget: null, hidden: false,
    };
  };
  const here = (target: ResourcePath) => samePath(target, path, true);
  const sha256 = async (target: ResourcePath, signal: AbortSignal): Promise<string> => {
    if (!here(target)) throw new CommanderError("not_found", "The staged archive is not at this path");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
    return hash.digest("hex");
  };
  return {
    endpoint,
    capabilities: new Set<Capability>(["list", "stat", "read", "checksum"]),
    async list(target) {
      if (!isAncestorOrSelf(target, path, true) || here(target)) {
        throw new CommanderError("not_a_directory", "The staged archive has no directory here");
      }
      return { entries: target.segments.length === path.segments.length - 1 ? [await entry()] : [], cursor: null };
    },
    async stat(target) {
      return here(target) ? await entry() : null;
    },
    async read(target, offset, length, expect, signal) {
      if (!here(target)) throw new CommanderError("not_found", "The staged archive is not at this path");
      signal.throwIfAborted();
      const shown = await entry();
      if (expect && (shown.size !== expect.size || shown.mtimeNs !== expect.mtimeNs)) {
        throw new CommanderError("changed_since_plan", "The staged archive changed");
      }
      const handle = await open(file, "r");
      try {
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return Uint8Array.from(buffer.subarray(0, bytesRead));
      } finally {
        await handle.close();
      }
    },
    sha256,
    openWrite: (): Promise<WriteSession> => Promise.reject(unsupported()),
    mkdir: () => Promise.reject(unsupported()),
    rename: () => Promise.reject(unsupported()),
    remove: () => Promise.reject(unsupported()),
  };
}

export interface PackerDeps {
  /** A private directory of this server for one staging file. */
  newDir(id: string): Promise<string>;
  /** A started helper process; the packer closes it. */
  helper(): Promise<ArchiveRpc & { close(): Promise<void> }>;
  /** Reads a source file with the plan's fingerprint as expectation. */
  provider(endpoint: EndpointId): FileProvider;
  freeBytes(dir: string): Promise<bigint>;
  uuid(): string;
}

/** The PackPort over the archive helper: reads every source, writes the archive into a private file. */
export function createPacker(deps: PackerDeps): PackPort {
  return {
    async stage(request, signal): Promise<StagedArchive> {
      const dir = await deps.newDir("pack-" + deps.uuid());
      const stagingPath = join(dir, "archive." + request.format);
      const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => undefined);
      try {
        let expected = 0n;
        const entries: PackEntry[] = request.entries.map((item) => {
          const size = item.kind === "file" ? BigInt(item.fingerprint.size) : 0n;
          expected += size;
          const provider = deps.provider(item.source.endpoint);
          return {
            name: item.name, kind: item.kind, size,
            mtime: item.fingerprint.mtimeNs === null ? null : Number(BigInt(item.fingerprint.mtimeNs) / 1_000_000_000n),
            mode: null,
            read: (offset, length, readSignal) => provider.read(item.source.path, offset, length, item.fingerprint, readSignal),
            // An archive source confirms the whole entry (size, CRC) before its bytes may be published.
            ...(provider.finishRead ? { finish: (finishSignal: AbortSignal) => provider.finishRead!(item.source.path, item.fingerprint, finishSignal) } : {}),
          };
        });
        // The staging file is checked for room before the helper creates it: archive size plus a spare.
        if (await deps.freeBytes(dir) < expected + SPARE_BYTES) {
          throw new CommanderError("no_space", "Not enough free space to build the archive");
        }
        const helper = await deps.helper();
        let result: { size: bigint; sha256: string };
        try {
          result = await packToStaging(helper, { format: request.format, stagingPath, entries, signal });
        } finally {
          await helper.close().catch(() => undefined);
        }
        const info = await stat(stagingPath, { bigint: true });
        const path: ResourcePath = { segments: [{ t: request.jobId }, { t: "archive" }] };
        return {
          provider: createStagingProvider(stagingPath, path), path,
          fingerprint: { size: info.size.toString(), mtimeNs: info.mtimeNs.toString(), sha256: result.sha256 },
          dispose: cleanup,
        };
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
  };
}
