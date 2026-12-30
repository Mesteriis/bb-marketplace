import type { Finding, Verdict } from "../domain/introduction-review.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { readIntroductionReportEntries, type ReviewLocation } from "./introduction-reports.ts";
import { knownReviewPrint } from "./review-ideas.ts";
import type { SqlReader } from "./sql-port.ts";

export type ConfirmedFinding = Finding & {
  readonly number: string;
  readonly print: string;
  readonly part: string;
  readonly cardId: string;
};

export function findingPrint(projectId: string, finding: Finding, { anchor, pathHash }: ReviewLocation): string {
  return sha256Hex(canonicalJson([projectId, pathHash, finding.kind, anchor]));
}

/** Номера относятся ко всему принятому кругу и не меняются, когда другая заявка записывает отпечаток. */
export function confirmedFindings(reader: SqlReader, runId: string, projectId: string, planRound: number): ConfirmedFinding[] {
  const reviews = readIntroductionReportEntries(reader, runId, "ex-review", planRound);
  const rechecks = new Map(readIntroductionReportEntries(reader, runId, "ex-recheck", planRound)
    .map(row => [row.partKey, row.report as { verdicts: Verdict[] }]));
  const all = reviews.flatMap(({ taskId, partKey, report, anchors }) => {
    const responses = new Map(rechecks.get(partKey)?.verdicts.map(verdict => [verdict.id, verdict.result]));
    return (report as { findings: Finding[] }).findings.flatMap(item => {
      const location = anchors && Object.hasOwn(anchors, item.id) ? anchors[item.id] : undefined;
      return location !== undefined && responses.get(item.id) === "confirmed"
        ? [{ ...item, cardId: taskId, part: partKey ?? "whole", print: findingPrint(projectId, item, location) }]
        : [];
    });
  });
  return all.map((item, index) => ({ ...item, number: `n${index + 1}` }));
}

export function reviewMergeSubjects(reader: SqlReader, runId: string, planRound: number, picked?: readonly string[]) {
  const projectId = reader.get<{ project_id: string }>("SELECT project_id FROM campaign WHERE id = ?", [runId])?.project_id;
  if (projectId === undefined) return [];
  const pinned = picked === undefined ? undefined : new Set(picked);
  return confirmedFindings(reader, runId, projectId, planRound)
    .filter(({ number, print }) => pinned === undefined ? !knownReviewPrint(reader, projectId, print) : pinned.has(number))
    .map(({ number: id, part, path, line, severity, kind, title, problem }) => ({ id, part, path, line, severity, kind, title, problem }));
}
