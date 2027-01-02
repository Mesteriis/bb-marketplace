import { ruleExamplesFit } from "./project-rule-brief.ts";
import { reviewAnswerExample, type ReviewFinding } from "../../domain/review-finding.ts";
import { readFindings } from "../../storage/review-findings.ts";
import { ruleRefBrief } from "../../storage/project-rule-findings.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { lastTaskReport } from "../../storage/task-report.ts";
import type { PipelineCard } from "./types.ts";

function excerpt(text: string, limit: number): string {
  const signs = [...text.trim().replace(/\s+/gu, " ")];
  return signs.length <= limit ? signs.join("") : signs.slice(0, limit - 1).join("") + "…";
}

function line(finding: ReviewFinding, reviewing: boolean): string {
  const place = `№${finding.no} ${excerpt(finding.place, 100)}`;
  const problem = reviewing ? `${excerpt(finding.problem, 120)} → ` : "";
  return `${place} — ${problem}${excerpt(finding.need, 160)}`;
}

export function returnedFindings(reader: SqlReader, card: PipelineCard): string[] {
  const open = readFindings(reader, card.task_id).filter(finding => finding.state === "open");
  return open.length ? [`Открытые замечания:\n${open.map(finding => line(finding, false)).join("\n")}`] : [];
}

function previousDiff(reader: SqlReader, card: PipelineCard, subject: PipelineCard): string[] {
  const previous = reader.get<{ head: string }>(`
    SELECT reviewed_head AS head FROM pipeline_card WHERE subject_task_id=? AND kind='verify' AND step=?
      AND round<? AND verdict IS NOT NULL AND reviewed_head IS NOT NULL ORDER BY round DESC LIMIT 1`,
    [subject.task_id, card.step, card.round]);
  if (!previous || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(previous.head)) return [];
  return [`Коммит прежней проверки: ${previous.head}. Сверь изменения: git diff ${previous.head}..HEAD`];
}

export function reviewFindingsBrief(reader: SqlReader, card: PipelineCard, subject: PipelineCard) {
  const findings = readFindings(reader, subject.task_id);
  if (!findings.length) return { data: [], rules: [] };
  const open = findings.filter(finding => finding.state === "open");
  const own = open.filter(finding => finding.step === card.step && finding.round < card.round);
  const others = open.filter(finding => finding.step !== card.step);
  const closed = findings.length - open.length;
  const summary = lastTaskReport(reader, subject.task_id)?.summary;
  const refs = own.length ? ruleRefBrief(reader, card.task_id) : undefined;
  const examples = refs && ruleExamplesFit(reader, card, refs) ? refs : undefined;
  return {
    data: [
      ...own.map(finding => line(finding, true)),
      ...(others.length ? [`Открытые замечания других шагов (справочно):\n${others.map(finding => line(finding, true)).join("\n")}`] : []),
      ...(closed ? [`Закрытых замечаний: ${closed}.`] : []),
      ...(summary ? [`Автор утверждает: ${excerpt(summary, 180)}`] : []),
    ],
    rules: own[0] === undefined ? [] : [...previousDiff(reader, card, subject),
      `На каждый открытый номер твоего шага (${own.map(({ no }) => no).join(", ")}) дай payload.answers: fixed (обязательно укажи, где исправлено), open или withdrawn (обязательно объясни, почему снято). Для pass нужны fixed или withdrawn по всем номерам. Пример: ${reviewAnswerExample(own[0].no)}.`,
    ],
    examples,
  };
}
