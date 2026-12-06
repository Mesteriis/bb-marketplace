// The reconciliation of the books with the calculations (K2a, review 1): two independent counts compared — the books' own
// amounts of each document (build.ts) against what 303 (spainTax.quarter), 349 and the IRPF of the year (the year's
// collection of model 130 and model 100) show. A difference names its document. The calculation explains a difference
// only by its own lists and only for exactly their amount: a filed quarter keeps its filed figures and lists the change;
// a sale its filed 303 did not hold is a rectificativa; a recorded rectificativa holds the quota of its documents; a closed
// year holds the figures it was closed with. Anything else is a discrepancy.
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { YearShift } from "./build.ts";
import type { BookLine, BookPeriod } from "./model.ts";

export type Amounts = { baseMinor: string; vatMinor: string; deductibleMinor: string };
export type VatCalc = {
  period: BookPeriod;
  /** The documents 303 counts in the period as `spainTax.quarter` shows them (a filed quarter: as filed); `hint` — the
   *  calculation took the regime from its own hint, the owner did not decide it. */
  rows: readonly ({ key: string; title: string; hint: boolean } & Amounts)[];
  /** What changed after the filing, listed apart by the calculation (base and quota of the change). */
  changed: readonly ({ key: string } & Amounts)[];
  /** Sales of the period its filed 303 did not hold: a rectificativa of the period, shown in a later quarter. */
  apart: readonly ({ key: string } & Amounts)[];
  /** Rectificativas recorded filed for the period: their documents and the quota recorded with them. */
  amendments: readonly { documents: ReadonlySet<string>; quotaMinor: string }[];
};
export type Difference = {
  area: "303" | "349" | "IRPF"; period: string; document: string | null; title: string;
  book: string; calc: string;
  /** Why the calculation differs on its own, for exactly this amount (null — a discrepancy). */
  explained: string | null;
};

export const periodText = (period: BookPeriod) => `${romanQuarter[period.quarter - 1]} квартал ${period.year}`;
const zero: Amounts = { baseMinor: "0", vatMinor: "0", deductibleMinor: "0" };
const same = (a: Amounts, b: Amounts) => a.baseMinor === b.baseMinor && a.vatMinor === b.vatMinor && a.deductibleMinor === b.deductibleMinor;
const minus = (a: Amounts, b: Amounts): Amounts => ({ baseMinor: (BigInt(a.baseMinor) - BigInt(b.baseMinor)).toString(),
  vatMinor: (BigInt(a.vatMinor) - BigInt(b.vatMinor)).toString(), deductibleMinor: (BigInt(a.deductibleMinor) - BigInt(b.deductibleMinor)).toString() });
const amountsText = (value: Amounts | null) => value === null ? "нет"
  : `база ${euro(value.baseMinor)}, IVA ${euro(value.vatMinor)}${value.deductibleMinor === "0" ? "" : `, к вычету ${euro(value.deductibleMinor)}`}`;

/** What the books hold for 303: each document's IVA part in its period (not one held, not one outside the books). */
export function vat303(lines: readonly BookLine[]) {
  const nets = new Map<string, Map<string, { title: string; amounts: Amounts; unclassified: boolean }>>();
  for (const line of lines) {
    if (!line.vat || line.vat.held303 || line.outside) continue;
    const period = `${line.period.year}:${line.period.quarter}`;
    const own = nets.get(period) ?? new Map<string, { title: string; amounts: Amounts; unclassified: boolean }>();
    own.set(line.document, { title: line.title, unclassified: line.vat.treatment === "unclassified",
      amounts: { baseMinor: line.vat.baseMinor, vatMinor: line.vat.quotaMinor, deductibleMinor: line.vat.deductibleMinor } });
    nets.set(period, own);
  }
  return nets;
}

