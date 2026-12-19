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
