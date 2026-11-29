// FileProvider for SMB 3 (ADR 0003 §2): a session with commander-smb-helper, a separate binary (the crate `smb`).
// Rules, in one place:
// - Nothing is spawned before the profile's own consent holds: encryption "preferred" needs `encryptionConsent`.
// - The secret reaches the helper once per connection, as one secret frame; this module never keeps it.
// - A comparison of versions goes through proof.ts only (identityProven): never size or mtime by hand.
// - A request that was sent and got no answer (helper lost, timeout) is `outcome_unknown` for a mutation and is never
//   repeated; a read-only request is repeated once on a new helper.
// - Windows that remain, by design: `expect` of remove and expectTarget of a replacing rename/commit are checked with a
//   stat just before the request (the server has no conditional rename): another client may change the entry in between.
//   Creating without replacement is atomic on the server (rename without replace_if_exists).
import { CommanderError } from "../../core/errors.ts";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { writeAccess, type WriteAccess } from "../../core/connection-profile.ts";
import { type Capability, type Endpoint, type Entry, type Fingerprint, entryFingerprint } from "../../core/model.ts";
import { join, parent, type NameSegment, type ResourcePath } from "../../core/path.ts";
import { identityProven, type Observation } from "../../core/proof.ts";
import { LIST_PAGE_MAX, READ_CHUNK_MAX, type FileProvider, type ListPage, type TempWriteSession } from "../../core/provider.ts";
import type { Size } from "../../core/size.ts";
import { pathNeedsLoneSurrogate, segmentFromWire, segmentToWire } from "../../core/smb-names.ts";
import { FRAME_LIMITS } from "../../core/wire/archive-protocol.ts";
import {
  SmbClaimReply, SmbCommitReply, SmbListReply, SmbOpenWriteReply, SmbReadReply, SmbStatReply, type SmbEntryInfo, type SmbSegment,
} from "../../core/wire/smb-protocol.ts";
import { type SmbHelperPort, type SmbHelperResult } from "./smb-helper.ts";

export type SmbProfile = Extract<ConnectionProfile, { protocol: "smb" }>;

export interface SmbProviderOptions {
  endpoint: Endpoint;
  profile: SmbProfile;
  /** The secret as fresh bytes for each connection; the provider wipes them after the frame is sent. */
  secret(): Promise<Uint8Array>;
  /** A new, not yet started helper (the caller builds it with the checksum check and the spawn port). */
  helper(): SmbHelperPort;
  connectTimeoutMs?: number;
  /** The profile's write access now (the owner's probe takes effect without a new provider); default: from `profile`. */
  access?(): WriteAccess;
  /** Runs before a helper is started for a connection; throws to refuse (the endpoint's target check). */
  beforeConnect?(): void;
}

export type SmbProvider = FileProvider & {
  openWrite(target: ResourcePath, opts: { tempName: NameSegment; size?: Size; mtimeNs?: string | null }, signal: AbortSignal): Promise<TempWriteSession>;
  probeWrite(opts: { probeKey: string; onMark?: (path: string) => Promise<void> }, signal: AbortSignal): Promise<SmbProbeOutcome>;
  close(): Promise<void>;
};

export interface SmbProbeOutcome {
  /** A commit without replacement onto an existing target was refused and left the target's content as it was. */
  atomicCreate: boolean;
  /** A commit with replacement onto an existing target replaced it. */
  atomicReplace: boolean;
  /** The time written with a file (before the publication) is the time the published file shows. */
  keepsTime: boolean;
  /** Probe objects that could not be proven removed, as paths for the owner. */
  leftovers: string[];
}

const cancelled = () => new CommanderError("cancelled", "Cancelled");
/** The helper is gone, or it reports that the transport to the server broke while the request was in flight. */
const lost = (error: unknown): boolean =>
  error instanceof CommanderError
  && (error.reason === "helper_crashed" || error.code === "timeout" || (error.code === "connection_failed" && error.reason === undefined));

const observation = (name: NameSegment, info: SmbEntryInfo): Observation => toEntry(name, info);

