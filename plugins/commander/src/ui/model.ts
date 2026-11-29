import { archiveReasonText } from "./archive-text.ts";
import { CommanderError } from "../core/errors.ts";
import type { Entry, Endpoint, OperationJob, ResourceRef } from "../core/model.ts";
import { displayPath, type NameSegment, type ResourcePath } from "../core/path.ts";
import { type DamagedJob, type EndpointView as WireEndpointView, type RpcInput, type UiState } from "../core/wire/rpc.ts";
import { batchRenameText, errorText, ru } from "./strings.ts";

export type Side = UiState["activePane"];
export type Tab = UiState[Side]["tabs"][number];
export type EndpointView = WireEndpointView;
export type JobView = OperationJob | DamagedJob;
export type PlanCheck = { ok: true; checkedAt: string } | {
  ok: false; checkedAt: string; changed: { index: number; reason: "source_changed" | "target_changed" }[];
};
export interface Problem { code: string; message: string }
/**
 * `partial`: the first pages of a long listing, shown while the rest is still being read. Rows are drawn, but
 * anything that acts on the whole directory (copy, search, selection checks) waits for the last page.
 */
export interface Directory { entries: Entry[]; loading: boolean; error: Problem | null; partial?: boolean }
export const unloaded: Directory = { entries: [], loading: true, error: null };
export const sides = ["left", "right"] as const;
export const otherSide = (side: Side): Side => side === "left" ? "right" : "left";
export const keyOf = (name: NameSegment) => "t" in name ? "t:" + name.t : "b:" + name.b;
/** Reading this endpoint costs the network: a property of its provider kind (BB hosts and archive copies are not remote), not of its id. */
export function isRemoteEndpoint(endpoints: readonly { id: string; provider: string }[], id: string): boolean {
  const view = endpoints.find((candidate) => candidate.id === id);
  return view !== undefined && view.provider !== "local" && view.provider !== "archive";
}

export const nameOf = (name: NameSegment) => displayPath({ segments: [name] }).slice(1);
export const activeTab = (state: UiState, side: Side) => state[side].tabs[state[side].activeTab ?? -1];
export const currentRef = (tab: Tab): ResourceRef => ({ endpoint: tab.endpoint, path: tab.path });
export const newTab = (endpoint: string, path: ResourcePath): Tab => ({
  endpoint, path, sort: { by: "name", direction: "asc" }, filter: "", selection: [], scrollTop: 0,
});
export const emptyState: UiState = {
  left: { tabs: [], activeTab: null }, right: { tabs: [], activeTab: null },
  activePane: "left", layout: "horizontal", split: 0.5,
};

export function nativePath(path: ResourcePath): string | null {
  if (path.segments.some((name) => !("t" in name))) return null;
  return "/" + path.segments.map((name) => "t" in name ? name.t : "").join("/");
}

export function damaged(job: JobView): job is DamagedJob {
  return job.state === "unknown" && ("damaged" in job || (
    job.error?.code === "internal" && job.error.message === "Stored job is damaged"
  ));
}

export function problemOf(error: unknown): Problem {
  if (error instanceof CommanderError && Object.hasOwn(batchRenameText.coreMessages, error.message)) {
    return { code: error.code, message: batchRenameText.coreMessages[error.message] };
  }
  if (error instanceof CommanderError && [ru.compareLimit, ru.noPreview, ru.terminalUnavailable, ru.terminalOpenPage].includes(error.message)) {
    return { code: error.code, message: error.message };
  }
  let code: unknown;
  if (typeof error === "object" && error !== null && "code" in error) code = error.code;
  if (error instanceof Error) {
    try {
      const detail: unknown = JSON.parse(error.message);
      if (typeof detail === "object" && detail !== null && "code" in detail && typeof detail.code === "string"
        && Object.hasOwn(errorText, detail.code)) {
        code = detail.code;
        // S14: the line is chosen by the pair code + reason; the host's own text is not shown.
        const reason = "reason" in detail && typeof detail.reason === "string" ? archiveReasonText(detail.code, detail.reason) : null;
        if (reason !== null) return { code: detail.code, message: reason };
      }
    } catch { /* Unstructured host errors may contain paths. */ }
  }
  return typeof code === "string" && Object.hasOwn(errorText, code)
    ? { code, message: errorText[code] } : { code: "internal", message: ru.unknownError };
}

const collator = new Intl.Collator("ru", { numeric: true });
function byNumber(a: bigint | null, b: bigint | null) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}
const toBig = (value: string | null) => value === null ? null : BigInt(value);

