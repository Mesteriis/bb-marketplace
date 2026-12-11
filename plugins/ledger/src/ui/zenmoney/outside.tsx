// Small slice 20: an own ZenMoney account not bound in Ledger — the owner's answer, its change, and applying it to the
// operations that came earlier through a preview (the count and the sums by month) and the owner's confirmation.
import { useState } from "react";
import type { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { amount } from "../kit/money.ts";

export type OutsideAnswer = "own" | "foreign";
export type OutsidePreview = { operations: number; months: { month: string; currency: string; count: number; inMinor: string; outMinor: string }[]; token: string };
export type OutsideActions = {
  answerOutside(zmAccount: string, answer: OutsideAnswer): Promise<void>;
  previewOutside(zmAccount: string): Promise<OutsidePreview>;
  applyOutside(zmAccount: string, confirmation: string): Promise<number>;
};

export const outsideWords: Record<OutsideAnswer, string> = { own: "Свои деньги вне Ledger", foreign: "Чужой счёт" };
/** The same words inside a sentence («Ledger» keeps its capital). */
const outsideLower: Record<OutsideAnswer, string> = { own: "свои деньги вне Ledger", foreign: "чужой счёт" };
const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;

/** The buttons of the question «Чей это счёт» (the decisions tab). */
export function OutsideQuestion({ zmAccount, title, action, actions }: { zmAccount: string; title: string;
  action: ReturnType<typeof useAction>; actions: OutsideActions }) {
  return <>
    <p className="ledger-zenmoney-muted">До ответа операции считаются как сейчас. Ответ действует на новые операции этого счёта;
      прежние меняются только после предпросмотра и вашего подтверждения (во вкладке «Счета»). Ответ можно изменить.</p>
    <div className="ledger-zenmoney-actions">
      {(["own", "foreign"] as const).map(answer => <Button key={answer} rank={answer === "own" ? "secondary" : "quiet"} disabled={action.busy}
        aria-label={`${outsideWords[answer]}: «${title}»`}
        onClick={() => action.run(async () => { await actions.answerOutside(zmAccount, answer); })}>{outsideWords[answer]}</Button>)}
    </div>
  </>;
}

/** On an answered account (the accounts tab): the answer, its change, and applying it to the earlier operations. */
export function OutsideAnswered({ zmAccount, title, answer, waiting, action, actions }: { zmAccount: string; title: string; answer: OutsideAnswer;
  waiting: number; action: ReturnType<typeof useAction>; actions: OutsideActions }) {
  const [preview, setPreview] = useState<OutsidePreview>();
  const other: OutsideAnswer = answer === "own" ? "foreign" : "own";
  return <span className="ledger-zenmoney-lines" role="group" aria-label={`Ответ по счёту «${title}»`}>
    <span className="ledger-zenmoney-muted">Ответ: {outsideLower[answer]}{answer === "own"
      ? " — переводы с него не доход и не расход" : " — доход и расход как обычно"}.</span>
    {!preview && waiting > 0 && <span className="ledger-zenmoney-muted">
      {`Прежние операции ещё не изменены: ${waiting} (${answer === "own" ? "остаются доходом или расходом" : "остаются переводом"}).`}</span>}
    {preview ? <span className="ledger-zenmoney-lines">
      <span className="ledger-zenmoney-muted">{preview.operations
        ? `Прежних операций изменится: ${preview.operations} (${answer === "own" ? "станут переводом" : "снова доход или расход"}).`
        : "Прежние операции уже соответствуют ответу."}</span>
      {preview.months.map(row => <span key={`${row.month}|${row.currency}`} className="ledger-zenmoney-muted">
        {`${monthText(row.month)} · ${row.count} · пришло ${amount(row.inMinor, row.currency)} · ушло ${amount(row.outMinor, row.currency)}`}</span>)}
      <span className="ledger-zenmoney-actions">
        {preview.operations > 0 && <Button rank="primary" disabled={action.busy}
          onClick={() => action.run(async () => { await actions.applyOutside(zmAccount, preview.token); setPreview(undefined); })}>Подтвердить</Button>}
        <Button rank="quiet" disabled={action.busy} onClick={() => setPreview(undefined)}>Закрыть</Button>
      </span>
    </span> : <span className="ledger-zenmoney-actions">
      <Button rank="secondary" disabled={action.busy}
        onClick={() => action.run(async () => { setPreview(await actions.previewOutside(zmAccount)); })}>Применить к прежним операциям</Button>
      <Button rank="quiet" disabled={action.busy} aria-label={`Изменить ответ по «${title}»: ${outsideLower[other]}`}
        onClick={() => action.run(async () => { await actions.answerOutside(zmAccount, other); })}>Изменить: {outsideLower[other]}</Button>
    </span>}
  </span>;
}
