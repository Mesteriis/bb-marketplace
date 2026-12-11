import type { AmendmentPreview, FiledInput, FilingPreview, InvoiceView, ReconcileView, SupplierView, VatQuarterView } from "../../core/spain-tax/contract.ts";
import { vatSourceLine } from "../../core/spain-tax/source.ts";
import type { InvoiceDecision } from "../../core/spain-tax/invoices.ts";
import type { SupplierDecision } from "../../core/spain-tax/suppliers.ts";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { QuarterSwitcher } from "../kit/quarter-switcher.tsx";
import { InvoicesBlock, SuppliersBlock } from "./classify.tsx";
import { basisLabels, boxValue, resultText, sectionsOf, treatmentLabels } from "./model.ts";
import { NotCountedBlock } from "./not-counted.tsx";
import { ReconcileBlock } from "./reconcile.tsx";
import { FilingBlock, type FilingInput } from "./filing.tsx";
import { AmendmentBlock, amendmentsOf, RecordedAmendments, type AmendmentFixInput, type AmendmentFixPlan, type AmendmentInput } from "./amendment.tsx";
import "./spain-tax.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export interface SpainTaxScreenProps {
  /** The quarter by its first month, `2026-10`. */
  month: string;
  setMonth(month: string): void;
  quarter: Data<VatQuarterView>;
  invoices: Data<readonly InvoiceView[]>;
  suppliers: Data<readonly SupplierView[]>;
  reconcile: Data<ReconcileView>;
  classifyInvoice(decision: InvoiceDecision): Promise<void>;
  classify(decision: SupplierDecision): Promise<void>;
  recordFiled(input: FiledInput): Promise<void>;
  previewFiling(input: FilingInput): Promise<FilingPreview>;
  recordFiling(input: FilingInput & { choices: Record<string, "in" | "out">; confirmation: string }): Promise<void>;
  previewAmendment(input: AmendmentInput): Promise<AmendmentPreview>;
  recordAmendment(input: AmendmentInput & { filedOn: string; resultMinor: string | null; confirmation: string }): Promise<void>;
  previewAmendmentFix(input: AmendmentFixInput): Promise<AmendmentFixPlan>;
  fixAmendment(input: AmendmentFixInput & { confirmation: string }): Promise<void>;
}

/** «Налоги Испании»: IVA 303 of a quarter from Ledger's data, its sources, 349, the classification and the filed. */
export function SpainTaxScreen(props: SpainTaxScreenProps) {
  const { quarter } = props;
  return <section className="ledger-spain-tax" aria-label="Налоги Испании">
    <div className="ledger-spain-tax-toolbar">
      <QuarterSwitcher month={props.month} onChange={props.setMonth} />
    </div>
    <Notice tone="warning" label="Оценка, ждёт бухгалтера">
      <strong>Оценка, ждёт бухгалтера.</strong> IVA посчитан по данным Ledger: счетам клиентам, расходам и деловым списаниям. Подаёт
      декларации gestoría.
    </Notice>
    {quarter.status === "loading" && <p role="status">Загрузка квартала…</p>}
    {quarter.status === "error" && <Notice tone="error">{quarter.message}</Notice>}
    {quarter.status === "ready" && <QuarterBlock view={quarter.value} />}
    {quarter.status === "ready" && <FilingBlock key={`${quarter.value.year}-${quarter.value.quarter}`} year={quarter.value.year} quarter={quarter.value.quarter}
      unconfirmed={quarter.value.unconfirmed ?? []} previewFiling={props.previewFiling} recordFiling={props.recordFiling} />}
    {quarter.status === "ready" && <AmendmentBlock key={`a-${quarter.value.year}-${quarter.value.quarter}`} periods={amendmentsOf(quarter.value)}
      previewAmendment={props.previewAmendment} recordAmendment={props.recordAmendment} />}
    {quarter.status === "ready" && <RecordedAmendments key={`f-${quarter.value.year}-${quarter.value.quarter}`} year={quarter.value.year} quarter={quarter.value.quarter}
      amendments={quarter.value.amendments ?? []} previewAmendmentFix={props.previewAmendmentFix} fixAmendment={props.fixAmendment} />}
    <InvoicesBlock {...props} />
    <SuppliersBlock {...props} />
    <ReconcileBlock {...props} />
    <NotCountedBlock />
  </section>;
}

