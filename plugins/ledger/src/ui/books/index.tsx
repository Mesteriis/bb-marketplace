// «Книги» (K2a): the record books by book and period — the entries (a row = a document, with the way to its section), the
// totals by quarter and year (Orden HAC/773/2019 art. 9.1), the reconciliation of the books' own count with the
// calculations, «Провести» and one book of a year in the columns of the AEAT format. Nothing is posted by itself.
import { useState } from "react";
import type { BooksReconcile, BooksView } from "../../core/books/contract.ts";
import { bookTitles, type BookEntry, type BookKind } from "../../core/books/model.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { Field } from "../kit/field.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { YearSwitcher } from "../kit/year-switcher.tsx";
import { entryDocument, entryMarks, entrySection, periodTitle, sectionNames } from "./model.ts";
import "./books.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type BooksScreenProps = {
  year: number; setYear(year: number): void;
  quarter: number | null; setQuarter(quarter: number | null): void;
  book: BookKind; setBook(book: BookKind): void;
  view: Data<BooksView>; reconcile: Data<BooksReconcile>;
  post(): Promise<{ added: number }>;
  /** The current book of the year as a file; what the file lacks. */
  exportBook(): Promise<{ gaps: readonly string[] }>;
  open(entry: BookEntry): void;
};

const books: readonly BookKind[] = ["issued", "received", "assets", "provisions"];
const eur = (minor: string) => amount(minor, "EUR");
const quarterNames = ["Год", "I квартал", "II квартал", "III квартал", "IV квартал"];