function toEntry(name: NameSegment, info: SmbEntryInfo): Entry {
  return {
    name, kind: info.kind, size: info.size, mtimeNs: info.mtimeNs, mtimePrecision: info.mtimeNs === null ? "unknown" : "ns",
    mode: null, linkTarget: null, hidden: info.hidden,
  };
}

export function createSmbProvider(options: SmbProviderOptions): SmbProvider {
  const { profile, endpoint } = options;
  /** Read capabilities always; the write ones only as far as the profile's probe proved them (ADR 0003 §3). */
  function currentCapabilities(): Set<Capability> {
    const access = options.access ? options.access() : writeAccess(profile);
    const set = new Set<Capability>(["list", "stat", "read", "seek"]);
    if (access.write) for (const capability of ["write", "mkdir", "rename", "remove"] as const) set.add(capability);
    if (access.write && access.atomicReplace) set.add("atomicReplace");
    return set;
  }

  let ready: { client: SmbHelperPort; connected: Promise<void>; connecting: boolean } | null = null;
  let closed = false;
  let probeLeftovers: string[] = [];

  async function connection(signal: AbortSignal): Promise<SmbHelperPort> {
    if (signal.aborted) throw cancelled();
    if (closed) throw new CommanderError("connection_failed", "The endpoint is closed", false);
    if (ready && (ready.client.alive || ready.connecting)) {
      await ready.connected;
      return ready.client;
    }
    ready = null;
    // Before anything is spawned or sent: "preferred" encryption may send data in the clear, which only the owner allows.
    if (profile.encryption === "preferred" && profile.encryptionConsent !== true) {
      throw new CommanderError("consent_required", "The profile needs the owner's consent for optional encryption", false, "encryption_consent");
    }
    options.beforeConnect?.();
    const client = options.helper();
    const connected = (async () => {
      await client.start();
      await client.request({
        t: "connect", host: profile.host, port: profile.port, share: profile.share, username: profile.username,
        domain: profile.domain, encryption: profile.encryption, timeoutMs: options.connectTimeoutMs ?? 10_000,
      }, { secret: options.secret });
    })();
    const entry = { client, connected, connecting: true };
    ready = entry;
    void connected.then(() => undefined, () => undefined).finally(() => { entry.connecting = false; });
    try {
      await connected;
    } catch (error) {
      if (ready?.client === client) ready = null;
      await client.close().catch(() => undefined);
      throw error;
    }
    return client;
  }

  /** One request. A mutation that is lost after it was sent has an unknown outcome; a read is repeated once. */
  async function call(
    body: Record<string, unknown> & { t: string }, signal: AbortSignal, opts: { mutation?: boolean; data?: Uint8Array; again?: boolean } = {},
  ): Promise<SmbHelperResult> {
    if (signal.aborted) throw cancelled();
    const client = await connection(signal);
    try {
      return await client.request(body, { signal, ...(opts.data ? { data: opts.data } : {}) });
    } catch (error) {
      if (signal.aborted) throw cancelled();
      if (lost(error)) {
        if (ready?.client === client) ready = null;
        void client.close().catch(() => undefined);
        if (opts.mutation) throw new CommanderError("outcome_unknown", "The connection was lost; the result is unknown", false);
        if (!opts.again) return call(body, signal, { ...opts, again: true });
        throw new CommanderError("connection_failed", "The connection was lost", true);
      }
      throw error;
    }
  }

  /** The path for the helper. A name with a lone surrogate is refused here, before any request (and before the helper exists). */
  /**
   * A request that belongs to one helper process: a write session is bound to the helper that opened it, because the handle id
   * means something only there. If that helper is gone (or replaced) the outcome is unknown; nothing is repeated on a new one.
   */
  async function callBound(
    owner: SmbHelperPort, body: Record<string, unknown> & { t: string }, signal: AbortSignal, data?: Uint8Array,
  ): Promise<SmbHelperResult> {
    if (signal.aborted) throw cancelled();
    const unknown = () => new CommanderError("outcome_unknown", "The connection was lost; the result is unknown", false);
    if (ready?.client !== owner || !owner.alive) throw unknown();
    try {
      return await owner.request(body, { signal, ...(data ? { data } : {}) });
    } catch (error) {
      if (signal.aborted) throw cancelled();
      if (lost(error)) {
        if (ready?.client === owner) ready = null;
        void owner.close().catch(() => undefined);
        throw unknown();
      }
      throw error;
    }
  }

  const wire = (path: ResourcePath): SmbSegment[] => {
    const segments = path.segments.map(segmentToWire);
    if (pathNeedsLoneSurrogate(segments)) {
      throw new CommanderError("unsupported", "The name cannot be used for this operation", false, "name_not_representable");
    }
    return segments;
  };
  const nameOf = (path: ResourcePath): NameSegment => path.segments.at(-1) ?? { t: profile.share };

  async function statEntry(path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    const segments = wire(path);
    const reply = SmbStatReply.parse((await call({ t: "stat", path: segments }, signal)).json);
    return reply.found ? toEntry(nameOf(path), reply.entry) : null;
  }

  /** The target is what the plan saw: version proven through proof.ts, else changed_since_plan. */
  async function checkTarget(path: ResourcePath, expect: Fingerprint | "absent", signal: AbortSignal): Promise<void> {
    const current = await statEntry(path, signal);
    if (expect === "absent") {
      if (current !== null) throw new CommanderError("changed_since_plan", "The target appeared after the plan", false);
      return;
    }
    if (current === null || !identityProven(current, expect)) {
      throw new CommanderError("changed_since_plan", "The target changed after the plan", false);
    }
  }

  function requireCapability(capability: Capability): void {
    if (!currentCapabilities().has(capability)) {
      throw new CommanderError("unsupported", `The endpoint does not support ${capability}`, false, `capability_${capability}`);
    }
  }

  /** A write session on a temp beside the target. `gated` is false only for the owner's probe, which runs before the profile is confirmed. */
  async function openSession(
    target: ResourcePath, opts: { tempName: NameSegment; size?: Size | undefined; mtimeNs?: string | null | undefined }, signal: AbortSignal, gated: boolean,
  ): Promise<TempWriteSession> {
    const base = parent(target);
    if (base === null) throw new CommanderError("invalid_path", "Invalid resource path");
    const tempPath = join(base, opts.tempName);
    const tempWire = wire(tempPath);
    const targetWire = wire(target);
    const owner = await connection(signal);
    const { wid } = SmbOpenWriteReply.parse((await callBound(owner, {
      t: "open_write", path: tempWire, ...(opts.mtimeNs ? { mtimeNs: opts.mtimeNs } : {}),
    }, signal)).json);
    let finished = false;
    return {
      kind: "temp",
      tempPath,
      async write(offset, bytes, writeSignal) {
        for (let start = 0; start < bytes.length; start += FRAME_LIMITS.dataMax) {
          const piece = bytes.subarray(start, start + FRAME_LIMITS.dataMax);
          await callBound(owner, { t: "write", wid, offset: (offset + BigInt(start)).toString() }, writeSignal, piece);
        }
      },
      async commit(commitOpts, commitSignal) {
        if (gated && commitOpts.replace) requireCapability("atomicReplace");
        if (commitOpts.expectTarget !== null) await checkTarget(target, commitOpts.expectTarget, commitSignal);
        const reply = SmbCommitReply.parse((await callBound(owner, { t: "commit", wid, to: targetWire, replace: commitOpts.replace }, commitSignal)).json);
        finished = true;
        return entryFingerprint(toEntry(nameOf(target), reply.entry));
      },
      async abort() {
        if (finished) return;
        const quiet = new AbortController().signal;
        const left = () => new CommanderError("outcome_unknown", "The temporary file could not be removed and is left in place", false);
        if (ready?.client === owner && owner.alive) {
          // The helper that created it is still here: the open handle is the proof that the file is ours.
          try {
            await callBound(owner, { t: "abort_write", wid }, quiet);
          } catch {
            throw left();
          }
          finished = true;
          return;
        }
        // The helper is gone and the handle with it. Nothing now proves that a file under this name is the one this session wrote
        // (another client may have replaced it), so it is NEVER removed by name: if it is there the outcome is unknown and the owner
        // is shown the path (the queue). Only an absent file is a clean abort.
        let current: Entry | null;
        try {
          current = await statEntry(tempPath, quiet);
        } catch {
          throw left();
        }
        if (current !== null) throw left();
        finished = true;
      },
    };
  }

  const provider: SmbProvider = {
    endpoint,
    get capabilities() { return currentCapabilities(); },
    get keepsCopyTime() { return (options.access ? options.access() : writeAccess(profile)).keepsTime === true; },

    async list(path, opts, signal): Promise<ListPage> {
      const segments = wire(path);
      const reply = SmbListReply.parse((await call({
        t: "list", path: segments, cursor: opts.cursor, limit: Math.min(opts.limit, LIST_PAGE_MAX),
      }, signal)).json);
      return { entries: reply.entries.map((entry) => toEntry(segmentFromWire(entry.name), entry)), cursor: reply.cursor };
    },

    stat: statEntry,

    async read(path, offset, length, expect, signal) {
      const segments = wire(path);
      const parts: Uint8Array[] = [];
      let total = 0;
      let position = offset;
      while (total < length) {
        const want = Math.min(length - total, READ_CHUNK_MAX);
        const result = await call({ t: "read", path: segments, offset: position.toString(), length: want }, signal);
        const reply = SmbReadReply.parse(result.json);
        if (expect !== null) {
          // The entry before and after the read must be the planned one: bytes of another version are never returned.
          for (const info of [reply.before, reply.after]) {
            if (!identityProven(observation(nameOf(path), info), expect)) {
              throw new CommanderError("changed_since_plan", "The file changed after the plan", false);
            }
          }
        }
        const got = result.data.reduce((sum, piece) => sum + piece.length, 0);
        parts.push(...result.data);
        total += got;
        position += BigInt(got);
        if (got < want) break;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const piece of parts) {
        out.set(piece, at);
        at += piece.length;
      }
      return out;
    },

    async openWrite(target, opts, signal) {
      requireCapability("write");
      return openSession(target, opts, signal, true);
    },

    async mkdir(path, signal) {
      requireCapability("mkdir");
      await call({ t: "mkdir", path: wire(path) }, signal, { mutation: true });
    },

    async rename(from, to, opts, signal) {
      requireCapability("rename");
      if (opts.replace) requireCapability("atomicReplace");
      if (opts.expectTarget !== undefined) await checkTarget(to, opts.expectTarget, signal);
      try {
        await call({ t: "rename", from: wire(from), to: wire(to), replace: opts.replace }, signal, { mutation: true });
      } catch (error) {
        if (error instanceof CommanderError && error.code === "already_exists" && opts.expectTarget === "absent") {
          throw new CommanderError("changed_since_plan", "The target appeared after the plan", false);
        }
        throw error;
      }
    },

    async remove(path, opts, signal) {
      requireCapability("remove");
      if (opts.expect !== undefined) await checkTarget(path, opts.expect, signal);
      await call({ t: "remove", path: wire(path), kind: opts.kind === "dir" ? "dir" : "file" }, signal, { mutation: true });
    },

    async probeWrite({ probeKey, onMark }, signal) {
      // The owner's profile_test only (ADR 0003 §3.1). Both names are stored as marks before the first request. Only what this
      // probe proved it created is removed: the target name counts as ours once our own exclusive create published it, and
      // is removed only while it still holds what we wrote; the temp name counts as ours once our open of it succeeded.
      const root: ResourcePath = { segments: [] };
      const tempName = `${probeKey}.part`;
      await onMark?.(`/${probeKey}`);
      await onMark?.(`/${tempName}`);
      const key = join(root, { t: probeKey });
      const quiet = new AbortController().signal;
      const PROBE_TIME = "1700000000500000000";
      // The content is a random token of this probe, never a fixed word: only a file holding exactly our token is ours.
      const token = () => crypto.getRandomValues(new Uint8Array(16)).reduce((text, byte) => text + byte.toString(16).padStart(2, "0"), "");
      const first = new TextEncoder().encode(token());
      const second = new TextEncoder().encode(token());
      let keyOwned = false;
      let tempMaybe = false;
      /** Which step of the last publication refused: only a refusal of the COMMIT onto an existing target proves an atomic create. */
      let failedAt: "open" | "write" | "commit" | null = null;
      let written: Uint8Array | null = null;
      const publish = async (bytes: Uint8Array, replace: boolean, mtimeNs?: string): Promise<void> => {
        // The temp may exist from the moment the open is sent: a lost answer leaves that open. Only a definite "it exists already"
        // means the name is somebody else's. An existing temp name is refused by the exclusive open and nothing of theirs is touched.
        tempMaybe = true;
        failedAt = "open";
        let session: TempWriteSession;
        try {
          session = await openSession(key, { tempName: { t: tempName }, ...(mtimeNs ? { mtimeNs } : {}) }, signal, false);
        } catch (error) {
          if (error instanceof CommanderError && error.code === "already_exists") tempMaybe = false;
          throw error;
        }
        try {
          failedAt = "write";
          await session.write(0n, bytes, signal);
          failedAt = "commit";
          await session.commit({ replace, expectTarget: null }, signal);
          failedAt = null;
          tempMaybe = false;
        } catch (error) {
          await session.abort().then(() => { tempMaybe = false; }, () => undefined);
          throw error;
        }
      };
      const holds = async (expected: Uint8Array): Promise<boolean> => {
        const entry = await statEntry(key, signal);
        if (entry === null || entry.size !== String(expected.length)) return false;
        const now = await provider.read(key, 0n, expected.length, null, signal);
        return now.length === expected.length && now.every((byte, index) => byte === expected[index]);
      };
      let atomicCreate = false;
      let atomicReplace = false;
      let keepsTime = false;
      try {
        await publish(first, false, PROBE_TIME);
        keyOwned = true;
        written = first;
        keepsTime = (await statEntry(key, signal))?.mtimeNs === PROBE_TIME;
        try {
          await publish(second, false);
          keyOwned = true;
          written = second;
        } catch (error) {
          // The second create must be refused by the server and must leave the first content as it was.
          atomicCreate = failedAt === "commit" && error instanceof CommanderError && error.code === "already_exists" && (await holds(first));
        }
        if (atomicCreate) {
          try {
            await publish(second, true);
            written = second;
            atomicReplace = await holds(second);
          } catch {
            atomicReplace = false;
          }
        }
      } finally {
        const leftovers: string[] = [];
        if (keyOwned && written !== null) {
          // Check and delete through ONE handle (read-only sharing for others): the whole content must be exactly our token.
          const expected = written;
          const hex = Array.from(expected, (byte) => byte.toString(16).padStart(2, "0")).join("");
          try {
            const owner = await connection(quiet);
            const claimed = SmbClaimReply.parse((await callBound(owner, { t: "claim", path: wire(key) }, quiet)).json);
            const ours = claimed.size === String(expected.length) && claimed.contentHex === hex;
            await callBound(owner, { t: "release", cid: claimed.cid, delete: ours }, quiet);
            if (!ours) leftovers.push(`/${probeKey}`);
          } catch (error) {
            if (!(error instanceof CommanderError && error.code === "not_found")) leftovers.push(`/${probeKey}`);
          }
        }
        // The temp: gone after a commit or a confirmed abort. If it may still be there (a lost answer, a failed abort), the stat decides:
        // no file confirms it, anything else (a file, an unreadable answer) is reported to the owner and never removed by name.
        if (tempMaybe) {
          const there = await statEntry(join(root, { t: tempName }), quiet).then((entry) => entry !== null, () => true);
          if (there) leftovers.push(`/${tempName}`);
        }
        probeLeftovers = leftovers;
      }
      return { atomicCreate, atomicReplace, keepsTime, leftovers: probeLeftovers };
    },

    async close() {
      closed = true;
      const current = ready;
      ready = null;
      await current?.client.close().catch(() => undefined);
    },
  };

  return provider;
}
