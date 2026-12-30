import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface ReviewLocation {
  readonly anchor: string;
  readonly pathHash: string;
}

interface SavedReport {
  readonly planRound: number;
  readonly report: unknown;
  readonly masked: number;
  readonly anchors?: Readonly<Record<string, ReviewLocation>>;
}

interface ReportEntry extends SavedReport {
  readonly taskId: string;
  readonly partKey: string | null;
}

type ReportWrite = SavedReport & { readonly taskId: string; readonly cardRound: number };

/** У отчёта, как и у разметки, один принятый снимок на круг карточки. */
export function saveIntroductionReport(tx: Tx, input: ReportWrite): void {
  const { taskId, cardRound, ...document } = input;
  tx.run("UPDATE pipeline_card SET plan_json = ?, plan_round = ? WHERE task_id = ? AND round = ?",
    [JSON.stringify(document), cardRound, taskId, cardRound]);
}

export function readIntroductionReportEntries(reader: SqlReader, runId: string, stageKey: string, planRound: number): readonly ReportEntry[] {
  return reader.all<{ task_id: string; plan_key: string | null; plan_json: string }>(
    `SELECT c.task_id, c.plan_key, c.plan_json FROM pipeline_card c JOIN task t ON t.id = c.task_id
     WHERE c.campaign_id = ? AND c.stage_key = ? AND c.kind = 'work' AND t.phase = 'accepted'
     AND c.plan_round = c.round AND c.plan_json IS NOT NULL AND
       ((c.stage_key = 'ex-split' AND c.round = ?) OR json_extract(c.plan_json, '$.planRound') = ?)
     ORDER BY c.no, c.task_id`, [runId, stageKey, planRound, planRound],
  ).map(({ task_id: taskId, plan_key: partKey, plan_json }) => {
    const document = JSON.parse(plan_json) as SavedReport;
    return { taskId, partKey, ...(stageKey === "ex-split" ? { planRound, report: document, masked: 0 } : document) };
  });
}

export function readIntroductionReports(reader: SqlReader, runId: string, stageKey: string, planRound: number): readonly { partKey: string | null; report: unknown }[] {
  return readIntroductionReportEntries(reader, runId, stageKey, planRound).map(({ partKey, report }) => ({ partKey, report }));
}

export function reviewMergeAbandoned(reader: SqlReader, runId: string, planRound: number): boolean {
  return reader.get(`SELECT 1 FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.campaign_id = ? AND c.stage_key = 'ex-merge' AND t.phase = 'cancelled'
    AND c.plan_round = c.round AND json_extract(c.plan_json, '$.planRound') = ?
    AND json_extract(c.plan_json, '$.report.abandoned') = 1`, [runId, planRound]) !== undefined;
}

export function readReviewMergePacket(reader: SqlReader, taskId: string, cardRound: number, planRound: number): readonly string[] | undefined {
  const found = reader.get<{ ids: string }>(`SELECT json_extract(plan_json, '$.report.packet') AS ids FROM pipeline_card
    WHERE task_id = ? AND stage_key = 'ex-merge' AND round = ? AND plan_round = round
    AND json_extract(plan_json, '$.planRound') = ? AND json_type(plan_json, '$.report.packet') = 'array'`,
    [taskId, cardRound, planRound]);
  return found === undefined ? undefined : JSON.parse(found.ids) as string[];
}
