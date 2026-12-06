// The protocol of disagreements: the assessment's items with the owner's decisions — include (the default), exclude, or
// the owner's own wording kept apart from the model's — and the reviewer's verdict beside each.
import type { AssessmentBody, StoredDecision, StoredVerdict } from "./contract.ts";

export type ProtocolItem = { itemId: string; clause: string; counterparty: string; proposed: string; proposedRu: string; modelProposed: string;
  reason: string; state: "include" | "exclude"; own: boolean; verdict: StoredVerdict | null;
  /** The text has no recognizable numbering: the clause is the model's word, not tied to the quote by the code. */
  clauseUnconfirmed: boolean };

/** The footnote of a clause the code could not confirm (screen, PDF, XLSX). */
export const unconfirmedNote = "* номер пункта указан моделью, сверьте";

export function protocolItems(assessment: AssessmentBody, decisions: readonly Pick<StoredDecision, "itemId" | "state" | "ownerText">[],
  verdicts: Readonly<Record<string, StoredVerdict>>): ProtocolItem[] {
  const decided = new Map(decisions.map(row => [row.itemId, row]));
  return assessment.disagreements.map(row => {
    const decision = decided.get(row.id);
    const own = decision?.ownerText ?? null;
    return { itemId: row.id, clause: row.clause, counterparty: row.quote, proposed: own ?? row.proposed, proposedRu: own === null ? row.proposedRu : "",
      modelProposed: row.proposed, reason: row.reason, state: decision?.state ?? "include", own: own !== null, verdict: verdicts[row.id] ?? null,
      clauseUnconfirmed: row.clauseUnconfirmed === true };
  });
}

/** The rows that go into the exported protocol: the included items, numbered from 1. */
export function protocolRows(assessment: AssessmentBody, decisions: readonly Pick<StoredDecision, "itemId" | "state" | "ownerText">[],
  verdicts: Readonly<Record<string, StoredVerdict>>) {
  return protocolItems(assessment, decisions, verdicts).filter(row => row.state === "include").map((row, index) => ({ ...row, number: index + 1 }));
}
