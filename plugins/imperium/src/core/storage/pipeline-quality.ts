import { z } from "zod";
import { blocksMeasurement, blocksPerformance, hasRequiredProfileGap, performanceAsRemark, qualityReportSchema, type QualityFinding } from "../domain/quality-report.ts";
import { limitQualityReport } from "../domain/quality-report-limits.ts";
import type { QualityDecision } from "../ports/pipeline-quality.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const storedSchema = qualityReportSchema.extend({ blocked: z.array(z.string()), blockedTotal: z.int().nonnegative().optional(), returned: z.boolean().optional() });

export function decodedQuality(json: string | null): z.output<typeof storedSchema> | undefined {
  if (json === null) return undefined;
  try {
    const report = storedSchema.parse(JSON.parse(json));
    return { ...report, findings: report.findings.map((item) => performanceAsRemark(item, report.mode === "observe")) };
  } catch {
    return undefined;
  }
}

/** В схеме проверки fail закрывает запуск без успеха. У шага качества отчёт отличает пропуск от возврата. */
export function qualityCheckOutcome(outcome: "pass" | "fail" | null, report: string | null) {
  if (outcome !== "fail") return outcome;
  const stored = decodedQuality(report);
  if (stored?.status === "unmeasured") return "unmeasured";
  if (!stored || !onlyPerformanceBlocked(stored)) return "fail";
  return stored.unmeasured.some((gap) => blocksMeasurement(stored, gap)) ? "unmeasured" : "pass";
}

function onlyPerformanceBlocked(report: z.output<typeof storedSchema>): boolean {
  if (report.blocked.length === 0 || (report.blockedTotal ?? 0) > report.blocked.length || report.syntaxErrors?.length) return false;
  const performanceIds = new Set(report.findings.filter((item) => item.metric === "performance" && !blocksPerformance(item)).map(({ id }) => id));
  return report.blocked.every((id) => performanceIds.has(id));
}

export interface QualityCheckKey {
  readonly task_id: string;
  readonly round: number;
  readonly step: number;
}

const args = ({ task_id, step, round }: QualityCheckKey) => [task_id, step, round] as const;

const STORED_FINDINGS_LIMIT = 500;

function reportForStorage(decision: QualityDecision) {
  const blockers = new Set(decision.blocked);
  const stored = limitQualityReport(decision.report, STORED_FINDINGS_LIMIT, blockers);
  const ids = new Set(stored.findings.map(({ id }) => id));
  const blocked = decision.blocked.filter((id) => ids.has(id));
  return {
    ...stored, blocked,
    ...(blockers.size > blocked.length ? { blockedTotal: blockers.size } : {}),
    ...(decision.outcome === "unmeasured" ? { status: "unmeasured" as const } : {}),
  };
}

/** Запись устаревает при новом запуске, смене круга или вершины. Исход и отчёт записываются вместе. */
export function saveQualityResult(tx: Tx, key: QualityCheckKey, startedAt: number, decision: QualityDecision, now: number): boolean {
  const stored = reportForStorage(decision);
  const report = cleanerOf(tx)?.record(stored) ?? stored;
  // Обязательный профиль качества оставляет шаг открытым, но причина видна и после перезапуска.
  const outcome = decision.outcome === "unmeasured" ? hasRequiredProfileGap(decision.report) ? null : "fail" : decision.outcome;
  return tx.run(
    `UPDATE pipeline_check SET outcome = ?, report_json = ?, finished_at = ?, rev = rev + 1, updated_at = ?
      WHERE task_id = ? AND step = ? AND round = ? AND started_at = ? AND commit_sha = ? AND outcome IS NULL
      AND EXISTS (SELECT 1 FROM pipeline_card c WHERE c.task_id = pipeline_check.task_id
        AND c.round = pipeline_check.round AND c.head_commit = pipeline_check.commit_sha)`,
    [outcome, JSON.stringify(report), outcome === null ? null : now, now, ...args(key), startedAt, decision.report.head],
  ).changes === 1;
}

export function recordQualityReturn(tx: Tx, key: QualityCheckKey): void {
  tx.run(`UPDATE pipeline_check SET report_json = json_set(report_json, '$.returned', json('true'))
    WHERE task_id = ? AND step = ? AND round = ? AND outcome = 'fail' AND report_json IS NOT NULL`, args(key));
}

export function priorQualityReturns(reader: SqlReader, { task_id, step, round }: QualityCheckKey): string[][] {
  return reader.all<{ report_json: string | null }>(
    "SELECT report_json FROM pipeline_check WHERE task_id = ? AND step = ? AND round < ? AND outcome = 'fail' ORDER BY round", [task_id, step, round],
  ).flatMap(({ report_json }) => {
    const found = decodedQuality(report_json);
    return found?.returned === true ? [found.blocked] : [];
  });
}

export function readQuality(reader: SqlReader, taskId: string, round: number, step?: number): z.output<typeof storedSchema> | undefined {
  const rows = reader.all<{ report_json: string }>(
    "SELECT report_json FROM pipeline_check WHERE task_id = ? AND round = ? AND step = coalesce(?, step) AND report_json IS NOT NULL ORDER BY step",
    [taskId, round, step ?? null],
  );
  for (const row of rows) {
    const report = decodedQuality(row.report_json);
    if (report !== undefined) return report;
  }
  return undefined;
}

export function blockedFindings(reader: SqlReader, key: QualityCheckKey): QualityFinding[] {
  const report = readQuality(reader, key.task_id, key.round, key.step);
  return report?.findings.filter((item) => report.blocked.includes(item.id)) ?? [];
}
