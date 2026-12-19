/** The cleanup plan as the CLI prints it. */
import { type CleanupKind, type KindReport, diskText, summedBytes } from "../../core/cleanup-plan";

export const KIND_TITLES: Record<CleanupKind, string> = {
  "docker-cache": "Docker build cache",
  "docker-images": "Docker images no container uses",
  terminals: "Terminals of idle threads",
  processes: "Work processes of idle threads",
  runtimes: "Agent runtimes of idle threads",
  storage: "BB storage",
  "finished-subthreads": "Finished subthreads",
};

/** What happened to one row, in the kind's own words: a subthread is archived, everything else removed. */
export function resultText(kind: CleanupKind, ok: boolean, detail: string | null): string {
  if (kind === "finished-subthreads") return ok ? "archived" : `not archived${detail === null ? "" : ` · ${detail}`}`;
  if (ok) return detail === null ? "removed" : `removed · ${detail}`;
  return `not removed${detail === null ? "" : ` · ${detail}`}`;
}

/** The question before applying: archiving is undone with `bb thread unarchive`, removing is not. */
export function confirmText(kinds: readonly CleanupKind[], amount: string): string {
  const archiveOnly = kinds.length > 0 && kinds.every((kind) => kind === "finished-subthreads");
  return archiveOnly ? `Archive ${amount}? Archived threads can be restored.` : `Remove ${amount}? This cannot be undone.`;
}

/** The line after applying; threads count as archived, the rest as removed. */
export function outcomeText(
  rows: readonly { id: string; kind: CleanupKind }[],
  outcome: { results: readonly { id: string; ok: boolean }[]; stale: readonly string[] },
): string {
  if (!rows.some((row) => row.kind === "finished-subthreads")) {
    const ok = outcome.results.filter((r) => r.ok).length;
    return `${ok} removed, ${outcome.results.length - ok} not removed, ${outcome.stale.length} left alone because they changed.`;
  }
  const archivedKind = new Map(rows.map((row) => [row.id, row.kind === "finished-subthreads"] as const));
  const count = (ok: boolean, archived: boolean) => outcome.results.filter((r) => r.ok === ok && archivedKind.get(r.id) === archived).length;
  const parts = [
    ["removed", count(true, false)], ["archived", count(true, true)],
    ["not removed", count(false, false)], ["not archived", count(false, true)],
  ].filter(([, n]) => n !== 0).map(([word, n]) => `${n} ${word}`);
  return `${[...parts, `${outcome.stale.length} left alone because they changed`].join(", ")}.`;
}

export function describeCleanup(reports: readonly KindReport[]): string[] {
  if (reports.length === 0) return ["Nothing can be checked here."];
  const lines: string[] = [];
  for (const report of reports) {
    const size = summedBytes(report.rows);
    lines.push(`${KIND_TITLES[report.kind]}${size > 0 ? ` (${diskText(size)})` : ""}`);
    if (report.unavailable !== null) lines.push(`  unavailable: ${report.unavailable}`);
    else if (report.rows.length === 0) lines.push("  nothing to remove");
    if (report.note !== undefined) lines.push(`  ${report.note}`);
    for (const row of report.rows) {
      const bytes = row.bytes === null ? "" : `  ${diskText(row.bytes)}`;
      const note = row.skipped !== null ? `  (skipped: ${row.skipped})` : row.detail === null ? "" : `  ${row.detail}`;
      lines.push(`  ${row.title}${bytes}${note}`);
    }
  }
  lines.push("", "Nothing was removed. Remove from the Makosh Pepel page in BB, after ticking the rows.");
  return lines;
}
