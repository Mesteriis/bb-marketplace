import { CommanderError, type ErrorReason } from "./errors.ts";
import type { Capability, Endpoint, Entry, EntryKind, Fingerprint } from "./model.ts";
import type { NameSegment, ResourcePath } from "./path.ts";
import type { Size } from "./size.ts";

/**
 * How the observed state of the target is proven against the PLAN (or, after a conflict decision, against the conflict's target):
 * "version" — the plan held the same version; "sha" — the planned content's SHA-256 matched; "none" — neither (only size and time
 * agreed). Additive: a provider that does not read it behaves as before. The expectation itself is still the state observed at execution.
 */
export type ExpectTargetProof = "version" | "sha" | "none";

export interface ListPage {
  entries: Entry[];
  cursor: string | null;
}

interface WriteSessionBase {
  /**
   * Write to the already opened file or upload. Never report already_exists.
   * Offsets arrive in ascending order without gaps.
   */
  write(offset: bigint, bytes: Uint8Array, signal: AbortSignal): Promise<void>;

  /**
   * With replace=false, fail atomically with already_exists if the target exists
   * (except a provider that documents a check window and has the owner's explicit flag for it).
   * As part of replacement, the provider must check a non-null expectTarget
   * against the current target. On mismatch, report changed_since_plan;
   * callers surface this as a target_changed conflict.
   * A provider whose atomicReplace is "learned while working" (FileProvider.capabilitiesPending) guarantees that
   * a replacement is either atomic or refused with unsupported/capability_atomicReplace before the target is touched.
   * There is no fallback to a non-atomic replacement.
   */
  commit(
    opts: { replace: boolean; expectTarget: Fingerprint | null; expectTargetProof?: ExpectTargetProof },
    signal: AbortSignal,
  ): Promise<Fingerprint>;

  /** Remove the temporary file or abort the upload. Safe to call repeatedly. */
  abort(): Promise<void>;
}

/** A write through a temporary file beside the target; commit renames it into place. */
export interface TempWriteSession extends WriteSessionBase {
  readonly kind: "temp";
  /**
   * Temporary path on this endpoint, stable until commit or abort.
   * After a lost session the provider leaves it for reconciliation.
   * After write resolves, stat(tempPath) should show the written size. A provider with buffered handles may
   * show less (never more than offset plus bytes written); the runner then records the observed size.
   */
  readonly tempPath: ResourcePath;
}

/**
 * A write without a temporary file (an S3 multipart upload): the target appears only at commit.
 * The runner saves {target, uploadId} before the first part, and {size, sha256, evidence?} before commit.
 */
export interface DirectWriteSession extends WriteSessionBase {
  readonly kind: "direct";
  /** The upload id the provider created at open, or null for a single-request write. */
  readonly uploadId: string | null;
  /** Opaque string (up to 1 MiB) the provider wants kept with the intent, e.g. sizes and SHA-256 of the parts. */
  evidence?(): string | undefined;
}

export type WriteSession = TempWriteSession | DirectWriteSession;

/** Providers report failures as CommanderError. */
export interface FileProvider {
  readonly endpoint: Endpoint;
  /**
   * Advertise serverSideCopy exactly when copyWithin is implemented, and
   * checksum exactly when sha256 is implemented. The watch, trash and
   * permissions flags are reserved for later stages and have no stage-one methods.
   */
  readonly capabilities: ReadonlySet<Capability>;
  /**
   * Capabilities that are not declared yet but may be learned while working (an SFTP channel confirms
   * posix-rename on the first replacement; a network profile learns atomicReplace from a probe).
   * A capability in neither set is "no": plan and runner refuse it before any write. One in this set is
   * "runtime": they let it through, and the provider itself reports unsupported/capability_<cap> when it is missing.
   */
  readonly capabilitiesPending?: ReadonlySet<Capability>;
  /**
   * S26: whether names that differ only in case are different names on the volume of this directory: true, false, or
   * null when it could not be told. Optional: without it the endpoint's `caseSensitive` is final. The planner treats
   * anything but true as possibly case-insensitive (see case-semantics.ts).
   */
  caseSensitiveAt?(dir: ResourcePath, signal: AbortSignal): Promise<boolean | null>;
  /**
   * How writes are published, declared up front (default "temp"). A "direct" provider also implements abortDirect:
   * the runner saves {kind: "direct", target, uploadId: null} before openWrite, so a lost open can be found and aborted.
   */
  readonly writeKind?: "temp" | "direct";
  /**
   * The provider keeps the time of the source on what a copy writes (openWrite's `mtimeNs`). Absent means it may not: a
   * pair of equal size whose times differ is then settled by content (sync), not by a time that is only the write time.
   */
  readonly keepsCopyTime?: boolean;

  list(
    path: ResourcePath,
    opts: { cursor: string | null; limit: number },
    signal: AbortSignal,
  ): Promise<ListPage>;

  /** Returns null when the entry does not exist. */
  stat(path: ResourcePath, signal: AbortSignal): Promise<Entry | null>;

  /** With expect set, compare size and mtime before reading or throw changed_since_plan. */
  read(
    path: ResourcePath,
    offset: bigint,
    length: number,
    expect: Fingerprint | null,
    signal: AbortSignal,
  ): Promise<Uint8Array>;

