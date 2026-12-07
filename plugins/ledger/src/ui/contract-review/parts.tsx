// Small pieces of the «Юридическая оценка» tab used by its sections: the reviewer's verdict and a quote with its clause.
import { reviewVerdictLabels, type StoredVerdict } from "../../core/contract-review/contract.ts";

export function Verdict({ verdict, missing }: { verdict: StoredVerdict | null; missing: boolean }) {
  if (!verdict) return <p className="ledger-review-verdict" data-verdict="none">Проверяющий: {missing ? "проверка не состоялась" : "вердикта нет"}</p>;
  return <p className="ledger-review-verdict" data-verdict={verdict.verdict}>Проверяющий: {reviewVerdictLabels[verdict.verdict]} — {verdict.note}</p>;
}

export function Quote({ clause, text, unconfirmed }: { clause: string; text: string; unconfirmed?: boolean }) {
  return <blockquote className="ledger-review-quote"><span className="ledger-review-clause">Пункт {clause}{unconfirmed ? " · номер не подтверждён" : ""}</span>{text}</blockquote>;
}
