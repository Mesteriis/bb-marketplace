import type { QualityFinding, QualityReport, ReportMetric } from "./quality-report.ts";

export function qualityProfileOf(metric: ReportMetric): string {
  return metric === "i18n" || metric === "layers" || metric === "performance" ? metric : "static";
}

/** У каждой группы есть место. Внутри группы важные элементы идут первыми. */
export function sampleQualityProfiles<T>(rows: readonly T[], max: number, groupOf: (item: T) => string): readonly T[] {
  if (rows.length <= max) return rows;
  const groups = new Map<string, number[]>();
  rows.forEach((item, index) => {
    const key = groupOf(item);
    const group = groups.get(key) ?? [];
    group.push(index);
    groups.set(key, group);
  });
  const selected = new Set<number>();
  for (let rank = 0; selected.size < max; rank++) {
    for (const group of groups.values()) {
      if (group[rank] === undefined) continue;
      selected.add(group[rank]!);
      if (selected.size === max) break;
    }
  }
  return rows.filter((_item, index) => selected.has(index));
}

export type QualityEntry =
  | { kind: "syntax"; path: string }
  | { kind: "finding"; finding: QualityFinding };

export function qualityEntries(findings: readonly QualityFinding[], syntax: readonly string[]): QualityEntry[] {
  return [
    ...syntax.map((path): QualityEntry => ({ kind: "syntax", path })),
    ...findings.map((finding): QualityEntry => ({ kind: "finding", finding })),
  ];
}

export function qualityEntryProfile(entry: QualityEntry): string {
  return entry.kind === "syntax" ? "static" : qualityProfileOf(entry.finding.metric);
}

export function limitQualityReport<T extends Omit<QualityReport, "base" | "head">>(
  report: T, limit: number, blocked: ReadonlySet<string> = new Set(),
): T {
  const { findings, syntaxErrors = [], measured, unmeasured, performance } = report;
  const capacity = limit - Number(report.unmeasuredExamples !== undefined);
  const findingsTotal = report.findingsTotal ?? findings.length + syntaxErrors.length;
  if (findings.length + syntaxErrors.length + measured.length + unmeasured.length + (performance?.length ?? 0) <= capacity) {
    return { ...report, findingsTotal };
  }
  const prioritized = [...findings.filter(({ id }) => blocked.has(id)), ...findings.filter(({ id }) => !blocked.has(id))];
  const entries = [
    ...unmeasured.map((row) => ({ kind: "unmeasured" as const, row })),
    ...measured.map((row) => ({ kind: "measured" as const, row })),
    ...(performance ?? []).map((row) => ({ kind: "performance" as const, row })),
    ...qualityEntries(prioritized, syntaxErrors),
  ];
  const selected = sampleQualityProfiles(entries, capacity, (entry) => {
    if (entry.kind === "syntax" || entry.kind === "finding") return qualityEntryProfile(entry);
    return entry.kind === "performance" ? "performance:summary" : qualityProfileOf(entry.row.metric) + ":" + entry.kind;
  });
  return {
    ...report,
    measured: selected.flatMap(entry => entry.kind === "measured" ? [entry.row] : []),
    unmeasured: selected.flatMap(entry => entry.kind === "unmeasured" ? [entry.row] : []),
    ...(performance ? { performance: selected.flatMap(entry => entry.kind === "performance" ? [entry.row] : []) } : {}),
    ...(report.syntaxErrors ? { syntaxErrors: selected.flatMap(entry => entry.kind === "syntax" ? [entry.path] : []) } : {}),
    findings: selected.flatMap(entry => entry.kind === "finding" ? [entry.finding] : []),
    findingsTotal,
  };
}