  /**
   * Exclusively create the caller's unique, job-owned temporary name beside the
   * target. Report already_exists on collision and return that exact tempPath.
   * `size` is the total size the caller is going to write, a hint: a direct provider needs it at open time to choose
   * between one single-request write (S3 PutObject, up to 8 MiB) and a multipart upload (16 MiB parts, at most 9000),
   * and the choice fixes the uploadId that is saved before the first part. A temp provider ignores it.
   * `mtimeNs` is the time of the source (ns, or null when it has none). A provider that can keep it sets it BEFORE the
   * publication (before the commit or the rename), so that the published entry has that time at once; one that cannot
   * ignores it, which shows in the target's actual fingerprint (a sync then says "unknown", never "equal").
   */
  openWrite(
    target: ResourcePath, opts: { tempName: NameSegment; size?: Size; mtimeNs?: string | null }, signal: AbortSignal,
  ): Promise<WriteSession>;

  /**
   * Direct writes only: find and abort the upload of an interrupted write. The core calls it after a restart with
   * the saved {target, uploadId} and `owner`, the temp name the caller passed to openWrite (it carries the job id and
   * the item index: tempNameFor).
   * - With an uploadId: abort that upload.
   * - With uploadId null (the answer of the open was lost): abort ONLY the unfinished uploads of the target's key that
   *   carry this owner's label, which the provider put on the upload when it created it (a name or metadata made from
   *   `tempName`). Never every upload of the key: another client's parallel upload of the same key is not ours.
   * `saved` is what the checkpoint recorded: whether the full intent exists (then `evidence`
   * is set exactly for an upload in parts; a full intent without it is a single request that has nothing to abort).
   * An already missing upload is a success. Never publishes anything.
   */
  abortDirect?(
    target: ResourcePath, uploadId: string | null, signal: AbortSignal, owner: NameSegment,
    saved?: { completeIntent: boolean; evidence?: string },
  ): Promise<void>;

  mkdir(path: ResourcePath, signal: AbortSignal): Promise<void>;

  /**
   * Check the expected target version or absence immediately before renaming.
   * Report changed_since_plan on mismatch. Document any non-atomic check window.
   * If from and to name one entry (they differ only in case on a case-insensitive
   * endpoint), the caller passes replace: true and expectTarget = the source's
   * fingerprint; the provider checks it as usual. With replace: true the provider
   * does not emulate the replacement with a separate removal of the target: if
   * there is no atomic rename over an existing target, it reports unsupported.
   */
  rename(
    from: ResourcePath,
    to: ResourcePath,
    opts: { replace: boolean; expectTarget?: Fingerprint | "absent"; expectTargetProof?: ExpectTargetProof },
    signal: AbortSignal,
  ): Promise<void>;

  /**
   * A directory must be empty. Check the expected entry version immediately
   * before removal; report changed_since_plan on mismatch. Document any
   * non-atomic check window.
   */
  remove(path: ResourcePath, opts: { kind: EntryKind; expect?: Fingerprint }, signal: AbortSignal): Promise<void>;

  /**
   * As part of confirmed replacement, the provider must check expectTarget:
   * a fingerprint must still match and "absent" requires no target.
   * On mismatch, report changed_since_plan for a target_changed conflict.
   */
  copyWithin?(
    from: ResourcePath,
    to: ResourcePath,
    opts: { replace: boolean; expectTarget?: Fingerprint | "absent"; expectTargetProof?: ExpectTargetProof },
    signal: AbortSignal,
  ): Promise<Fingerprint>;

  sha256?(path: ResourcePath, signal: AbortSignal): Promise<string>;

  /**
   * S22: how many reads of one entry the runner may keep in flight (1 to 4). Absent means one. Only a provider that
   * answers a read at any offset in the same time, and whose latency is a round trip, declares more; a sequential
   * source (archive streams) never does, because each out-of-order read would rewind the stream.
   */
  readonly readWindow?: number;

  /**
   * Integrity barrier after the last read of an entry (archives: size and CRC/AES confirmed by the helper).
   * Callers invoke it once after reading the whole entry and before committing anything; it also runs
   * for an empty entry that was never read. A failure means the bytes read must not be published.
   */
  finishRead?(path: ResourcePath, expect: Fingerprint | null, signal: AbortSignal): Promise<void>;
}

export const READ_CHUNK_MAX = 4 * 1024 * 1024;
export const LIST_PAGE_MAX = 1000;

export type CapabilityState = "yes" | "no" | "runtime";

export function capabilityState(
  provider: Pick<FileProvider, "capabilities" | "capabilitiesPending">, capability: Capability,
): CapabilityState {
  if (provider.capabilities.has(capability)) return "yes";
  return provider.capabilitiesPending?.has(capability) ? "runtime" : "no";
}

/** Refuses with unsupported/capability_<cap> only when the capability is certainly absent. */
export function requireCapability(
  provider: Pick<FileProvider, "capabilities" | "capabilitiesPending">, capability: Capability,
): void {
  if (capabilityState(provider, capability) === "no") {
    throw new CommanderError("unsupported", `The endpoint does not support ${capability}`, false,
      `capability_${capability}` as ErrorReason);
  }
}

/** The contract the type cannot state: a direct provider must be able to abort what it opened. Checked where providers are used. */
export function assertProviderContract(provider: Pick<FileProvider, "writeKind" | "abortDirect">): void {
  if (provider.writeKind === "direct" && typeof provider.abortDirect !== "function") {
    throw new CommanderError("internal", "A direct provider must implement abortDirect");
  }
}
