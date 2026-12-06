// What the agents send, checked by code and never trusted: the arguments through the strict schema with errors an agent
// can act on, then every «verbatim quote» against the masked text the agent was given and every clause number against
// the same text. An item with a quote or a clause that is not there is dropped whole and named in the run's journal by
// kind, position and reason. Norms get Ledger's own mark «по памяти — сверить».
import { readBase, type Read } from "../agent-arguments.ts";
import {
  assessmentArguments, normMark, reviewArguments, type AssessmentArguments, type AssessmentBody, type RejectedItem, type ReviewArguments,
} from "./contract.ts";
import { onlyLabels } from "./masking.ts";
import { checkClause, containsQuote, quoteLongEnough } from "./text.ts";

const lists = ["terms", "risks", "missing", "disagreements", "norms"];
const objects = ["parties", "questions"];

export function readAssessmentArguments(input: unknown): Read<AssessmentArguments> {
  return readBase(assessmentArguments, input, lists, objects);
}

export function readReviewArguments(input: unknown): Read<ReviewArguments> {
  return readBase(reviewArguments, input, "verdicts");
}

/** «—» or nothing: a term without a clause of its own (the parties, the subject in the preamble). */
const noClause = (clause: string) => !clause.trim() || /^[-—–]+$/u.test(clause.trim());

export function screenAssessment(input: AssessmentArguments, text: string): { assessment: AssessmentBody; rejected: RejectedItem[] } {
  const rejected: RejectedItem[] = [];
  function keep<T extends { clause: string; quote: string }>(kind: RejectedItem["kind"], rows: readonly T[], prefix: string, clauseOptional = false) {
    const kept: (T & { id: string; clauseUnconfirmed?: true })[] = [];
    rows.forEach((row, index) => {
      if (!quoteLongEnough(row.quote) || onlyLabels(row.quote)) return rejected.push({ kind, index, reason: "цитата слишком короткая" });
      if (!containsQuote(text, row.quote)) return rejected.push({ kind, index, reason: "цитата не найдена" });
      if (clauseOptional && noClause(row.clause)) return kept.push({ ...row, id: `${prefix}-${kept.length + 1}` });
      const check = checkClause(text, row.clause, row.quote);
      if (check === "not_found") return rejected.push({ kind, index, reason: "пункт не найден" });
      if (check === "elsewhere") return rejected.push({ kind, index, reason: "цитата не из этого пункта" });
      kept.push({ ...row, id: `${prefix}-${kept.length + 1}`, ...check === "unconfirmed" ? { clauseUnconfirmed: true as const } : {} });
    });
    return kept;
  }
  const terms = keep("terms", input.terms, "term", true);
  const risks = keep("risks", input.risks, "risk");
  const disagreements = keep("disagreements", input.disagreements, "item");
  return {
    assessment: { summary: input.summary, parties: input.parties, terms, risks, missing: input.missing, disagreements, questions: input.questions,
      norms: input.norms.map(row => ({ ...row, mark: normMark })) },
    rejected,
  };
}
