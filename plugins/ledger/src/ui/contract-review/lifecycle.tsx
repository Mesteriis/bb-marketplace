// «Как расторгнуть», «Как продлить», «Как изменить условия»: three cards right after «Простыми словами», before the risks —
// the status, who has the right, the notice and the form, the steps in plain words, the grounds of termination, the end
// date and automatic renewal, the quoted clauses, what to ask for and the reviewer's verdict. An assessment stored before
// the section existed says so and points to «Оценить заново».
import { lifecycleMissing } from "../../core/contract-review/lifecycle.ts";
import type { StoredVerdict } from "../../core/contract-review/contract.ts";
import { Notice } from "../kit/notice.tsx";
import { lifecycleCards } from "./lifecycle-model.ts";
import { paragraphs } from "./model.ts";
import { Quote, Verdict } from "./parts.tsx";

export function Lifecycle({ section, verdictOf, reviewMissing }: { section: Parameters<typeof lifecycleCards>[0] | null;
  verdictOf(itemId: string): StoredVerdict | null; reviewMissing: boolean }) {
  if (!section) return <Notice tone="warning" label="Расторжение, продление, изменение условий">{lifecycleMissing}</Notice>;
  return <>{lifecycleCards(section).map(card => <section key={card.part} className="ledger-review-block" aria-label={card.title}>
    <div className="ledger-contract-head"><h3>{card.title}</h3>
      <span className="ledger-review-lifecycle-status" data-status={card.statusKey}>{card.status}</span></div>
    {paragraphs(card.plain).map((text, index) => <p key={index} className="ledger-review-text">{text}</p>)}
    <dl className="ledger-review-lines">{card.lines.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {card.grounds.length > 0 && <><h4>Основания</h4>
      <dl className="ledger-review-lines">{card.grounds.map(([label, value], index) => <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></>}
    {card.clauses.map((row, index) => <Quote key={index} clause={row.clause} text={row.quote} />)}
    {card.unquoted && <p className="ledger-review-muted">Цитаты этой части не подтвердились проверкой: сверьте с договором.</p>}
    {card.gaps.length > 0 && <><h4>Чего не хватает и что просить</h4>
      <ul className="ledger-review-bullets">{card.gaps.map(([what, ask], index) => <li key={index}><strong>{what}</strong> — {ask}</li>)}</ul></>}
    <Verdict verdict={verdictOf(card.itemId)} missing={reviewMissing} />
  </section>)}</>;
}
