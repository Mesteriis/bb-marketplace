import { withDirectoryCase } from "./case-semantics.ts";
import { compareDirs, orderVerdict, type DirDiff } from "./compare.ts";
import { CommanderError } from "./errors.ts";
import { OperationPlan, entryFingerprint, planDigest, type Entry, type Fingerprint, type Initiator, type ResourceRef } from "./model.ts";
import { matches } from "./proof.ts";
import { displayPath, isAncestorOrSelf, join, samePath } from "./path.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { LIST_PAGE_MAX } from "./provider.ts";

export interface SyncRequest {
  left: ResourceRef;
  right: ResourceRef;
  direction: "left-to-right" | "right-to-left" | "both";
  by: "size+mtime" | "sha256";
  includeDeletes: boolean;
  /** Exact names of immediate children to exclude on either side. */
  filters?: { exclude: string[] };
}

export interface SyncPlan {
  id: string;
  copies: OperationPlan[];
  deletes: OperationPlan | null;
  conflicts: { left: Entry; right: Entry; reason: "target_newer" | "differs" | "unknown" }[];
}

/** The planned fingerprint is still the compared entry: same version, or same size and mtime (the one rule, proof.ts). */
const samePlanned = (planned: Fingerprint, entry: Entry): boolean => matches(planned, entryFingerprint(entry));