/**
 * Display name and numbers are computed once per entry and remembered, not on every comparison: a 100 000-entry
 * panel spent most of its main-thread time in `nameOf` (a regular-expression replace) inside the comparator (S19a).
 * Entries are never mutated, so the cache is keyed by the entry.
 */
interface SortFacts { name: string; size?: bigint | null; mtime?: bigint | null }
const facts = new WeakMap<Entry, SortFacts>();
function factsOf(entry: Entry): SortFacts {
  let found = facts.get(entry);
  if (!found) facts.set(entry, found = { name: nameOf(entry.name) });
  return found;
}
function numberOf(entry: Entry, by: "size" | "mtime"): bigint | null {
  const found = factsOf(entry);
  if (by === "size") return found.size === undefined ? found.size = toBig(entry.size) : found.size;
  return found.mtime === undefined ? found.mtime = toBig(entry.mtimeNs) : found.mtime;
}

function comparatorFor(tab: Tab): (a: Entry, b: Entry) => number {
  const { by, direction } = tab.sort;
  return (a, b) => {
    if ((a.kind === "dir") !== (b.kind === "dir")) return a.kind === "dir" ? -1 : 1;
    const names = collator.compare(factsOf(a).name, factsOf(b).name) || keyOf(a.name).localeCompare(keyOf(b.name));
    const value = by === "name" ? names : by === "kind" ? a.kind.localeCompare(b.kind)
      : byNumber(numberOf(a, by === "size" ? "size" : "mtime"), numberOf(b, by === "size" ? "size" : "mtime"));
    return (direction === "asc" ? value : -value) || names;
  };
}

function matching(entries: readonly Entry[], tab: Tab): Entry[] {
  const filter = tab.filter.toLocaleLowerCase("ru");
  return filter === "" ? entries.slice() : entries.filter((entry) => factsOf(entry).name.toLocaleLowerCase("ru").includes(filter));
}

export function visibleEntries(entries: Entry[], tab: Tab): Entry[] {
  return matching(entries, tab).sort(comparatorFor(tab));
}

/**
 * `sorted` is the result of `visibleEntries` for earlier pages; `added` are the entries of the pages that arrived
 * since. The new pages are sorted and merged in one pass, so the order equals `visibleEntries` of all of them
 * while a long listing costs O(n) per page instead of a full sort.
 */
export function mergeVisible(sorted: Entry[], added: readonly Entry[], tab: Tab): Entry[] {
  const fresh = visibleEntries(added as Entry[], tab);
  if (fresh.length === 0) return sorted;
  const compare = comparatorFor(tab);
  const merged: Entry[] = new Array(sorted.length + fresh.length);
  let i = 0, j = 0, k = 0;
  while (i < sorted.length && j < fresh.length) merged[k++] = compare(sorted[i]!, fresh[j]!) <= 0 ? sorted[i++]! : fresh[j++]!;
  while (i < sorted.length) merged[k++] = sorted[i++]!;
  while (j < fresh.length) merged[k++] = fresh[j++]!;
  return merged;
}

export function bytes(size: string | bigint) {
  const value = BigInt(size);
  if (value < 1024n) return value + " " + ru.bytes;
  const units = [ru.kib, ru.mib, ru.gib, ru.tib];
  let unit = 1024n, index = 0;
  while (index < units.length - 1 && value >= unit * 1024n) { unit *= 1024n; index++; }
  return (Number((value * 100n + unit / 2n) / unit) / 100).toLocaleString("ru") + " " + units[index];
}
const clock = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" });
export function date(value: string | null, nanoseconds = false): string {
  if (value === null) return "—";
  const instant = new Date(nanoseconds ? Number(BigInt(value) / 1_000_000n) : value);
  return Number.isNaN(instant.getTime()) ? "—" : clock.format(instant);
}
const compactClock = new Intl.DateTimeFormat("ru", {
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
});
export function shortDate(value: string | null): string {
  if (value === null) return "—";
  const instant = new Date(Number(BigInt(value) / 1_000_000n));
  return Number.isNaN(instant.getTime()) ? "—" : compactClock.format(instant).replace(",", "");
}
export function shortPath(path: ResourcePath): string {
  return (path.segments.length > 2 ? "…/" : "/") + path.segments.slice(-2).map(nameOf).join("/");
}
export function selectionInfo(entries: Entry[], selection: NameSegment[]) {
  const keys = new Set(selection.map(keyOf));
  let count = 0, size = 0n;
  for (const entry of entries) if (keys.has(keyOf(entry.name))) {
    count++;
    if (entry.kind !== "dir") size += BigInt(entry.size);
  }
  return { count, size: bytes(size) };
}

export type PlanRequest = RpcInput<"plan_create">;
