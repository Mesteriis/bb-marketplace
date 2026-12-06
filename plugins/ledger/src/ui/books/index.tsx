// «Книги» (K2a): the record books by book and period — the entries (a row = a document, with the way to it), the totals by
// quarter and year (Orden HAC/773/2019 art. 9.1), the reconciliation with the calculations, «Провести» and the workbook
// in the AEAT format. Nothing is posted by itself: the owner posts.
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
import { entryDocument, entryMarks, periodTitle } from "./model.ts";
import "./books.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type BooksScreenProps = {
  year: number; setYear(year: number): void;
  quarter: number | null; setQuarter(quarter: number | null): void;
  book: BookKind; setBook(book: BookKind): void;
  view: Data<BooksView>; reconcile: Data<BooksReconcile>;
  post(): Promise<{ added: number }>;
  exportYear(): Promise<void>;
  open(entry: BookEntry): void;
};

const books: readonly BookKind[] = ["issued", "received", "assets"];
const eur = (minor: string) => amount(minor, "EUR");
const quarterNames = ["Год", "I квартал", "II квартал", "III квартал", "IV квартал"];

export function BooksScreen(props: BooksScreenProps) {
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = props.view.status === "ready" ? props.view.value.pending : 0;
  async function act(action: () => Promise<string>) {
    setBusy(true);
    try {
      setMessage({ tone: "info", text: await action() });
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
          return added ? `Проведено записей: ${added}. Прежние записи не меняются — изменения проведены сторно.` : "Новых записей нет: книги уже проведены.";
        })}>{pending ? `Провести: записей ${pending}` : "Проведено"}</Button>
        <Button disabled={busy} onClick={() => act(async () => {
          await props.exportYear();
          return `Книги ${props.year} года выгружены в XLSX по формату AEAT.`;
        })}>Выгрузить XLSX (AEAT)</Button>
      </div>
    </div>
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    <Reconcile data={props.reconcile} />
    <Tabs label="Книги" tabs={books.map(id => ({ id, label: bookTitles[id] }))} active={props.book} onChange={id => props.setBook(id as BookKind)}>
      <Book {...props} />
    </Tabs>
  </section>;
}

function Reconcile({ data }: { data: Data<BooksReconcile> }) {
  if (data.status === "loading") return <p role="status">Сверка книг с расчётами…</p>;
  if (data.status === "error") return <Notice tone="error">Сверка не выполнена: {data.message}</Notice>;
  const { ok, check, differences } = data.value;
  const open = differences.filter(row => row.explained === null);
  return <div className="ledger-books-block">
    <Metrics label="Сверка с расчётами" items={[
      { id: "state", label: "Книги и расчёты (303, 349, IRPF)", value: ok ? "Сходятся" : "Есть расхождения", tone: ok ? "success" : "error",
        note: ok && differences.length ? `объяснено расчётом: ${differences.length}` : undefined },
      { id: "check", label: "Страж книг", value: check.ok ? "Без ошибок" : `Ошибок: ${check.problems.length}`, tone: check.ok ? "success" : "error" },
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
      why: row.explained ?? "Расхождение: книга не совпадает с расчётом — проверьте документ.",
    } })) }]} />}
  </div>;
}

function Book(props: BooksScreenProps) {
  const { view } = props;
  if (view.status === "loading") return <p role="status">Загрузка книги…</p>;
  if (view.status === "error") return <Notice tone="error">Книга не загружена: {view.message}</Notice>;
  const value = view.value;
  const assets = props.book === "assets";
  const totals = value.totals;
  return <div className="ledger-books-block">
    <DataTable label={`Итоги: ${bookTitles[props.book]}, ${props.year}`} columns={[
      { key: "period", label: "Период" },
      ...assets ? [] : [{ key: "base", label: "База", align: "end" as const }, { key: "vat", label: props.book === "issued" ? "IVA" : "IVA начислено", align: "end" as const },
        ...props.book === "received" ? [{ key: "deductible", label: "IVA к вычету", align: "end" as const }] : []],
      { key: "irpf", label: assets ? "Амортизация" : props.book === "issued" ? "Доход IRPF" : "Расход IRPF", align: "end" },
      { key: "outside", label: "Вне книги", align: "end" },
    ]} groups={[{ id: "totals", rows: totals.map(row => ({ id: String(row.quarter ?? "year"), muted: row.quarter !== null && row.quarter !== props.quarter && props.quarter !== null,
      cells: { period: row.quarter === null ? `${props.year} год` : periodTitle({ year: props.year, quarter: row.quarter }), base: eur(row.baseMinor), vat: eur(row.vatMinor),
        deductible: eur(row.deductibleMinor), irpf: eur(row.irpfMinor), outside: String(row.outside) } })) }]} />
    {value.entries.length === 0
      ? <p className="ledger-books-muted">{value.pending ? "В книге пока нет записей за период: нажмите «Провести»." : "Записей за период нет."}</p>
      : <DataTable label={`Записи: ${bookTitles[props.book]}`} columns={[
        { key: "seq", label: "№", align: "end" }, { key: "day", label: "Дата операции" }, { key: "document", label: "Документ" },
        { key: "party", label: "Контрагент" }, ...assets ? [] : [{ key: "base", label: "База", align: "end" as const }, { key: "rate", label: "Ставка", align: "end" as const },
          { key: "vat", label: "IVA", align: "end" as const }],
        ...props.book === "received" ? [{ key: "deductible", label: "К вычету", align: "end" as const }] : [],
        { key: "irpf", label: assets ? "Амортизация" : "IRPF", align: "end" },
      ]} groups={[{ id: "entries", rows: value.entries.map(entry => ({ id: String(entry.seq), muted: entry.reverses !== null, cells: {
        seq: String(entry.seq), day: formatDay(entry.operationOn),
        document: <span className="ledger-books-document">
          <Button rank="quiet" onClick={() => props.open(entry)} aria-label={`К документу: ${entryDocument(entry)}`}>{entryDocument(entry)}</Button>
          {entryMarks(entry).map(mark => <small key={mark}>{mark}</small>)}
        </span>,
        party: entry.counterparty ? [entry.counterparty.name, entry.counterparty.taxId].filter(Boolean).join(" · ") : "—",
        base: entry.vat ? eur(entry.vat.baseMinor) : "—", rate: entry.vat?.rate ? `${entry.vat.rate} %` : "—", vat: entry.vat ? eur(entry.vat.quotaMinor) : "—",
        deductible: entry.vat ? eur(entry.vat.deductibleMinor) : "—", irpf: entry.irpf ? eur(entry.irpf.minor) : "—",
      } })) }]} />}
  </div>;
}