export async function buildSyncPlan(
  req: SyncRequest,
  deps: PlannerDeps & { initiator: Initiator; compared?: DirDiff },
  signal = new AbortController().signal,
): Promise<SyncPlan> {
  const { left, right, direction, by, includeDeletes, filters } = structuredClone(req);
  // S26: the case rules of the two directories themselves, not of their hosts.
  deps = await withDirectoryCase(deps, [left, right], signal);
  const leftProvider = deps.provider(left.endpoint);
  const rightProvider = deps.provider(right.endpoint);
  const caseSensitive = leftProvider.endpoint.caseSensitive && rightProvider.endpoint.caseSensitive;
  if (left.endpoint === right.endpoint && (
    isAncestorOrSelf(left.path, right.path, caseSensitive) || isAncestorOrSelf(right.path, left.path, caseSensitive)
  )) {
    throw new CommanderError("invalid_path", "Synchronization requires disjoint directories");
  }
  if (direction === "both" && includeDeletes) {
    throw new CommanderError("unsupported", "Choose one destination before planning deletions");
  }

  const diff = deps.compared ?? await compareDirs(
    { provider: leftProvider, path: left.path }, { provider: rightProvider, path: right.path },
    { by, limit: LIST_PAGE_MAX, mtimeToleranceMs: 0 }, signal,
  );
  if (diff.partial) throw new CommanderError("limit_exceeded", "Synchronization requires a complete directory comparison");

  const key = (name: string) => caseSensitive ? name : name.normalize("NFC").toLowerCase();
  const excluded = new Set((filters?.exclude ?? []).map(key));
  const wanted = (entry: Entry) => !excluded.has(key("t" in entry.name
    ? entry.name.t : displayPath({ segments: [entry.name] }).slice(1)));
  const id = deps.uuid();
  const copies: OperationPlan[] = [];
  const conflicts: SyncPlan["conflicts"] = [];
  const onlyLeft = diff.onlyLeft.filter(wanted);
  const onlyRight = diff.onlyRight.filter(wanted);
  const updates: [Entry, Entry][] = [];

  const ambiguous = new Set((diff.ambiguous ?? []).map(([a, b]) => a.name === undefined ? "" : JSON.stringify([a.name, b.name])));
  for (const [a, b] of diff.differ) {
    if (!wanted(a) || !wanted(b)) continue;
    // S26: several spellings of one name on a side (a and A): an explicit conflict, never an update.
    if (ambiguous.has(JSON.stringify([a.name, b.name]))) {
      conflicts.push({ left: a, right: b, reason: "unknown" });
      continue;
    }
    const [source, target] = direction === "right-to-left" ? [b, a] : [a, b];
    // A pair of equal size, listed by size and time, whose providers do not both keep the time of a copy: the later time of
    // one side may be only the time our own copy was written, so it settles nothing, and nothing is read to settle it (reading
    // is the owner's choice of SHA-256, with its volume shown first). Not newer, not older: unknown, nothing is copied.
    if (by === "size+mtime" && a.kind === "file" && b.kind === "file" && a.size === b.size
        && !(leftProvider.keepsCopyTime === true && rightProvider.keepsCopyTime === true)) {
      conflicts.push({ left: a, right: b, reason: "unknown" });
      continue;
    }
    const comparable = direction !== "both" && source.kind === "file" && target.kind === "file";
    // A doubtful pair (null or unknown time, or closer than the precision window) is never a newer source.
    const verdict = comparable ? orderVerdict(source, target) : "equal";
    if (verdict === "newer") updates.push([source, target]);
    else conflicts.push({
      left: a, right: b, reason: verdict === "unknown" ? "unknown" : verdict === "older" ? "target_newer" : "differs",
    });
  }

  async function make(
    from: ResourceRef, entries: [Entry, Entry | null][], targetDir: ResourceRef | null,
    absenceRoot?: ResourceRef,
  ): Promise<OperationPlan | null> {
    if (!entries.length) return null;
    const sources = entries.map(([entry]) => ({ endpoint: from.endpoint, path: join(from.path, entry.name) }));
    const { digest: _digest, ...plan } = await buildPlan({
      kind: targetDir ? "copy" : "delete", initiator: deps.initiator, sources, targetDir, newName: null,
      conflictPolicy: entries.some(([, target]) => target !== null) ? "overwriteIfNewer" : "ask", verify: by === "sha256" ? "sha256" : "size",
    }, deps, signal);

    // buildPlan takes fresh stats. A newer snapshot cannot silently replace the comparison
    // the user is about to confirm (including a case-folded collision at the destination).
    const compared = new Map(entries.map((pair, index) => [JSON.stringify(sources[index].path), pair]));
    for (const item of plan.items) {
      const pair = item.source && compared.get(JSON.stringify(item.source.path));
      if (!pair) continue;
      const [source, target] = pair;
      const expected = item.expectTarget;
      // The full fingerprint, version included: a changed ETag at the same size and mtime is a change too.
      if (item.kind !== source.kind || !item.fingerprint || !samePlanned(item.fingerprint, source)
        || (target === null ? targetDir !== null && expected !== "absent"
          : !expected || expected === "absent" || !samePlanned(expected, target)
            || !item.target || !samePath(item.target.path, join(targetDir!.path, target.name), caseSensitive))) {
        throw new CommanderError("changed_since_plan", "Directory entries changed during synchronization planning");
      }
    }
    const items = absenceRoot ? plan.items.map((item) => {
      // The comparison proved the top-level entry absent. Every descendant
      // inherits that proof, so a newly created empty counterpart also blocks it.
      const rootName = item.source!.path.segments[from.path.segments.length];
      return { ...item, requireAbsent: {
        endpoint: absenceRoot.endpoint,
        path: join(absenceRoot.path, rootName),
      } };
    }) : plan.items;
    const unsigned = { ...plan, syncId: id, items };
    return OperationPlan.parse({ ...unsigned, digest: await planDigest(unsigned) });
  }

  const absent = (entries: DirDiff["onlyLeft"]): [Entry, null][] => entries.map((entry) => [entry, null]);
  async function copy(from: ResourceRef, into: ResourceRef, entries: Entry[]) {
    const plan = await make(from, absent(entries), into);
    if (plan) copies.push(plan);
  }
  if (direction !== "right-to-left") await copy(left, right, onlyLeft);
  if (direction !== "left-to-right") await copy(right, left, onlyRight);

  if (direction !== "both") {
    const [from, into] = direction === "left-to-right" ? [left, right] : [right, left];
    const plan = await make(from, updates, into);
    if (plan) copies.push(plan);
  }

  const deletes = !includeDeletes ? null : direction === "right-to-left"
    ? await make(left, absent(onlyLeft), null, right)
    : await make(right, absent(onlyRight), null, left);
  return { id, copies, deletes, conflicts };
}