function QuarterBlock({ view }: { view: VatQuarterView }) {
  const box = (code: string) => view.boxes.find(row => row.box === code)?.minor ?? "0";
  const result = resultText(view);
  return <>
    <Metrics label={`Модель 303 · ${view.quarter} квартал ${view.year}`} items={[
      { id: "accrued", label: "Начислено (27)", value: amount(box("27"), "EUR") },
      { id: "deductible", label: "К вычету (45)", value: amount(box("45"), "EUR") },
      { id: "result", label: "Результат (71)", value: result.value, note: result.note, tone: result.tone },
      { id: "state", label: "Данные квартала", value: view.complete ? "полные" : "неполные", tone: view.complete ? "success" : "warning",
        note: view.dueOn ? `срок ${formatDay(view.dueOn)}` : undefined },
    ]} />
    <p className="ledger-spain-tax-muted" data-source={view.source}>{vatSourceLine(view)}</p>
    {view.issues.length > 0 && <Notice tone="warning" label="Что мешает точной оценке">
      <ul className="ledger-spain-tax-list">{view.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
    </Notice>}
    {view.afterFiling && <Notice tone={view.afterFiling.rows.length ? "warning" : "info"} label={view.afterFiling.unconfirmed ? "Подача не подтверждена"
      : view.afterFiling.basis === "migration" ? "После фиксации при обновлении: сверьте с поданной формой" : "После подачи"}>
      <p>{view.afterFiling.note}</p>
      {view.afterFiling.rows.length > 0 && <ul className="ledger-spain-tax-list" aria-label="После подачи 303">
        {view.afterFiling.rows.map(row => <li key={`${row.kind}:${row.id}`}>{formatDay(row.date)} · {row.title}: база {amount(row.baseMinor, "EUR")},
          IVA {amount(row.vatMinor, "EUR")}</li>)}
      </ul>}
    </Notice>}
    <section className="ledger-spain-tax-block" aria-label="Модель 303">
      <h2>Модель 303</h2>
      <p className="ledger-spain-tax-muted">{view.carry.note} Резидентство: {view.residence.source}</p>
      {sectionsOf(view).map(section => <section key={section.id} className="ledger-spain-tax-boxes" aria-label={section.title}>
        <h3>{section.title}</h3>
        <dl>{section.rows.map(row => <div key={row.box} data-box={row.box}>
          <dt><span className="ledger-spain-tax-box">{row.box}</span><span>{row.label}</span></dt>
          <dd className="ledger-spain-tax-amount">{boxValue(row)}</dd>
        </div>)}</dl>
      </section>)}
    </section>
    <SourcesBlock view={view} />
    <Form349Block view={view} />
  </>;
}

function SourcesBlock({ view }: { view: VatQuarterView }) {
  return <section className="ledger-spain-tax-block" aria-label="Источники 303">
    <h2>Источники</h2>
    {view.rows.length ? <Disclosure label={`Операции и счета квартала: ${view.rows.length}`}>
      <DataTable label="Операции и счета квартала" columns={[
        { key: "date", label: "Дата" }, { key: "title", label: "Контрагент" }, { key: "treatment", label: "Режим" },
        { key: "base", label: "База", align: "end" }, { key: "output", label: "Начислено", align: "end" },
        { key: "deductible", label: "К вычету", align: "end" }, { key: "boxes", label: "Casillas" },
      ]} groups={[{ id: "sale", label: "Продажи" }, { id: "purchase", label: "Покупки" }].map(group => ({
        ...group, rows: view.rows.filter(row => row.kind === group.id).map(row => ({
          id: `${row.kind}:${row.account ?? ""}:${row.id}`,
          cells: {
            date: formatDay(row.date),
            title: <span className="ledger-spain-tax-lines"><span>{row.title}</span>
              {row.reference && <span className="ledger-spain-tax-muted">{row.kind === "sale" ? `Счёт № ${row.reference}` : row.reference}</span>}</span>,
            treatment: <span className="ledger-spain-tax-lines"><span data-treatment={row.treatment}>{treatmentLabels[row.treatment]}</span>
              <span className="ledger-spain-tax-muted">{basisLabels[row.basis]}</span>
              {row.note && <span className="ledger-spain-tax-muted">{row.note}</span>}</span>,
            base: <span className="ledger-spain-tax-amount">{amount(row.baseMinor, "EUR")}</span>,
            output: <span className="ledger-spain-tax-amount">{amount(row.outputMinor, "EUR")}</span>,
            deductible: <span className="ledger-spain-tax-amount">{amount(row.deductibleMinor, "EUR")}</span>,
            boxes: row.boxes.join(", ") || "—",
          },
        })),
      })).filter(group => group.rows.length)} />
      <ul className="ledger-spain-tax-list ledger-spain-tax-muted">{view.assumptions.map(text => <li key={text}>{text}</li>)}</ul>
    </Disclosure> : <EmptyState>В квартале нет счетов клиентам и деловых списаний.</EmptyState>}
  </section>;
}

function Form349Block({ view }: { view: VatQuarterView }) {
  const { form349 } = view;
  return <section className="ledger-spain-tax-block" aria-label="Модель 349">
    <h2>Модель 349</h2>
    {form349.needed ? <DataTable label="Строки модели 349" columns={[
      { key: "key", label: "Clave" }, { key: "name", label: "Контрагент" }, { key: "country", label: "Страна" },
      { key: "vat", label: "Номер НДС" }, { key: "base", label: "База", align: "end" },
    ]} groups={[{ id: "349", rows: form349.rows.map(row => ({
      id: `${row.key}:${row.country}:${row.vatNumber ?? ""}:${row.name}`,
      cells: { key: row.key, name: row.name, country: row.country, vat: row.vatNumber ?? "нет номера",
        base: <span className="ledger-spain-tax-amount">{amount(row.baseMinor, "EUR")}</span> },
    })) }]} /> : null}
    {form349.complementary && <Notice tone="warning" label="Не вошло в поданную 349: complementaria">
      <ul className="ledger-spain-tax-list" aria-label="Complementaria 349">{form349.complementary.map(row =>
        <li key={`${row.year}:${row.period}:${row.key}:${row.vatNumber ?? row.name}`}>{row.period} {row.year} · {row.name} ({row.key}
          {row.vatNumber ? `, ${row.vatNumber}` : ""}): база {amount(row.baseMinor, "EUR")}</li>)}</ul>
      <p>Эти операции не вошли в поданную 349 своего периода: подаётся complementaria за тот период (ст. 78–81 RIVA, Orden EHA/769/2010).
        В строки этого квартала они не входят.</p>
    </Notice>}
    {form349.notes.filter(note => !note.startsWith("Не вошло в поданную 349")).map(note => <p key={note} className="ledger-spain-tax-muted">{note}</p>)}
  </section>;
}
