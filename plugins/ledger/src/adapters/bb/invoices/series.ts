// A contract's invoice series (K1b, K1c): the code the owner sets once and the series' own counters — the last invoice
// number and the last rectifying number given, by year. A number is taken only from them, inside the issue's
// transaction. A year starts by the owner's word only: until «the last number before Ledger» (0 included) is confirmed
// for it, no invoice of that year is issued. After the start the series owns the year's numbers above it: carried-over
// invoices of that year numbered above the start stay outside the series (catalog.ts).
// Which numbers count as taken (carried-over MacTower invoices of the contract's archive, invoices issued the earlier
// way) is only the preview's suggestion: the counter never reads them again.
import {
  invoiceRectification, invoiceSeries, invoiceVoid, manualInvoice, type InvoiceSeries, type SeriesNumber,
} from "../../../core/invoices/model.ts";
import { parseInvoiceNumber, seriesCode } from "../../../core/invoices/numbering.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { invoiceRectificationsTable, invoiceSeriesTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";
import { parseBody } from "../parsed-body.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const whole = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 ? value
  : typeof value === "string" && /^[1-9][0-9]{0,5}$/u.test(value) ? Number(value) : null;
const max = (values: readonly number[]) => values.reduce((top, value) => value > top ? value : top, 0);

export type SeriesChange = { contractId: string; code: string; lastBefore?: { year: number; n: number } };

