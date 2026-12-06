// The lines the record books post now (K2a), from what Ledger counts today — never a second rule: 303 and 349 as their
// placement gives the documents (spain-tax `bookDocuments`, the live rows of each quarter), IRPF as the year's target
// collects income, expenses and depreciation (`yearSources`).
import type { VatRow } from "../../../core/spain-tax/contract.ts";
import type { BookLine, BookPeriod } from "../../../core/books/model.ts";

export type BookDocuments = { quarters: readonly { year: number; quarter: number; rows: readonly VatRow[]; rows349: readonly VatRow[] }[];
  own: ReadonlyMap<string, string>;
  /** A correction's own number: by the rectifying invoice's id, a void by `<invoice>:void`. */
  numbers?: ReadonlyMap<string, string> };
export type YearRows = { year: number; income: readonly SourceRow[]; expenses: readonly (SourceRow & { reason?: string })[] };
type SourceRow = { account: string; id: string; date: string; description: string; minor: string };

const quarterOf = (day: string): BookPeriod => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });
/** The Spanish rate of a sale by its boxes (07/09 — 21 %, 04/06 — 10 %, 01/03 — 4 %). */
function rateOf(row: VatRow) {
  if (row.kind === "sale") return row.boxes.includes("09") ? "21" : row.boxes.includes("06") ? "10" : row.boxes.includes("03") ? "4" : null;
  // A purchase whose IVA the owner accounts for (ISP, EU services): its own quota over its base; others — not said by the row.
  if ((row.treatment !== "isp" && row.treatment !== "eu_services") || row.baseMinor === "0") return null;
  const rate = BigInt(row.outputMinor) * 100n / BigInt(row.baseMinor);
  return rate * BigInt(row.baseMinor) === BigInt(row.outputMinor) * 100n && ["21", "10", "4"].includes(rate.toString()) ? rate.toString() : null;
}

export function vatLines(documents: BookDocuments): BookLine[] {
  // Where 349 counts each intra-EU document (its own period when its filing places it apart from 303).
  const in349 = new Map<string, NonNullable<NonNullable<BookLine["vat"]>["form349"]>>();
  const rows349 = new Map<string, VatRow>();
  for (const quarter of documents.quarters) {
    for (const row of quarter.rows349) {
      const key = row.treatment === "eu_b2b" ? "S" as const : row.treatment === "eu_services" ? "I" as const : null;
      if (!key || row.form === "303") continue;
      rows349.set(`${row.kind}:${row.id.replace(/:349$/u, "")}`, row);
      in349.set(`${row.kind}:${row.id.replace(/:349$/u, "")}`, { key, country: row.country ?? "", vatNumber: row.vatNumber,
        period: { year: quarter.year, quarter: quarter.quarter }, rectifies: row.rectifies ? { year: row.rectifies.year, quarter: row.rectifies.quarter } : null,
        complementary: row.late ? { year: row.late.year, quarter: row.late.quarter } : null });
    }
  }
  const lines: BookLine[] = [];
  for (const quarter of documents.quarters) {
    for (const row of quarter.rows) {
      if (row.form === "349") continue;
      const document = `${row.kind}:${row.id}`;
      lines.push(line(row, document, quarter, false));
    }
  }
  // Counted by 349 while a provisional list holds it for 303: in the books in the period of 349, no part of 303.
  const posted = new Set(lines.map(row => row.document));
  for (const [document, row] of rows349) {
    const form349 = in349.get(document)!;
    if (!posted.has(document)) lines.push(line({ ...row, id: row.id.replace(/:349$/u, ""), late303: undefined }, document, form349.period, true));
  }
  return lines;

  /** A correction is recorded under the rectifying invoice's number (RIVA art. 63.6), not the corrected one's. */
  function numberOf(row: VatRow) {
    const rect = /:rect:([^:]+):\d+$/u.exec(row.id)?.[1];
    const voided = /^(.*):\d+:void$/u.exec(row.id)?.[1];
    return (rect && documents.numbers?.get(rect)) || (voided && documents.numbers?.get(`${voided}:void`)) || row.reference;
  }

  function line(row: VatRow, document: string, quarter: BookPeriod, held: boolean): BookLine {
    // A sale its filed 303 did not hold is the rectificativa's: in the books of its own period (RIVA art. 69–70).
    const period = row.late303 ? { year: row.late303.year, quarter: row.late303.quarter } : { year: quarter.year, quarter: quarter.quarter };
    const foreign = row.treatment === "foreign_currency";
    const form349 = in349.get(document);
    return { book: row.kind === "sale" ? "issued" : "received", document, number: numberOf(row), title: row.title,
      counterparty: { name: row.title, taxId: row.vatNumber }, operationOn: documents.own.get(document) ?? row.late303?.date ?? row.date, period,
      currency: foreign ? /\b([A-Z]{3})\b/u.exec(row.note ?? "")?.[1] ?? "XXX" : "EUR",
      vat: foreign ? null : { treatment: row.treatment, baseMinor: row.baseMinor, rate: rateOf(row), quotaMinor: row.outputMinor, deductibleMinor: row.deductibleMinor,
        boxes: [...row.boxes], ...form349 ? { form349 } : {}, ...row.late303 ? { amends: period } : {}, ...held ? { held303: true as const } : {} },
      irpf: null, ...foreign ? { outside: "no_rate" as const } : {} };
  }
}

export function irpfLines(years: readonly YearRows[]): BookLine[] {
  const lines: BookLine[] = [];
  const line = (book: BookLine["book"], document: string, row: SourceRow): BookLine => ({ book, document, number: null, title: row.description, counterparty: null,
    operationOn: row.date, period: quarterOf(row.date), currency: "EUR", vat: null, irpf: { minor: row.minor, date: row.date } });
  for (const { year, income, expenses } of years) {
    for (const row of income) lines.push(line("issued", `income:${row.account || "invoice"}:${row.id}`, row));
    for (const row of expenses) {
      lines.push(row.reason === "asset" ? line("assets", `asset:${row.id}:${year}`, row) : line("received", `expense:${row.account || "expense"}:${row.id}`, row));
    }
  }
  return lines;
}
