// The reconciliation of the books with the calculations Ledger runs today (K2a): per period and per document, the sums of
// the books against 303 (spainTax.quarter), 349 and the IRPF of the year (model 130 and 100). A difference names its
// document. Where the calculation itself shows why it differs — a filed quarter keeps its filed figures and lists what
// changed after the filing; a sale its filed 303 did not hold is a rectificativa of its period — it is explained, never
// hidden; every other difference is a discrepancy.
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { BookEntry, BookPeriod } from "./model.ts";

export type Amounts = { baseMinor: string; vatMinor: string; deductibleMinor: string };
export type VatCalc = {
  period: BookPeriod;
  /** The documents 303 counts in the period as `spainTax.quarter` shows them (a filed quarter: as filed). */
  rows: readonly ({ key: string; title: string } & Amounts)[];
  /** What changed after the filing, listed apart by the calculation (base and quota of the change). */
  changed: readonly ({ key: string } & Amounts)[];
  /** Sales of the period its filed 303 did not hold: a rectificativa of the period, shown in a later quarter. */
  apart: readonly ({ key: string } & Amounts)[];
  /** Documents of a rectificativa recorded filed for the period. */
  amended: ReadonlySet<string>;
};
export type IrpfCalc = { year: number; incomeMinor: string; expensesMinor: string; source: string };
export type Difference = {
  area: "303" | "349" | "IRPF"; period: string; document: string | null; title: string;
  book: string; calc: string;
  /** Why the calculation differs on its own (null — a discrepancy to fix). */
  explained: string | null;
};

const periodText = (period: BookPeriod) => `${romanQuarter[period.quarter - 1]} квартал ${period.year}`;
const sameAmounts = (a: Amounts, b: Amounts) => a.baseMinor === b.baseMinor && a.vatMinor === b.vatMinor && a.deductibleMinor === b.deductibleMinor;
const minus = (a: Amounts, b: Amounts): Amounts => ({ baseMinor: (BigInt(a.baseMinor) - BigInt(b.baseMinor)).toString(),
  vatMinor: (BigInt(a.vatMinor) - BigInt(b.vatMinor)).toString(), deductibleMinor: (BigInt(a.deductibleMinor) - BigInt(b.deductibleMinor)).toString() });
const amountsText = (value: Amounts | null) => value === null ? "нет"
  : `база ${euro(value.baseMinor)}, IVA ${euro(value.vatMinor)}${value.deductibleMinor === "0" ? "" : `, к вычету ${euro(value.deductibleMinor)}`}`;

/** What the books hold for each document of each period: the net of all its entries there. */
export function vatNets(entries: readonly BookEntry[]) {
  const nets = new Map<string, Map<string, { title: string; amounts: Amounts }>>();
  for (const row of entries) {
    // Held for 303 by a provisional list: no part of 303 until the filing is recorded (349 counts it).
    if (!row.vat || row.vat.held303) continue;
    const period = `${row.period.year}:${row.period.quarter}`;
    const own = nets.get(period) ?? new Map<string, { title: string; amounts: Amounts }>();
    const was = own.get(row.document)?.amounts ?? { baseMinor: "0", vatMinor: "0", deductibleMinor: "0" };
    own.set(row.document, { title: row.title, amounts: { baseMinor: (BigInt(was.baseMinor) + BigInt(row.vat.baseMinor)).toString(),
      vatMinor: (BigInt(was.vatMinor) + BigInt(row.vat.quotaMinor)).toString(), deductibleMinor: (BigInt(was.deductibleMinor) + BigInt(row.vat.deductibleMinor)).toString() } });
    nets.set(period, own);
  }
  return nets;
}

/** 303 by document, period by period. */
export function reconcileVat(entries: readonly BookEntry[], calcs: readonly VatCalc[]): Difference[] {
  const nets = vatNets(entries);
  const zero: Amounts = { baseMinor: "0", vatMinor: "0", deductibleMinor: "0" };
  const result: Difference[] = [];
  const periods = new Map(calcs.map(calc => [`${calc.period.year}:${calc.period.quarter}`, calc]));
  for (const key of new Set([...periods.keys(), ...nets.keys()])) {
    const calc = periods.get(key);
    const [year, quarter] = key.split(":").map(Number);
    const period = { year, quarter };
    const book = nets.get(key) ?? new Map<string, { title: string; amounts: Amounts }>();
    const rows = new Map((calc?.rows ?? []).map(row => [row.key, row]));
    for (const document of [...new Set([...rows.keys(), ...book.keys()])].sort()) {
      const own = book.get(document);
      const counted = rows.get(document);
      const bookAmounts = own?.amounts ?? zero;
      const calcAmounts = counted ?? zero;
      if (sameAmounts(bookAmounts, calcAmounts)) continue;
      const delta = minus(bookAmounts, calcAmounts);
      const changed = calc?.changed.find(row => row.key === document && sameAmounts(row, delta));
      const apart = !counted && calc?.apart.find(row => row.key === document && sameAmounts(row, bookAmounts));
      const amended = !counted && calc?.amended.has(document);
      result.push({ area: "303", period: periodText(period), document, title: own?.title ?? counted?.title ?? document,
        book: amountsText(own?.amounts ?? null), calc: amountsText(counted ?? null),
        // A document the filed form never had is the rectificativa's (filed or still to file), not a change of a filed one.
        explained: amended ? "rectificativa подана — документ в составе периода после неё"
          : apart ? "не вошло в поданную 303 — autoliquidación rectificativa за этот период"
          : changed ? "изменилось после подачи — поданная форма держит прежние цифры, изменение показано в «После подачи»"
          : null });
    }
  }
  return result;
}

