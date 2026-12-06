import { useState } from "react";
import type { AmendmentPreview, VatQuarterView } from "../../core/spain-tax/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";

export type AmendmentInput = { model: "303" | "349"; year: number; quarter: number };
type Record = AmendmentInput & { filedOn: string; resultMinor: string | null; confirmation: string };

/** The periods whose filed 303 or 349 lacks documents shown in this quarter (review 6 of the K1 audit). */
export function amendmentsOf(view: VatQuarterView): AmendmentInput[] {
  const seen = new Map<string, AmendmentInput>();
  for (const row of view.complementary ?? []) seen.set(`303:${row.year}:${row.quarter}`, { model: "303", year: row.year, quarter: row.quarter });
  for (const row of view.form349.complementary ?? []) {
    const quarter = Number(row.period[0]);
    seen.set(`349:${row.year}:${quarter}`, { model: "349", year: row.year, quarter });
  }
  return [...seen.values()];
}

const euros = (text: string) => {
  const clean = text.replace(/\s/gu, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/u.test(clean)) return null;
  const [whole, cents = ""] = clean.replace("-", "").split(".");
  const minor = BigInt(whole) * 100n + BigInt(cents.padEnd(2, "0"));
  return (clean.startsWith("-") && minor !== 0n ? "-" : "") + minor.toString();
};

/**
 * «Rectificativa подана» (303) / «Complementaria подана» (349): the day and the result of the rectificativa, the preview of
 * the documents it files, then the record — written once, its documents joining the period's composition.
 */
export function AmendmentBlock({ periods, previewAmendment, recordAmendment }: { periods: readonly AmendmentInput[];
  previewAmendment(input: AmendmentInput): Promise<AmendmentPreview>; recordAmendment(input: Record): Promise<void> }) {
  if (!periods.length) return null;
  return <section className="ledger-spain-tax-block" aria-label="Исправление поданных деклараций">
    <h2>Исправление поданных деклараций</h2>
    <p className="ledger-spain-tax-muted">Документы, которых нет в поданной форме своего периода, подаются за тот период: 303 — autoliquidación rectificativa
      (та же 303 с отметкой rectificativa, Orden HAC/819/2024; ст. 120.3 и 122.2 LGT, ст. 74 bis RIVA), 349 — complementaria. Возможна надбавка за просрочку
      (ст. 27 LGT) — уточните у бухгалтера. Когда подадите, запишите это здесь.</p>
    {periods.map(period => <AmendmentRow key={`${period.model}:${period.year}:${period.quarter}`} period={period} previewAmendment={previewAmendment}
      recordAmendment={recordAmendment} />)}
  </section>;
}

function AmendmentRow({ period, previewAmendment, recordAmendment }: { period: AmendmentInput;
  previewAmendment(input: AmendmentInput): Promise<AmendmentPreview>; recordAmendment(input: Record): Promise<void> }) {
  const name = `${period.model} за ${["I", "II", "III", "IV"][period.quarter - 1]} квартал ${period.year}`;
  const kind = period.model === "303" ? "Rectificativa" : "Complementaria";
  const [day, setDay] = useState<string>();
  const [result, setResult] = useState("");
  const [preview, setPreview] = useState<AmendmentPreview>();
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string }>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };
  const resultMinor = period.model === "303" && result.trim() ? euros(result) : null;
  return <section aria-label={`${kind} ${name}`} className="ledger-spain-tax-amendment">
    <h3>{kind} {name}</h3>
    <div className="ledger-spain-tax-filing">
      <DateField label="Дата подачи (на форме)" value={day} onChange={value => { setDay(value); setPreview(undefined); }} />
      {period.model === "303" && <label>Результат (casilla 71), €
        <input inputMode="decimal" value={result} onChange={event => setResult(event.target.value)} aria-invalid={Boolean(result.trim()) && resultMinor === null} />
      </label>}
      <Button disabled={busy} onClick={() => void run(async () => { setMessage(undefined); setPreview(await previewAmendment(period)); })}>Показать документы</Button>
    </div>
    {preview && <>
      <ul className="ledger-spain-tax-list" aria-label={`Документы ${kind.toLowerCase()} ${name}`}>{preview.documents.map(row =>
        <li key={row.key}>{formatDay(row.date)} · {row.title}: база {amount(row.baseMinor, "EUR")}{period.model === "303" ? `, IVA ${amount(row.vatMinor, "EUR")}` : ""}</li>)}</ul>
      {period.model === "303" && <p>Квота по документам: {amount(preview.quotaMinor, "EUR")}.</p>}
      <Button rank="primary" disabled={busy || !day || (Boolean(result.trim()) && resultMinor === null)} onClick={() => void run(async () => {
        await recordAmendment({ ...period, filedOn: day!, resultMinor, confirmation: preview.token });
        setPreview(undefined);
        setMessage({ tone: "info", text: `${kind} ${name} записана.` });
      })}>Записать: {kind.toLowerCase()} подана</Button>
    </>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </section>;
}

