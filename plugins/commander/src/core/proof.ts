import type { Entry, Fingerprint } from "./model.ts";

/**
 * The single rule for "is this the version I saw" and "which is newer". A proof is a SHA-256 or an equal version
 * (ETag). Size and mtime are a proof only when the fingerprint is not doubtful: a doubtful one (precision "unknown",
 * mtime null, no version) proves nothing, and neither does a time gap inside the precision window. No other place
 * compares mtimes by hand.
 */
export type Observation = Entry & { sha256?: string };

/**
 * Same version. When `expected` has a version it decides on its own: equal is the same entry, different or missing is not.
 * Otherwise size and mtime decide, and a sha256 in `expected` must be present and equal.
 * This is the plain comparison; `identityProven` adds the doubt rule.
 */
export function matches(actual: Fingerprint | null, expected: Fingerprint | null): boolean {
  if (actual === null || expected === null) return actual === expected;
  // An expected version must be confirmed: a missing or different current one is not proven (an ETag that
  // vanished says nothing, and equal size and mtime are not enough).
  if (expected.version !== undefined) return actual.version === expected.version;
  return actual.size === expected.size && actual.mtimeNs === expected.mtimeNs
    && (!expected.sha256 || actual.sha256 === expected.sha256);
}

/** A file whose time cannot carry a proof: missing, or of unknown precision. */
export function isDoubtful(entry: Pick<Entry, "kind" | "mtimeNs" | "mtimePrecision">): boolean {
  return entry.kind === "file" && (entry.mtimeNs === null || entry.mtimePrecision === "unknown");
}

/** Equal versions or equal SHA-256 prove identity on their own. */
export function hasIndependentProof(actual: Observation, expected: Fingerprint): boolean {
  return (actual.version !== undefined && expected.version !== undefined && actual.version === expected.version)
    || (expected.sha256 !== undefined && actual.sha256 === expected.sha256);
}

/** `actual` is the planned version: it matches, and size and mtime are not all there is when the time is doubtful. */
export function identityProven(actual: Observation, expected: Fingerprint): boolean {
  if (!matches(actual, expected)) return false;
  return !isDoubtful(actual) || hasIndependentProof(actual, expected);
}

type Timed = Pick<Entry, "mtimeNs" | "mtimePrecision">;
export type TimeVerdict = "equal" | "newer" | "older" | "unknown";

const WINDOW_NS: Record<Exclude<Entry["mtimePrecision"], "unknown">, bigint> = {
  ns: 1n, us: 1_000n, ms: 1_000_000n, s: 1_000_000_000n, min: 60_000_000_000n,
};

/**
 * The error of a time we set ourselves: Node sets a file's time as seconds in a double (about 0.25 µs short of a
 * nanosecond literal), so a copy's time differs from its source's by less than this and rounding to a window cannot
 * tell it from a different time at the edge of the window. One microsecond covers it with room to spare.
 */
export const SET_TIME_TOLERANCE_NS = 1_000n;

function floorTo(value: bigint, window: bigint): bigint {
  const rest = value % window;
  return value - (rest < 0n ? rest + window : rest);
}

/**
 * The doubtful-pair rule. A pair is doubtful, and gets "unknown", when the time of either side is null or its
 * precision unknown, or when 0 < |dt| < the precision window of the worse side ("s": 1 s, "min": 60 s).
 * "equal" only when both times are equal after rounding down to that window: that is how a copy with a kept
 * mtime looks on a coarser target. Pairs at least one window apart are "newer" or "older" as before.
 * "equal" says nothing about the content: callers also compare sizes or hashes.
 */
export function timeVerdict(a: Timed, b: Timed): TimeVerdict {
  if (a.mtimeNs === null || b.mtimeNs === null || a.mtimePrecision === "unknown" || b.mtimePrecision === "unknown") {
    return "unknown";
  }
  const window = WINDOW_NS[a.mtimePrecision] > WINDOW_NS[b.mtimePrecision] ? WINDOW_NS[a.mtimePrecision] : WINDOW_NS[b.mtimePrecision];
  const left = BigInt(a.mtimeNs);
  const right = BigInt(b.mtimeNs);
  // A side that claims the microsecond (a local file whose time we set) may hold our own setting: within its error the
  // two are the same time. Pairs of nanosecond precision stay exact.
  if (window === 1_000n) {
    const gap = left > right ? left - right : right - left;
    if (gap <= SET_TIME_TOLERANCE_NS) return "equal";
  }
  if (floorTo(left, window) === floorTo(right, window)) return "equal";
  const delta = left - right;
  const distance = delta < 0n ? -delta : delta;
  if (distance < window) return "unknown";
  return delta > 0n ? "newer" : "older";
}

/** For a pair known to differ (size or content): rounding to the same window is not "the same time". */
export function orderVerdict(a: Timed, b: Timed): TimeVerdict {
  const verdict = timeVerdict(a, b);
  return verdict === "equal" && a.mtimeNs !== b.mtimeNs ? "unknown" : verdict;
}


/**
 * A temp file with no write in flight is the one recorded when it carries the recorded version (an ETag that is gone or
 * other contradicts the record) or, without versions, when its time is provably not older than the recorded one.
 * A doubtful time proves nothing.
 */
export function notOlderThanRecorded(staged: Observation, recorded: Fingerprint): boolean {
  if (recorded.version !== undefined) return staged.version === recorded.version;
  const verdict = timeVerdict(staged, { mtimeNs: recorded.mtimeNs, mtimePrecision: staged.mtimePrecision });
  return verdict === "equal" || verdict === "newer";
}

/**
 * Task 3c: what a planned directory REMOVAL checks. A directory's time and size are not a proof of its content: the job
 * itself changes them when it removes the planned children first, and nothing in the model names the directory's node,
 * so a directory made again under the same name cannot be told apart. The content is proven elsewhere: each planned
 * child is checked on its own, and every provider refuses to remove a directory that is not empty with the reason
 * is_a_directory/not_empty (rmdir, RMD, SFTP RMDIR, SMB delete-on-close; S3 removes only the marker, never an object below
 * it, and reports a child it finds after). So the removal needs only that the entry is still a directory; a directory made
 * again empty carries no data. This holds for every delete plan, the deleting part of a sync included (ADR 0003 §11); copy
 * keeps the full fingerprint.
 */
export function stillTheDirectoryToRemove(actual: Pick<Entry, "kind"> | null): boolean {
  return actual?.kind === "dir";
}
