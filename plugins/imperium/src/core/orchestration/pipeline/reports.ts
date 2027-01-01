// Что исполнитель сам сказал о своей работе (живой прогон T1575): последний отчёт нынешней попытки задачи. Не сделанное —
// возврат с его же словами; не проверенное — проверяющему и в итог, владельца об этом не спрашивают.
import type { SqlReader } from "../../storage/sql-port.ts";
import { lastTaskReport, parseStoredReport, type Report } from "../../storage/task-report.ts";
import { DISPUTE_ROUNDS } from "./research.ts";

const GAVE_UP: ReadonlySet<string> = new Set(["fail", "blocked"]);
const UNCHECKED: ReadonlySet<string> = new Set(["inconclusive", "not_run"]);
/** Слова исполнителя входят в поручение, замечание возврата и итог только началом. */
const WORDS = 1_000;
/** Предел слов исполнителя в параметрах вопроса владельцу. */
const NOTE = 500;

const said = (reader: SqlReader, taskId: string, results: ReadonlySet<string>): string | undefined => {
  const report = lastTaskReport(reader, taskId);
  return report === undefined || !results.has(report.result) ? undefined : (report.summary ?? "без пояснения").slice(0, WORDS);
};

/**
 * Последний отчёт нынешней попытки каждой задачи. Одним чтением: по задаче журнал не индексирован.
 */
export function reportsFor(reader: SqlReader, taskIds: readonly string[]): ReadonlyMap<string, Report> {
  if (taskIds.length === 0) return new Map();
  const rows = reader.all<{ task: string; payload: string }>(
    "SELECT t.id AS task, e.payload_json AS payload FROM event e JOIN task t ON t.id = json_extract(e.payload_json, '$.task_id') " +
      "AND t.current_attempt_id = json_extract(e.payload_json, '$.attempt_id') " +
      `WHERE e.action = 'result.report' AND e.result = 'ok' AND t.id IN (${taskIds.map(() => "?").join(", ")}) ORDER BY e.seq`, taskIds,
  );
  return new Map(rows.map(({ task, payload }) => [task, parseStoredReport(payload)]));
}

export const reportFailure = (report: Report | undefined): string | undefined =>
  report !== undefined && GAVE_UP.has(report.result) ? (report.summary ?? "без пояснения").slice(0, WORDS) : undefined;

/** Нынешняя попытка задачи отчиталась. */
export const hasReported = (reader: SqlReader, taskId: string): boolean => lastTaskReport(reader, taskId) !== undefined;

export const questionWords = (words: string): string => words.slice(0, NOTE);

/** Последние слова исполнителя о задаче — для вопроса владельцу. */
export function lastWords(reader: SqlReader, taskId: string): string | undefined {
  const summary = lastTaskReport(reader, taskId)?.summary;
  return summary == null ? undefined : questionWords(summary);
}
/** Исполнитель сообщил, что проверил не всё. */
export const unchecked = (reader: SqlReader, taskId: string): string | undefined => said(reader, taskId, UNCHECKED);

interface Objection {
  readonly number: number;
  readonly text: string;
}

function objectionsOf(summary: string): ReadonlyMap<number, string> {
  const found = new Map<number, string>();
  for (const line of summary.split(/\r?\n/)) {
    const hit = /^\s*([1-3])[.):]\s+(\S.*)\s*$/.exec(line);
    if (hit === null) continue;
    const number = Number(hit[1]);
    if (!found.has(number)) found.set(number, [...hit[2]!.trim()].slice(0, NOTE).join(""));
  }
  return found;
}

/** Закрытая карточка расходует раунд. Уточнения заменяют только номера из первого принятого мнения. */
export function discussionReport(reader: SqlReader, runId: string, stageKey: string): { rounds: number; objections: Objection[] } {
  const closed = reader.all<{ id: string; phase: string }>(
    "SELECT t.id, t.phase FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ? AND c.stage_key = ? " +
    "AND c.kind = 'work' AND t.phase IN ('accepted', 'cancelled', 'archived') ORDER BY c.round, c.no", [runId, stageKey],
  );
  const ids = closed.filter(({ phase }) => phase === "accepted").map(({ id }) => id);
  const reports = reportsFor(reader, ids);
  const opinions = ids.map((id) => reports.get(id)).filter((report) => report?.result === "pass" && report.summary?.trim())
    .slice(0, DISPUTE_ROUNDS).map((report) => objectionsOf(report!.summary!));
  const [first, second] = opinions;
  const objections = [...first ?? []].sort(([a], [b]) => a - b).map(([number, text]) => ({ number, text: second?.get(number) ?? text }));
  return { rounds: closed.length, objections };
}

/** Успех требует воспроизведения и регрессии. Замер без пары чисел и условий не подтверждает результат. */
export function specialistReportFault(report: Report | undefined, what: string | null): string | undefined {
  if (report?.result !== "pass") return report?.summary ?? "Специалист не сдал положительный отчёт";
  const diagnosis = report.diagnosis;
  if (!diagnosis?.reproduced) return "Специалист не подтвердил воспроизведение";
  if (!diagnosis.cause || !diagnosis.fix || !diagnosis.regression) return "В отчёте специалиста нет причины, правки или регрессионной проверки";
  const performance = diagnosis.performance;
  if (performance === undefined && !/(?:производительност|задержк[аиу]|\d+\s*(?:мс|ms)(?:\s|$|[.,]))/iu.test(what ?? "")) return undefined;
  return performanceFault(performance);
}

function performanceFault(performance: NonNullable<Report["diagnosis"]>["performance"]): string | undefined {
  if (!performance?.conditions || !performance.unit || performance.before === undefined || performance.after === undefined) {
    return "Замер специалиста неполон: нужны одинаковые условия, единица, «до» и «после»";
  }
  return undefined;
}