export type AmendmentFixInput = AmendmentInput & { n: number; filedOn: string; resultMinor: string | null };
export type AmendmentFixPlan = { before: { filedOn: string; resultMinor: string | null }; after: { filedOn: string; resultMinor: string | null }; token: string;
  unchanged: boolean; warning: string | null };

/**
 * The rectificativas recorded for this quarter (review 7): a day or a result written by mistake is corrected by an explicit
 * action — what it was and what it becomes, then the correction; the values before stay in the journal.
 */
export function RecordedAmendments({ year, quarter, amendments, previewAmendmentFix, fixAmendment }: { year: number; quarter: number;
  amendments: NonNullable<VatQuarterView["amendments"]>; previewAmendmentFix(input: AmendmentFixInput): Promise<AmendmentFixPlan>;
  fixAmendment(input: AmendmentFixInput & { confirmation: string }): Promise<void> }) {
  if (!amendments.length) return null;
  return <section className="ledger-spain-tax-block" aria-label="Записанные исправления">
    <h2>Записанные исправления</h2>
    {amendments.map(row => <FixRow key={`${row.model}:${row.n}`} period={{ model: row.model, year, quarter }} row={row} previewAmendmentFix={previewAmendmentFix}
      fixAmendment={fixAmendment} />)}
  </section>;
}

function FixRow({ period, row, previewAmendmentFix, fixAmendment }: { period: AmendmentInput; row: NonNullable<VatQuarterView["amendments"]>[number];
  previewAmendmentFix(input: AmendmentFixInput): Promise<AmendmentFixPlan>; fixAmendment(input: AmendmentFixInput & { confirmation: string }): Promise<void> }) {
  const kind = row.model === "303" ? "Rectificativa" : "Complementaria";
  const name = `${kind} ${row.model} № ${row.n}`;
  const [day, setDay] = useState<string | undefined>(row.filedOn);
  const [result, setResult] = useState(row.resultMinor === null ? "" : (Number(row.resultMinor) / 100).toFixed(2).replace(".", ","));
  const [plan, setPlan] = useState<AmendmentFixPlan>();
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string }>();
  const resultMinor = row.model === "303" && result.trim() ? euros(result) : null;
  const input = (): AmendmentFixInput => ({ ...period, n: row.n, filedOn: day!, resultMinor });
  const value = (item: { filedOn: string; resultMinor: string | null }) => `${formatDay(item.filedOn)}${item.resultMinor === null ? "" : `, ${amount(item.resultMinor, "EUR")}`}`;
  return <section aria-label={name}>
    <h3>{name}: подана {formatDay(row.filedOn)}{row.resultMinor === null ? "" : `, результат ${amount(row.resultMinor, "EUR")}`}, документов {row.documents}</h3>
    <div className="ledger-spain-tax-filing">
      <DateField label="Дата подачи (на форме)" value={day} onChange={next => { setDay(next); setPlan(undefined); }} />
      {row.model === "303" && <label>Результат (casilla 71), €
        <input inputMode="decimal" value={result} onChange={event => { setResult(event.target.value); setPlan(undefined); }} /></label>}
      <Button disabled={!day} onClick={() => void previewAmendmentFix(input()).then(setPlan, error => setMessage({ tone: "error", text: String(error?.message ?? error) }))}>
        Показать исправление</Button>
    </div>
    {plan && (plan.unchanged ? <p>Ничего не меняется.</p> : <>
      <p>Было: {value(plan.before)}. Станет: {value(plan.after)}.</p>
      {plan.warning && <Notice tone="warning">{plan.warning}</Notice>}
      <Button rank="primary" onClick={() => void fixAmendment({ ...input(), confirmation: plan.token }).then(() => {
        setPlan(undefined);
        setMessage({ tone: "info", text: `${name} исправлена.` });
      }, error => setMessage({ tone: "error", text: String(error?.message ?? error) }))}>Исправить запись</Button>
    </>)}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </section>;
}