/** IRPF of a year: the books' income and expenses (with depreciation) against the calculation's totals. */
export function reconcileIrpf(entries: readonly BookEntry[], calcs: readonly IrpfCalc[], explainedOf: (calc: IrpfCalc) => string | null = () => null): Difference[] {
  const result: Difference[] = [];
  for (const calc of calcs) {
    const own = entries.filter(row => row.irpf && row.irpf.date.startsWith(`${calc.year}-`));
    const income = own.filter(row => row.book === "issued").reduce((sum, row) => sum + BigInt(row.irpf!.minor), 0n);
    const expenses = own.filter(row => row.book !== "issued").reduce((sum, row) => sum + BigInt(row.irpf!.minor), 0n);
    for (const [title, book, counted] of [["доход", income, BigInt(calc.incomeMinor)], ["расходы и амортизация", expenses, BigInt(calc.expensesMinor)]] as const) {
      if (book === counted) continue;
      result.push({ area: "IRPF", period: String(calc.year), document: null, title: `${title} (${calc.source})`, book: euro(book.toString()), calc: euro(counted.toString()),
        explained: explainedOf(calc) });
    }
  }
  return result;
}

/** Model 349 of a period as `spainTax.quarter` shows it: lines, rectifications of filed periods, complementarias apart. */
export type Form349Calc = {
  period: BookPeriod;
  rows: readonly { key: string; country: string; vatNumber: string | null; baseMinor: string }[];
  rectifications: readonly { key: string; country: string; vatNumber: string | null; year: number; period: string; declaredMinor: string; correctedMinor: string }[];
  complementary: readonly { key: string; country: string; vatNumber: string | null; year: number; period: string; baseMinor: string }[];
};

/**
 * 349 by operator and key («NIF operador comunitario» and clave), period by period: the books' intra-EU entries where
 * 349 counts them against its lines; voided sales of a filed period against its rectifications (corrected − declared);
 * operations a filed 349 did not hold against the complementarias listed apart. A difference names the documents.
 */
export function reconcile349(entries: readonly BookEntry[], calcs: readonly Form349Calc[]): Difference[] {
  type Group = { sum: bigint; documents: Set<string>; title: string };
  const book = new Map<string, Group>();
  const add = (id: string, sum: bigint, document: string | null, title: string) => {
    const group = book.get(id) ?? { sum: 0n, documents: new Set<string>(), title };
    group.sum += sum;
    if (document) group.documents.add(document);
    book.set(id, group);
  };
  for (const row of entries) {
    const form = row.vat?.form349;
    if (!form) continue;
    const where = `${form.period.year}:${form.period.quarter}`;
    const kind = form.complementary ? `c:${form.complementary.year}:${form.complementary.quarter}T` : form.rectifies ? `r:${form.rectifies.year}:${form.rectifies.quarter}T` : "l";
    add(JSON.stringify([where, kind, form.key, form.country, form.vatNumber]), BigInt(row.vat!.baseMinor), row.document, row.counterparty?.name ?? row.title);
  }
  const calc = new Map<string, bigint>();
  const plus = (id: string, sum: bigint) => calc.set(id, (calc.get(id) ?? 0n) + sum);
  const periods = new Set<string>();
  for (const item of calcs) {
    const where = `${item.period.year}:${item.period.quarter}`;
    periods.add(where);
    for (const row of item.rows) plus(JSON.stringify([where, "l", row.key, row.country, row.vatNumber]), BigInt(row.baseMinor));
    for (const row of item.rectifications) {
      plus(JSON.stringify([where, `r:${row.year}:${row.period}`, row.key, row.country, row.vatNumber]), BigInt(row.correctedMinor) - BigInt(row.declaredMinor));
    }
    for (const row of item.complementary) plus(JSON.stringify([where, `c:${row.year}:${row.period}`, row.key, row.country, row.vatNumber]), BigInt(row.baseMinor));
  }
  const result: Difference[] = [];
  for (const id of [...new Set([...book.keys(), ...calc.keys()])].sort()) {
    const [where, kind, key, country, vatNumber] = JSON.parse(id) as [string, string, string, string, string | null];
    const own = book.get(id);
    const counted = calc.get(id) ?? 0n;
    if ((own?.sum ?? 0n) === counted) continue;
    const [year, quarter] = where.split(":").map(Number);
    const what = kind === "l" ? "строка" : kind.startsWith("r:") ? `rectificación ${kind.slice(2).replace(":", " ")}` : `complementaria ${kind.slice(2).replace(":", " ")}`;
    result.push({ area: "349", period: periodText({ year, quarter }), document: own ? [...own.documents].sort().join(", ") : null,
      title: `${what} · ${key} ${country} ${vatNumber ?? "без NIF-IVA"}${own ? ` · ${own.title}` : ""}`,
      book: euro((own?.sum ?? 0n).toString()), calc: periods.has(where) ? euro(counted.toString()) : "период не рассчитан", explained: null });
  }
  return result;
}
