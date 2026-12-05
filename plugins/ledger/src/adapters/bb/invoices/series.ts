// A contract's invoice series (K1b): the code the owner sets once, the last numbers used before Ledger by year, and what
// is taken in the series — carried-over MacTower invoices, invoices issued the earlier way with a typed number, and
// invoices Ledger numbered. Numbers are given at issue, inside its transaction, by `next`.
import {
  invoiceRectification, invoiceSeries, invoiceVoid, manualInvoice, type InvoiceSeries, type SeriesNumber,
} from "../../../core/invoices/model.ts";
import { nextInSeries, seriesCode } from "../../../core/invoices/numbering.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { invoiceRectificationsTable, invoiceSeriesTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const whole = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 ? value
  : typeof value === "string" && /^[1-9][0-9]{0,5}$/u.test(value) ? Number(value) : null;

export type SeriesChange = { contractId: string; code: string; lastBefore?: { year: number; n: number } };

export function openInvoiceSeries(db: ImportDatabase, now: () => string) {
  function read(contractId: string): InvoiceSeries | null {
    if (!tableExists(db, invoiceSeriesTable)) return null;
    const row = db.prepare(`SELECT body FROM ${invoiceSeriesTable} WHERE contract_id=?`).get(contractId);
    return row ? invoiceSeries.parse(JSON.parse(String(row.body))) : null;
  }

  /** Invoices Ledger numbered in the contract's series, with their year, number and issue date. */
  function numbered(contractId: string) {
    if (!tableExists(db, invoicesTable)) return [];
    return db.prepare(`SELECT body FROM ${invoicesTable} WHERE state='issued'`).all()
      .map(row => manualInvoice.parse(JSON.parse(String(row.body))))
      .filter(row => row.fields.contractId === contractId)
      .map(row => ({ year: row.number?.year ?? Number(row.fields.issuedOn.slice(0, 4)), n: row.number?.n ?? whole(row.fields.number),
        issuedOn: row.fields.issuedOn, ledger: Boolean(row.number) }));
  }

  /** Every number taken in the series and year: carried over, issued the earlier way, numbered by Ledger. */
  function used(contractId: string, year: number) {
    const numbers: number[] = [];
    const archive = db.prepare(`SELECT json_extract(body, '$.importedArchive') AS archive FROM ledger_registry_records
      WHERE kind='contract' AND id=?`).get(contractId)?.archive;
    if (typeof archive === "string" && tableExists(db, "imported_invoices")) {
      for (const row of db.prepare("SELECT number FROM imported_invoices WHERE archive=? AND year=?").all(archive, year)) {
        const n = whole(row.number);
        if (n) numbers.push(n);
      }
    }
    if (tableExists(db, "ledger_billing_documents")) {
      for (const row of db.prepare(`SELECT json_extract(body, '$.number') AS number, json_extract(body, '$.issuedOn') AS issued
        FROM ledger_billing_documents WHERE contract_id=? AND json_extract(body, '$.kind')='issued'`).all(contractId)) {
        const n = whole(row.number);
        if (n && String(row.issued).slice(0, 4) === String(year)) numbers.push(n);
      }
    }
    for (const row of numbered(contractId)) if (row.year === year && row.n) numbers.push(row.n);
    return numbers;
  }

  /** The next invoice number of the contract's series in a year; the series must have a code. */
  function next(contractId: string, year: number): SeriesNumber {
    const series = read(contractId);
    if (!series) throw new SettlementError("invalid", "У договора нет кода серии: задайте его в карточке договора.");
    return { code: series.code, year, n: nextInSeries({ used: used(contractId, year), lastBefore: series.lastBefore[String(year)] ?? null }) };
  }

  /** The last issue date of an invoice Ledger numbered in the series: a new one is not dated before it. */
  function lastIssuedOn(contractId: string) {
    return numbered(contractId).filter(row => row.ledger).map(row => row.issuedOn).sort().at(-1) ?? null;
  }

  /** The next number of the contract's rectifying series (R) in a year. */
  function nextRectification(contractId: string, year: number): SeriesNumber {
    const series = read(contractId);
    if (!series) throw new SettlementError("invalid", "У договора нет кода серии: задайте его в карточке договора.");
    const taken = tableExists(db, invoiceVoidsTable) ? db.prepare(`SELECT body FROM ${invoiceVoidsTable}`).all()
      .map(row => invoiceVoid.parse(JSON.parse(String(row.body)))).flatMap(row => row.number && row.number.code === series.code
        && row.number.year === year ? [row.number.n] : []) : [];
    // Voids and rectifications on a part share the R series.
    const partial = tableExists(db, invoiceRectificationsTable) ? db.prepare(`SELECT body FROM ${invoiceRectificationsTable}`).all()
      .map(row => invoiceRectification.parse(JSON.parse(String(row.body)))).flatMap(row => row.number.code === series.code
        && row.number.year === year ? [row.number.n] : []) : [];
    return { code: series.code, year, n: nextInSeries({ used: [...taken, ...partial], lastBefore: null }) };
  }

  function plan(change: SeriesChange) {
    if (!seriesCode.safeParse(change.code).success) {
      throw new SettlementError("invalid", "Код серии: заглавная латиница, цифры и дефис, 2–12 знаков, без дефиса по краям.");
    }
    if (!db.prepare("SELECT 1 FROM ledger_registry_records WHERE kind='contract' AND id=?").get(change.contractId)) {
      throw new SettlementError("not_found", "Договор не найден.");
    }
    const current = read(change.contractId);
    const other = tableExists(db, invoiceSeriesTable)
      ? db.prepare(`SELECT contract_id FROM ${invoiceSeriesTable} WHERE code=? AND contract_id<>?`).get(change.code, change.contractId) : undefined;
    if (other) throw new SettlementError("conflict", "Этот код серии уже у другого договора.");
    const issued = numbered(change.contractId).filter(row => row.ledger);
    if (current && current.code !== change.code && issued.length) {
      throw new SettlementError("conflict", "Код серии не меняется после первого выпущенного счёта.");
    }
    const lastBefore = { ...current?.lastBefore ?? {} };
    if (change.lastBefore) {
      const { year, n } = change.lastBefore;
      const before = lastBefore[String(year)];
      if (before !== undefined && n <= before) throw new SettlementError("invalid", "Последний номер до Ledger меняется только вперёд.");
      if (issued.some(row => row.year === year)) {
        throw new SettlementError("conflict", `В ${year} году Ledger уже выпускал счета этой серии: последний номер до Ledger не меняется.`);
      }
      const taken = Math.max(0, ...used(change.contractId, year));
      if (n < taken) throw new SettlementError("invalid", `Последний номер до Ledger меньше уже использованного № ${taken} за ${year} год.`);
      lastBefore[String(year)] = n;
    }
    return { current, next: { contractId: change.contractId, code: change.code, lastBefore } };
  }

  const tokenOf = (planned: ReturnType<typeof plan>) => sha256(JSON.stringify(["invoice-series-v1", planned.current, planned.next]));

  return {
    read, next, nextRectification, lastIssuedOn, used,
    /** The series as the owner sees it: the code, the last numbers before Ledger, whether the code is fixed, the next number this year. */
    view(contractId: string, today: string) {
      const series = read(contractId);
      const year = Number(today.slice(0, 4));
      return { contractId, code: series?.code ?? null, lastBefore: series?.lastBefore ?? {},
        fixed: numbered(contractId).some(row => row.ledger), next: series ? next(contractId, year) : null };
    },
    preview(change: SeriesChange) {
      const planned = plan(change);
      return { ...planned.next, token: tokenOf(planned) };
    },
    apply(actor: { id: string }, change: SeriesChange, token: string) {
      const planned = plan(change);
      if (tokenOf(planned) !== token) throw new SettlementError("conflict", "Предпросмотр серии устарел: посмотрите его снова.");
      const record = invoiceSeries.parse({ ...planned.next, token, recordedAt: now(), recordedBy: actor.id });
      db.prepare(`INSERT INTO ${invoiceSeriesTable} (contract_id, code, body) VALUES (?, ?, ?)
        ON CONFLICT(contract_id) DO UPDATE SET code=excluded.code, body=excluded.body`).run(record.contractId, record.code, JSON.stringify(record));
      return record;
    },
  };
}
