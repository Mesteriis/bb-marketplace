// «Как расторгнуть», «Как продлить», «Как изменить условия»: three cards right after «Простыми словами», before the risks —
// the status, who has the right, the notice and the form, the steps in plain words, the grounds of termination, the end
// date and automatic renewal, the quoted clauses, what to ask for and the reviewer's verdict. An assessment stored before
// the section existed says so and points to «Оценить заново».
import type { ReactNode } from "react";
import { lifecycleMissing, type LifecyclePart, type StoredLifecycle } from "../../core/contract-review/lifecycle.ts";
import type { StoredVerdict } from "../../core/contract-review/contract.ts";
import { Button } from "../kit/button.tsx";
import { Notice } from "../kit/notice.tsx";
import { lifecycleCards } from "./lifecycle-model.ts";
import { paragraphs } from "./model.ts";
import { Quote, Verdict } from "./parts.tsx";

/** The memo of the section — a file of its own, next to the section it is made of (review of lifecycle, point 3): never
 * among the protocol's buttons. */
function Memo({ busy, ready, exportMemo }: { busy: boolean; ready: boolean; exportMemo(format: "pdf" | "xlsx"): void }) {
  return <section className="ledger-review-block" aria-label="Памятка"><div className="ledger-contract-head"><h3>Расторжение, продление, изменение условий</h3>
    <div className="ledger-review-actions">
      <Button rank="secondary" disabled={busy || !ready} onClick={() => exportMemo("pdf")}>Памятка PDF</Button>
      <Button rank="secondary" disabled={busy || !ready} onClick={() => exportMemo("xlsx")}>Памятка XLSX</Button>
    </div></div>
    <p className="ledger-review-muted">Памятка — для вас: как расторгнуть, продлить и изменить условия, отдельным файлом; в протокол она не входит.</p>
  </section>;
}

export function Lifecycle({ section, verdictOf, reviewMissing, busy, exportMemo, cardAction }: { section: Parameters<typeof lifecycleCards>[0] | null;
  verdictOf(itemId: string): StoredVerdict | null; reviewMissing: boolean; busy: boolean; exportMemo(format: "pdf" | "xlsx"): void;
  /** The quick action of a card and its latest package (actions.tsx). */
  cardAction?(part: LifecyclePart, section: StoredLifecycle): ReactNode }) {
  const memo = <Memo busy={busy} ready={section !== null} exportMemo={exportMemo} />;
  if (!section) return <>{memo}<Notice tone="warning" label="Расторжение, продление, изменение условий">{lifecycleMissing}</Notice></>;
  return <>{memo}{lifecycleCards(section).map(card => <section key={card.part} className="ledger-review-block" aria-label={card.title}>
    <div className="ledger-contract-head"><h3>{card.title}</h3>
      <span className="ledger-review-lifecycle-status" data-status={card.statusKey}>{card.status}</span></div>
    {paragraphs(card.plain).map((text, index) => <p key={index} className="ledger-review-text">{text}</p>)}
    <dl className="ledger-review-lines">{card.lines.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {card.grounds.length > 0 && <><h4>Основания</h4>
      <dl className="ledger-review-lines">{card.grounds.map(([label, value], index) => <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></>}
    {card.clauses.map((row, index) => <Quote key={index} clause={row.clause} text={row.quote} unconfirmed={row.clauseUnconfirmed} />)}
    {card.unquoted && <p className="ledger-review-muted">Цитаты этой части не подтвердились проверкой: сверьте с договором.</p>}
    {card.gaps.length > 0 && <><h4>Чего не хватает и что просить</h4>
      <ul className="ledger-review-bullets">{card.gaps.map(([what, ask], index) => <li key={index}><strong>{what}</strong> — {ask}</li>)}</ul></>}
    <Verdict verdict={verdictOf(card.itemId)} missing={reviewMissing} />
    {cardAction?.(card.part, section)}
  </section>)}</>;
}
