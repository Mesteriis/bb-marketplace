import type { CheckDigest } from "../domain/check-digest.ts";
import { blocksPerformance, performanceAsRemark, type QualityReport } from "../domain/quality-report.ts";
import { currentProjectSetting, projectCheckClearedByOwner, shownProjectSetting } from "./project-passport.ts";
import { ruleCommands } from "./project-rules.ts";
import { requirementBasis } from "./pipeline-requirement-facts.ts";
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
  readonly missing?: boolean;
  readonly changedPaths?: readonly string[];
}

export interface ProjectCommandEvidence {
  readonly head: string;
  readonly command?: string;
  readonly exitCode: number | null;
  readonly summary: string;
  readonly changedPaths?: readonly string[];
  readonly unavailable?: string;
  readonly signals?: readonly ("network" | "program")[];
  readonly targetMissing?: boolean;
}

export interface ProjectCheckEvidence {
  readonly command: string;
  readonly source: string;
  readonly outcome: "pass" | "fail" | "preexisting" | "unavailable";
  readonly reason?: string;
  readonly sourceRefs?: CheckCommand["sourceRefs"];
  readonly candidate: ProjectCommandEvidence;
  readonly baseline?: ProjectCommandEvidence;
}

export type RuleCheckEvidence = ProjectCheckEvidence & { readonly ids: string[] };

export type WholeCommandResult = CheckCommand & CommandResult & {
  readonly displayCommand?: string;
  readonly previousFailures?: readonly string[];
};

export interface WholeCheckReport {
  readonly runId: string;
  readonly candidateHead: string;
  readonly basis?: string;
  readonly tailHash?: string;
  readonly outcome: "pass" | "fail";
  readonly projectCheck?: ProjectCheckEvidence;
  readonly ruleChecks?: readonly RuleCheckEvidence[];
  readonly projectSetting?: string;
  readonly architecture?: { readonly failed: boolean; readonly note: string };
  readonly quality?: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly outcome: "pass" | "fail" | "unmeasured";
    readonly report: QualityReport;
  };
  readonly checks: readonly WholeCommandResult[];
}

export const wholeCheckKey = (runId: string): string => `pipeline:whole-check:${runId}`;

export const failedCommand = ({ exitCode, timedOut }: CommandResult): boolean => exitCode !== 0 || timedOut;

export const failedWholeCommand = (check: WholeCommandResult): boolean => failedCommand(check) && !check.previousFailures?.length;

export function failedProjectCheck(report: WholeCheckReport): ProjectCheckEvidence | undefined {
  return [report.projectCheck, ...(report.ruleChecks ?? [])].find(check => check?.outcome === "fail");
}

export function ruleChecksCurrent(reader: SqlReader, runId: string, report: WholeCheckReport | undefined): boolean {
  const measured = report?.ruleChecks?.map(({ command, ids }) => ({ command, ids })) ?? [];
  return JSON.stringify(ruleCommands(reader, runId)) === JSON.stringify(measured);
}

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
    outcome: passedAdvisory ? (report.architecture?.failed || failedProjectCheck(report) !== undefined || report.checks.some(failedWholeCommand) ? "fail" : "pass") : failedBenchmark ? "fail" : report.outcome,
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


interface OfferedProjectCheck {
  readonly campaign_id: string;
  readonly project_id: string;
  readonly wait_reason: string | null;
  readonly wait_params_json: string | null;
  readonly result_head: string | null;
}

function offeredReport(reader: SqlReader, run: OfferedProjectCheck, report: WholeCheckReport | undefined) {
  const head = run.result_head;
  if (run.wait_reason !== "result_ready" || !head || !report) return undefined;
  const params = readJson(run.wait_params_json) as Readonly<Record<string, unknown>> | undefined;
  const bound = report.outcome === "pass" ? params?.checkedResultHead === head && params.checkedHead === report.candidateHead
    : params?.asIsResultHead === head && params.wholeCheckHead === report.candidateHead;
  return bound && report.basis === requirementBasis(reader, run.campaign_id) ? { report, params } : undefined;
}

export function projectCheckAtOffer(reader: SqlReader, run: OfferedProjectCheck,
  report: WholeCheckReport | undefined): ProjectCheckEvidence | undefined {
  const offer = offeredReport(reader, run, report);
  const check = offer?.report.projectCheck;
  if (!offer || !check || check.candidate.head !== offer.report.candidateHead) return undefined;
  const current = currentProjectSetting(reader, run.project_id);
  if (current === "off" || current !== shownProjectSetting(report) || (offer.params?.projectSetting !== undefined && offer.params.projectSetting !== current)) return undefined;
  if (check.outcome === "pass" && check.command && current === "auto" && projectCheckClearedByOwner(reader, run.project_id)) return undefined;
  return check;
}

export function ruleChecksAtOffer(reader: SqlReader, run: OfferedProjectCheck, report: WholeCheckReport | undefined) {
  if (!report?.ruleChecks?.length || !offeredReport(reader, run, report) || !ruleChecksCurrent(reader, run.campaign_id, report)) return undefined;
  return report.ruleChecks;
}