export function BooksScreen(props: BooksScreenProps) {
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string; list?: readonly string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = props.view.status === "ready" ? props.view.value.pending : 0;
  async function act(action: () => Promise<{ text: string; list?: readonly string[] }>) {
    setBusy(true);
    try {
      setMessage({ tone: "info", ...await action() });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Не удалось выполнить действие." });
    } finally {
      setBusy(false);
    }
  }
  return <section className="ledger-books" aria-label="Книги">
    <div className="ledger-books-toolbar">
      <YearSwitcher year={props.year} onChange={props.setYear} />
      <Field label="Период">{control => <select {...control} value={props.quarter ?? 0} onChange={event => props.setQuarter(Number(event.currentTarget.value) || null)}>
        {quarterNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
      </select>}</Field>
      <div className="ledger-books-actions">
        <Button rank="primary" disabled={busy || pending === 0} onClick={() => act(async () => {
          const { added } = await props.post();
          return { text: added ? `Проведено записей: ${added}. Прежние записи не меняются — изменения проведены сторно или по разнице.` : "Новых записей нет: книги уже проведены." };
        })}>{pending ? `Провести: записей ${pending}` : "Проведено"}</Button>
        <Button disabled={busy} onClick={() => act(async () => {
          const { gaps } = await props.exportBook();
          return { text: `Книга «${bookTitles[props.book]}» за ${props.year} год выгружена${props.book === "provisions" ? " — своя форма Ledger." : " по колонкам формата AEAT. Перед загрузкой в AEAT дополните:"}`,
            list: props.book === "provisions" ? [] : gaps };
        })}>Выгрузить книгу</Button>
      </div>
    </div>
    {message && <Notice tone={message.tone}>
      <p className="ledger-books-message">{message.text}</p>
      {message.list && message.list.length > 0 && <ul className="ledger-books-list" aria-label="Чего нет в файле">{message.list.map(item => <li key={item}>{item}</li>)}</ul>}
    </Notice>}
    <Reconcile data={props.reconcile} />
    <Tabs label="Книги" tabs={books.map(id => ({ id, label: bookTitles[id] }))} active={props.book} onChange={id => props.setBook(id as BookKind)}>
      <Book {...props} />
    </Tabs>
  </section>;
}

function Reconcile({ data }: { data: Data<BooksReconcile> }) {
  if (data.status === "loading") return <p role="status">Сверка книг с расчётами…</p>;
  if (data.status === "error") return <Notice tone="error">Сверка не выполнена: {data.message}</Notice>;
  const { ok, check, differences, outside, ambiguous } = data.value;
  const open = differences.filter(row => row.explained === null);
  return <div className="ledger-books-block">
    <Metrics label="Сверка с расчётами" items={[
      { id: "state", label: "Книги и расчёты (303, 349, IRPF)", value: ok ? "Сходятся" : "Есть расхождения", tone: ok ? "success" : "error",
        note: [ok && differences.length ? `объяснено расчётом: ${differences.length}` : "", ambiguous.length ? `неоднозначно по норме: ${ambiguous.length}` : ""]
          .filter(Boolean).join(" · ") || undefined },
      { id: "check", label: "Страж книг", value: check.ok ? "Без ошибок" : `Ошибок: ${check.problems.length}`, tone: check.ok ? "success" : "error",
        note: check.pending.length ? `ждёт «Провести»: ${check.pending.length}` : undefined },
      { id: "open", label: "Расхождений без объяснения", value: String(open.length), tone: open.length ? "error" : "success" },
    ]} />
    {check.problems.length > 0 && <Notice tone="error" label="Ошибки книг">
      <ul className="ledger-books-list">{check.problems.map(problem => <li key={problem}>{problem}</li>)}</ul>
    </Notice>}
    {differences.length > 0 && <DataTable label="Расхождения книг и расчётов" columns={[
      { key: "area", label: "Расчёт" }, { key: "period", label: "Период" }, { key: "what", label: "Документ" },
      { key: "book", label: "Книга", align: "end" }, { key: "calc", label: "Расчёт показывает", align: "end" }, { key: "why", label: "Почему" },
    ]} groups={[{ id: "all", rows: differences.map((row, index) => ({ id: `${index}`, muted: row.explained !== null, cells: {
      area: row.area, period: row.period, what: row.title, book: row.book, calc: row.calc,
      why: row.explained ?? "Расхождение: книга и расчёт считают по-разному — проверьте документы и норму.",
    } })) }]} />}
    {ambiguous.length > 0 && <DataTable label="Неоднозначно по норме — вопрос бухгалтеру" columns={[
      { key: "what", label: "Документ" }, { key: "book", label: "Книга — год", align: "end" }, { key: "calc", label: "Расчёт — год", align: "end" },
      { key: "sum", label: "Сумма", align: "end" }, { key: "why", label: "Почему" },
    ]} groups={[{ id: "ambiguous", rows: ambiguous.map(row => ({ id: row.document, cells: { what: `${row.number} · ${row.title}`, book: String(row.bookYear),
      calc: String(row.calcYear), sum: eur(row.minor), why: row.text } })) }]} />}
    {outside.length > 0 && <DataTable label="Вне книги: нет курса" columns={[
      { key: "period", label: "Период" }, { key: "what", label: "Документ" }, { key: "sum", label: "Сумма", align: "end" },
    ]} groups={[{ id: "outside", rows: outside.map(row => ({ id: row.document, cells: { period: periodTitle(row.period), what: row.title,
      sum: amount(row.minor, row.currency) } })) }]} />}
  </div>;
}

function Book(props: BooksScreenProps) {
  const { view } = props;
  if (view.status === "loading") return <p role="status">Загрузка книги…</p>;
  if (view.status === "error") return <Notice tone="error">Книга не загружена: {view.message}</Notice>;
  const value = view.value;
  const book = props.book;
  const vatColumns = book === "issued" || book === "received";
  return <div className="ledger-books-block">
    <DataTable label={`Итоги: ${bookTitles[book]}, ${props.year}`} columns={[
      { key: "period", label: "Период" },
      ...vatColumns ? [{ key: "base", label: "База", align: "end" as const },
        { key: "vat", label: book === "issued" ? "IVA" : "IVA самоначисления", align: "end" as const }] : [],
      ...book === "received" ? [{ key: "deductible", label: "IVA к вычету", align: "end" as const }] : [],
      ...book === "provisions" ? [{ key: "amount", label: "Сумма суплидо", align: "end" as const }]
        : [{ key: "irpf", label: book === "assets" ? "Амортизация" : book === "issued" ? "Доход IRPF" : "Расход IRPF", align: "end" as const }],
      ...book === "issued" ? [{ key: "withheld", label: "Удержано IRPF", align: "end" as const }] : [],
      { key: "outside", label: "Вне книги", align: "end" },
    ]} groups={[{ id: "totals", rows: value.totals.map(row => ({ id: String(row.quarter ?? "year"), muted: row.quarter !== null && props.quarter !== null && row.quarter !== props.quarter,
      cells: { period: row.quarter === null ? `${props.year} год` : periodTitle({ year: props.year, quarter: row.quarter }), base: eur(row.baseMinor), vat: eur(row.vatMinor),
        deductible: eur(row.deductibleMinor), irpf: eur(row.irpfMinor), withheld: eur(row.withheldMinor), amount: eur(row.amountMinor), outside: String(row.outside) } })) }]} />
    {value.estimates.length > 0 && <DataTable label="Текущий квартал — оценка, в книгу не проведено" columns={[
      { key: "period", label: "Квартал" }, { key: "asset", label: "Основное средство" }, { key: "minor", label: "Амортизация по сегодня", align: "end" },
    ]} groups={[{ id: "estimates", rows: value.estimates.map(row => ({ id: `${row.asset}:${row.period.year}:${row.period.quarter}`, muted: true,
      cells: { period: periodTitle(row.period), asset: row.title, minor: eur(row.minor) } })) }]} />}
    {value.entries.length === 0
      ? <p className="ledger-books-muted">{value.pending ? "В книге пока нет записей за период: нажмите «Провести»." : "Записей за период нет."}</p>
      : <DataTable label={`Записи: ${bookTitles[book]}`} columns={[
        { key: "seq", label: "№ записи", align: "end" }, { key: "day", label: "Дата операции" }, { key: "document", label: "Документ" },
        { key: "party", label: "Контрагент" },
        ...vatColumns ? [{ key: "base", label: "База", align: "end" as const }, { key: "rate", label: "Ставка", align: "end" as const },
          { key: "vat", label: book === "issued" ? "IVA" : "IVA самоначисления", align: "end" as const }] : [],
        ...book === "received" ? [{ key: "deductible", label: "К вычету", align: "end" as const }] : [],
        ...book === "provisions" ? [{ key: "amount", label: "Сумма", align: "end" as const }]
          : [{ key: "irpf", label: book === "assets" ? "Амортизация" : "IRPF", align: "end" as const }],
      ]} groups={[{ id: "entries", rows: value.entries.map(entry => ({ id: String(entry.seq), muted: entry.reverses !== null, cells: {
        seq: String(entry.seq), day: formatDay(entry.operationOn),
        document: <span className="ledger-books-document">
          <Button rank="quiet" onClick={() => props.open(entry)} aria-label={`${entryDocument(entry)} — открыть раздел «${sectionNames[entrySection(entry)]}»`}>{entryDocument(entry)}</Button>
          {entryMarks(entry).map(mark => <small key={mark}>{mark}</small>)}
        </span>,
        party: entry.counterparty ? [entry.counterparty.name, entry.counterparty.taxId].filter(Boolean).join(" · ") : "—",
        base: entry.vat ? eur(entry.vat.baseMinor) : entry.foreign ? amount(entry.foreign.minor, entry.foreign.currency) : "—",
        rate: entry.vat?.rate ? `${entry.vat.rate} %` : "—", vat: entry.vat ? eur(entry.vat.quotaMinor) : "—",
        deductible: entry.vat ? eur(entry.vat.deductibleMinor) : "—", irpf: entry.irpf ? eur(entry.irpf.minor) : "—", amount: entry.amountMinor ? eur(entry.amountMinor) : "—",
      } })) }]} />}
  </div>;
}