export function openInvoiceSeries(db: ImportDatabase, now: () => string) {
  function read(contractId: string): InvoiceSeries | null {
    if (!tableExists(db, invoiceSeriesTable)) return null;
    const row = db.prepare(`SELECT body FROM ${invoiceSeriesTable} WHERE contract_id=?`).get(contractId);
    return row ? invoiceSeries.parse(JSON.parse(String(row.body))) : null;
  }
  function required(contractId: string) {
    const series = read(contractId);
    if (!series) throw new SettlementError("invalid", "У договора нет кода серии: задайте его в карточке договора.");
    return series;
  }
  function save(series: InvoiceSeries) {
    db.prepare(`INSERT INTO ${invoiceSeriesTable} (contract_id, code, body) VALUES (?, ?, ?)
      ON CONFLICT(contract_id) DO UPDATE SET code=excluded.code, body=excluded.body`).run(series.contractId, series.code, JSON.stringify(series));
  }

  /** Invoices of the contract issued in Ledger: year, number (Ledger's or typed in K1), issue date, whether Ledger numbered it. */
  function manual(contractId: string) {
    if (!tableExists(db, invoicesTable)) return [];
    return db.prepare(`SELECT body FROM ${invoicesTable} WHERE state='issued'`).all()
      .map(row => parseBody(manualInvoice, row.body))
      .filter(row => row.fields.contractId === contractId)
      .map(row => ({ year: row.number?.year ?? Number(row.fields.issuedOn.slice(0, 4)), n: row.number?.n ?? whole(row.fields.number),
        issuedOn: row.fields.issuedOn, ledger: Boolean(row.number) }));
  }
  /** Invoices issued the earlier way (`billing.attach`): their number, date and whether the series gave the number. */
  function billing(contractId: string) {
    if (!tableExists(db, "ledger_billing_documents")) return [];
    return db.prepare(`SELECT json_extract(body, '$.number') AS number, json_extract(body, '$.issuedOn') AS issued,
        json_extract(body, '$.numbered') AS numbered
      FROM ledger_billing_documents WHERE contract_id=? AND json_extract(body, '$.kind')='issued'`).all(contractId)
      .map(row => ({ year: Number(String(row.issued).slice(0, 4)), n: whole(row.number), issuedOn: String(row.issued), ledger: row.numbered === "series" }));
  }
  /** Rectifying numbers given in the contract's R series, by year. */
  function rectifying(code: string) {
    const numbers = [
      ...tableExists(db, invoiceVoidsTable) ? db.prepare(`SELECT body FROM ${invoiceVoidsTable}`).all()
        .map(row => parseBody(invoiceVoid, row.body).number).flatMap(number => number ? [number] : []) : [],
      ...tableExists(db, invoiceRectificationsTable) ? db.prepare(`SELECT body FROM ${invoiceRectificationsTable}`).all()
        .map(row => parseBody(invoiceRectification, row.body).number) : [],
    ];
    return numbers.filter(number => number.code === code);
  }

  /**
   * The counters as they stand: the stored ones, never below a number Ledger itself gave (a series of K1b had no
   * counter yet). Earlier documents not numbered by the series are never read here.
   */
  function counters(series: InvoiceSeries) {
    const issued: Record<string, number> = { ...series.issued ?? {} };
    for (const row of [...manual(series.contractId), ...billing(series.contractId)]) {
      if (row.ledger && row.n) issued[String(row.year)] = Math.max(issued[String(row.year)] ?? 0, row.n);
    }
    const rectified: Record<string, number> = { ...series.rectified ?? {} };
    for (const number of rectifying(series.code)) rectified[String(number.year)] = Math.max(rectified[String(number.year)] ?? 0, number.n);
    return { issued, rectified };
  }

  /** Numbers of the contract's earlier documents of a year, for the start's suggestion: carried over, issued the earlier way, typed in K1. */
  function earlier(contractId: string, year: number) {
    const numbers: number[] = [];
    const archive = db.prepare(`SELECT json_extract(body, '$.importedArchive') AS archive FROM ledger_registry_records
      WHERE kind='contract' AND id=?`).get(contractId)?.archive;
    if (typeof archive === "string" && tableExists(db, "imported_invoices")) {
      for (const row of db.prepare("SELECT number FROM imported_invoices WHERE archive=? AND year=?").all(archive, year)) {
        const n = whole(row.number);
        if (n) numbers.push(n);
      }
    }
    for (const row of [...billing(contractId), ...manual(contractId)]) if (!row.ledger && row.year === year && row.n) numbers.push(row.n);
    return [...new Set(numbers)].sort((a, b) => a - b);
  }

  /** Whether a year of the series may give numbers: started by the owner's word, or already giving (a series of K1b). */
  function started(series: InvoiceSeries, year: number) {
    return series.lastBefore[String(year)] !== undefined || counters(series).issued[String(year)] !== undefined;
  }
  function requireStarted(series: InvoiceSeries, year: number) {
    if (started(series, year)) return;
    const taken = earlier(series.contractId, year);
    throw new SettlementError("conflict", `Серия ${series.code} за ${year} год не начата: в карточке договора подтвердите последний номер до Ledger `
      + `(предложено ${max(taken)}${taken.length ? `; заняты №№ ${taken.join(", ")}` : ""}).`);
  }

  /** The next invoice number without taking it (a preview). */
  function peek(contractId: string, year: number): SeriesNumber {
    const series = required(contractId);
    requireStarted(series, year);
    const { issued } = counters(series);
    return { code: series.code, year, n: Math.max(series.lastBefore[String(year)] ?? 0, issued[String(year)] ?? 0) + 1 };
  }
  /** Takes the next invoice number: the counter moves in the same transaction as the issue. */
  function take(contractId: string, year: number): SeriesNumber {
    const number = peek(contractId, year);
    const series = required(contractId);
    const { issued, rectified } = counters(series);
    save({ ...series, issued: { ...issued, [String(year)]: number.n }, rectified });
    return number;
  }
  /** Takes the next number of the contract's rectifying series (R) in a year. */
  function takeRectification(contractId: string, year: number): SeriesNumber {
    const series = required(contractId);
    const { issued, rectified } = counters(series);
    const n = (rectified[String(year)] ?? 0) + 1;
    save({ ...series, issued, rectified: { ...rectified, [String(year)]: n } });
    return { code: series.code, year, n };
  }
  function peekRectification(contractId: string, year: number): SeriesNumber {
    const series = required(contractId);
    return { code: series.code, year, n: (counters(series).rectified[String(year)] ?? 0) + 1 };
  }

  /** The last issue date of an invoice the series numbered in a year: a new one of that year is not dated before it. */
  function lastIssuedOn(contractId: string, year: number) {
    return [...manual(contractId), ...billing(contractId)].filter(row => row.ledger && row.year === year).map(row => row.issuedOn).sort().at(-1) ?? null;
  }
  const fixed = (contractId: string) => [...manual(contractId), ...billing(contractId)].some(row => row.ledger);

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
    if (current && current.code !== change.code && fixed(change.contractId)) {
      throw new SettlementError("conflict", "Код серии не меняется после первого выпущенного счёта.");
    }
    const base = current ?? { contractId: change.contractId, code: change.code, lastBefore: {} };
    const lastBefore = { ...base.lastBefore };
    const taken = change.lastBefore ? earlier(change.contractId, change.lastBefore.year) : [];
    if (change.lastBefore) {
      const { year, n } = change.lastBefore;
      const before = lastBefore[String(year)];
      if (before !== undefined && n <= before) throw new SettlementError("invalid", "Последний номер до Ledger меняется только вперёд.");
      if (current && counters(current).issued[String(year)] !== undefined) {
        throw new SettlementError("conflict", `В ${year} году Ledger уже выпускал счета этой серии: последний номер до Ledger не меняется.`);
      }
      if (n < max(taken)) throw new SettlementError("invalid", `Последний номер до Ledger меньше уже использованного № ${max(taken)} за ${year} год.`);
      lastBefore[String(year)] = n;
    }
    const counted = current ? counters(current) : { issued: {}, rectified: {} };
    return { current, taken, next: { contractId: change.contractId, code: change.code, lastBefore, ...counted } };
  }
  const tokenOf = (planned: ReturnType<typeof plan>) => sha256(JSON.stringify(["invoice-series-v2", planned.current, planned.next]));

  return {
    read, peek, take, peekRectification, takeRectification, lastIssuedOn, earlier,
    /**
     * The series as the owner sees it: the code, the last numbers before Ledger, whether the code is fixed, the next
     * number this year — or, while the year is not started, the suggestion and the numbers taken.
     */
    view(contractId: string, today: string) {
      const series = read(contractId);
      const year = Number(today.slice(0, 4));
      const taken = earlier(contractId, year);
      const open = series ? started(series, year) : false;
      return { contractId, code: series?.code ?? null, lastBefore: series?.lastBefore ?? {}, fixed: fixed(contractId),
        next: series && open ? peek(contractId, year) : null,
        start: series && !open ? { year, suggested: max(taken), taken } : null };
    },
    preview(change: SeriesChange) {
      const planned = plan(change);
      return { contractId: planned.next.contractId, code: planned.next.code, lastBefore: planned.next.lastBefore, taken: planned.taken,
        token: tokenOf(planned) };
    },
    apply(actor: { id: string }, change: SeriesChange, token: string) {
      const planned = plan(change);
      if (tokenOf(planned) !== token) throw new SettlementError("conflict", "Предпросмотр серии устарел: посмотрите его снова.");
      const record = invoiceSeries.parse({ ...planned.next, token, recordedAt: now(), recordedBy: actor.id });
      save(record);
      return record;
    },
    /** A number typed in the series' format is never accepted by hand. */
    isSeriesFormat: (text: string) => parseInvoiceNumber(text.trim()) !== null,
  };
}