/** 303 by document, period by period. */
export function reconcileVat(lines: readonly BookLine[], calcs: readonly VatCalc[]): Difference[] {
  const nets = vat303(lines);
  const result: Difference[] = [];
  const periods = new Map(calcs.map(calc => [`${calc.period.year}:${calc.period.quarter}`, calc]));
  for (const key of [...new Set([...periods.keys(), ...nets.keys()])].sort()) {
    const calc = periods.get(key);
    const [year, quarter] = key.split(":").map(Number);
    const book = nets.get(key) ?? new Map<string, { title: string; amounts: Amounts; unclassified: boolean }>();
    const rows = new Map((calc?.rows ?? []).map(row => [row.key, row]));
    // A recorded rectificativa explains its documents only while the books hold for them the quota it was recorded with.
    const amendedQuota = (calc?.amendments ?? []).map(item => [...item.documents].reduce((sum, document) => {
      const own = book.get(document)?.amounts;
      return own ? sum + BigInt(own.vatMinor) - BigInt(own.deductibleMinor) : sum;
    }, 0n) === BigInt(item.quotaMinor));
    for (const document of [...new Set([...rows.keys(), ...book.keys()])].sort()) {
      const own = book.get(document);
      const counted = rows.get(document);
      const bookAmounts = own?.amounts ?? zero;
      const calcAmounts = counted ?? zero;
      if (same(bookAmounts, calcAmounts)) continue;
      const delta = minus(bookAmounts, calcAmounts);
      const amendment = !counted ? (calc?.amendments ?? []).findIndex(item => item.documents.has(document)) : -1;
      const explained = amendment >= 0 && amendedQuota[amendment] ? "rectificativa подана — документ в её составе, квота совпадает с записанной"
        : !counted && calc?.apart.some(row => row.key === document && same(row, bookAmounts)) ? "не вошло в поданную 303 — autoliquidación rectificativa за этот период"
        : calc?.changed.some(row => row.key === document && same(row, delta)) ? "изменилось после подачи — поданная форма держит прежние цифры, изменение показано в «После подачи»"
        : counted?.hint && own?.unclassified && own.amounts.vatMinor === "0" && own.amounts.deductibleMinor === "0"
          ? "режим счёта не подтверждён владельцем: расчёт берёт его по подсказке, книга IVA не считает — укажите режим в «Налогах Испании»"
        : null;
      result.push({ area: "303", period: periodText({ year, quarter }), document, title: own?.title ?? counted?.title ?? document,
        book: amountsText(own?.amounts ?? null), calc: amountsText(counted ?? null), explained });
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

/** 349 by operator and key, period by period: lines, rectifications (corrected − declared) and complementarias. */
export function reconcile349(lines: readonly BookLine[], calcs: readonly Form349Calc[]): Difference[] {
  type Group = { sum: bigint; documents: Set<string>; title: string };
  const book = new Map<string, Group>();
  for (const line of lines) {
    const form = line.vat?.form349;
    if (!form || line.outside) continue;
    const where = `${form.period.year}:${form.period.quarter}`;
    const kind = form.complementary ? `c:${form.complementary.year}:${form.complementary.quarter}T` : form.rectifies ? `r:${form.rectifies.year}:${form.rectifies.quarter}T` : "l";
    const id = JSON.stringify([where, kind, form.key, form.country, form.vatNumber]);
    const group = book.get(id) ?? { sum: 0n, documents: new Set<string>(), title: line.counterparty?.name ?? line.title };
    group.sum += BigInt(line.vat!.baseMinor);
    group.documents.add(line.document);
    book.set(id, group);
  }
  const calc = new Map<string, bigint>();
  const plus = (id: string, sum: bigint) => calc.set(id, (calc.get(id) ?? 0n) + sum);
  const periods = new Set<string>();
  for (const item of calcs) {
    const where = `${item.period.year}:${item.period.quarter}`;
    periods.add(where);
    for (const row of item.rows) plus(JSON.stringify([where, "l", row.key, row.country, row.vatNumber]), BigInt(row.baseMinor));
    for (const row of item.rectifications) plus(JSON.stringify([where, `r:${row.year}:${row.period}`, row.key, row.country, row.vatNumber]),
      BigInt(row.correctedMinor) - BigInt(row.declaredMinor));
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

/** The IRPF a year counts in the books to today: income (issued) and costs (received, depreciation recorded and the running
 * quarter's) — a document dated after today is not in the year yet. */
export function irpfOfYear(lines: readonly BookLine[], year: number, running: readonly { year: number; minor: string }[], today: string) {
  let income = 0n;
  let expenses = 0n;
  for (const line of lines) {
    if (!line.irpf || line.outside || !line.irpf.date.startsWith(`${year}-`) || line.irpf.date > today) continue;
    if (line.book === "issued") income += BigInt(line.irpf.minor);
    else if (line.book === "received" || line.book === "assets") expenses += BigInt(line.irpf.minor);
  }
  for (const row of running) if (row.year === year) expenses += BigInt(row.minor);
  return { incomeMinor: income.toString(), expensesMinor: expenses.toString() };
}

/**
 * The IRPF of a year against one calculation. `closed` — model 100 of a closed year shows what it was closed with: that
 * explains a difference only when the books equal today's count of the year (`live`), the difference being what changed
 * after the closing.
 */
export function reconcileIrpf(book: { incomeMinor: string; expensesMinor: string }, calc: { incomeMinor: string; expensesMinor: string },
  year: number, source: string, closed: { on: string; live: { incomeMinor: string; expensesMinor: string } } | null = null): Difference[] {
  const result: Difference[] = [];
  for (const [title, field] of [["доход", "incomeMinor"], ["расходы и амортизация", "expensesMinor"]] as const) {
    if (book[field] === calc[field]) continue;
    const explained = closed && closed.live[field] === book[field]
      ? `год закрыт ${closed.on.split("-").reverse().join(".")}: модель 100 держит цифры закрытия, после закрытия изменилось на ${euro((BigInt(book[field]) - BigInt(calc[field])).toString())}`
      : null;
    result.push({ area: "IRPF", period: String(year), document: null, title: `${title} (${source})`, book: euro(book[field]), calc: euro(calc[field]), explained });
  }
  return result;
}

/** A document counted in different years by the books and the calculation, where the norm reads both ways. */
export type Ambiguity = { document: string; number: string; title: string; bookYear: number; calcYear: number; minor: string; text: string };
const ambiguityText = (shift: YearShift, twice: boolean) => {
  // The calculation counts it in the book's year too (its compared year agrees without the move): said as its defect.
  const counted = twice ? `расчёт считает его дважды — в ${shift.bookYear} и ещё раз в ${shift.calcYear} (дефект расчёта по начислению, исправляется отдельно)` : null;
  return shift.kind === "correction"
    ? `Исправление счёта: книга — в году исправления (${shift.bookYear}), ${counted ?? `расчёт — в году счёта (${shift.calcYear})`}. Ошибка относится к году операции, скидка, данная позже, — к году, когда дана (ст. 80.Dos LIVA; NRV 14ª PGC): вопрос бухгалтеру.`
    : `Счёт подан поздно: книга — в году операции (${shift.bookYear}), ${counted ?? `расчёт — в году периода IVA, куда его поставило размещение (${shift.calcYear})`}. По ст. 14.1.a LIRPF доход — по дате операции; вопрос бухгалтеру.`;
};

/** The shifts touching a year whose move makes the books' income equal the calculation's — the fewest of them; `null` — none. */
function movesOf(year: number, bookIncome: bigint, calcIncome: bigint, own: readonly YearShift[]): YearShift[] | null {
  const delta = (shift: YearShift) => (shift.calcYear === year ? BigInt(shift.minor) : 0n) - (shift.bookYear === year ? BigInt(shift.minor) : 0n);
  // A year holds a handful of such documents; beyond 12 the search is not tried and the difference stays red.
  if (own.length > 12) return null;
  let best: YearShift[] | null = null;
  for (let mask = 1; mask < 1 << own.length; mask++) {
    const picked = own.filter((_, index) => mask & (1 << index));
    if (best && picked.length >= best.length) continue;
    if (bookIncome + picked.reduce((sum, shift) => sum + delta(shift), 0n) === calcIncome) best = picked;
  }
  return best;
}

/**
 * The IRPF of the years where the books and the calculation may place some documents in different years (devengo: a
 * correction in the next year, a late import). Where the books' income with some of those documents moved to the
 * calculation's year equals the calculation's exactly, the income difference is an ambiguity of the norm — named with its
 * documents and amounts, apart, never red (review 2 of K2a, 4). A document the calculation counts in both years (moved in
 * its calculation's year, while its book's year, compared and settled, agrees without the move) is named as the
 * calculation's defect.
 * Costs are compared as usual.
 */
export function reconcileIrpfYears(rows: readonly { year: number; book: { incomeMinor: string; expensesMinor: string }; calc: { incomeMinor: string; expensesMinor: string };
  closed?: Parameters<typeof reconcileIrpf>[4] }[], source: string, shifts: readonly YearShift[]) {
  const differences: Difference[] = [];
  const used = new Map<number, { moves: YearShift[]; settled: boolean }>();
  for (const row of rows) {
    const plain = reconcileIrpf(row.book, row.calc, row.year, source, row.closed ?? null);
    const open = plain.some(item => item.explained === null && item.title.startsWith("доход"));
    const moves = open ? movesOf(row.year, BigInt(row.book.incomeMinor), BigInt(row.calc.incomeMinor), shifts.filter(shift => shift.bookYear === row.year || shift.calcYear === row.year)) : null;
    // A year whose income is settled — equal, or equal with its moves — can say a document was not moved in it.
    used.set(row.year, { moves: moves ?? [], settled: !open || moves !== null });
    differences.push(...moves ? plain.filter(item => !item.title.startsWith("доход")) : plain);
  }
  const ambiguous: Ambiguity[] = [];
  for (const { moves } of used.values()) {
    for (const shift of moves) {
      if (ambiguous.some(item => item.document === shift.document && item.calcYear === shift.calcYear)) continue;
      const own = used.get(shift.bookYear);
      const twice = Boolean(own?.settled && !own.moves.includes(shift));
      ambiguous.push({ document: shift.document, number: shift.number, title: shift.title, bookYear: shift.bookYear, calcYear: shift.calcYear, minor: shift.minor,
        text: ambiguityText(shift, twice) });
    }
  }
  return { differences, ambiguous };
}
