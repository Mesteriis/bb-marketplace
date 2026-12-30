import type { CheckDigest } from "../domain/check-digest.ts";
import { blocksPerformance, performanceAsRemark, type QualityReport } from "../domain/quality-report.ts";
import type { SqlReader } from "./sql-port.ts";
import { readJson } from "./pipeline-requirement-plan.ts";

interface SourceRef {
  readonly taskId: string;
  readonly round: number;
  readonly commandNo: number;
}

export interface CheckCommand {
  readonly command: string;
  readonly sourceRefs: readonly SourceRef[];
}

export interface CommandResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs?: number;
  readonly digest?: CheckDigest;
}

export interface WholeCheckReport {
  readonly runId: string;
  readonly candidateHead: string;
  readonly basis?: string;
  readonly tailHash?: string;
  readonly outcome: "pass" | "fail";
  readonly architecture?: { readonly failed: boolean; readonly note: string };
  readonly quality?: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly outcome: "pass" | "fail" | "unmeasured";
    readonly report: QualityReport;
  };
  readonly checks: readonly (CheckCommand & CommandResult & { readonly displayCommand?: string })[];
}

export const wholeCheckKey = (runId: string): string => `pipeline:whole-check:${runId}`;

export const failedCommand = ({ exitCode, timedOut }: CommandResult): boolean => exitCode !== 0 || timedOut;

/** В общей проверке этот отчёт содержит только профиль производительности. */
export function withAdvisoryWholeQuality(report: WholeCheckReport, quality: WholeCheckReport["quality"]): WholeCheckReport {
  if (quality === undefined) return report;
  const findings = quality.report.findings.map((item) => performanceAsRemark(item, quality.report.mode === "observe"));
  const failedBenchmark = findings.some(blocksPerformance);
  const performanceFailure = quality.outcome === "fail" && quality.report.findings.length > 0
    && quality.report.findings.every(({ metric }) => metric === "performance") && !quality.report.syntaxErrors?.length;
  const passedAdvisory = performanceFailure && !failedBenchmark;
  return {
    ...report,
    outcome: passedAdvisory ? (report.architecture?.failed || report.checks.some(failedCommand) ? "fail" : "pass") : failedBenchmark ? "fail" : report.outcome,
    quality: {
      ...quality, outcome: passedAdvisory ? "pass" : quality.outcome,
      report: { ...quality.report, findings },
    },
  };
}

export function wholeCheckOf(reader: SqlReader, runId: string): WholeCheckReport | undefined {
  const report = readJson(reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [wholeCheckKey(runId)])?.value) as WholeCheckReport | undefined;
  return report && withAdvisoryWholeQuality(report, report.quality);
}

export const replacedOfferKey = (runId: string): string => `pipeline:whole-check:replaced:${runId}`;

export function wasReplacedOffer(reader: SqlReader, runId: string, rev: number | undefined, shown: string | undefined): boolean {
  const value = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [replacedOfferKey(runId)])?.value;
  const previous = readJson(value) as { readonly rev: number; readonly head: string } | undefined;
  return previous != null && previous.rev === rev && (shown === undefined || shown === previous.head);
}
