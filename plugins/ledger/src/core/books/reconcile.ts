// The reconciliation of the books with the calculations (K2a, review 1): two independent counts compared — the books' own
// amounts of each document (build.ts) against what 303 (spainTax.quarter), 349 and the IRPF of the year (the year's
// collection of model 130 and model 100) show. A difference names its document. The calculation explains a difference
// only by its own lists and only for exactly their amount: a filed quarter keeps its filed figures and lists the change;
// a sale its filed 303 did not hold is a rectificativa; a recorded rectificativa holds the quota of its documents; a closed
// year holds the figures it was closed with. Anything else is a discrepancy.
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { BookLine, BookPeriod } from "./model.ts";

export type Amounts = { baseMinor: string; vatMinor: string; deductibleMinor: string };
export type VatCalc = {
  period: BookPeriod;
  /** The documents 303 counts in the period as `spainTax.quarter` shows them (a filed quarter: as filed); `hint` — the
   *  calculation took the regime from its own hint, the owner did not decide it. */
  rows: readonly ({ key: string; title: string; hint: boolean;
    /** The invoice a hint row was counted from and its share of business use (art. 95 LIVA): the calculation took
     *  `percent` of its base and IVA. Absent without a share. */
    share?: { percent: number; baseMinor: string; vatMinor: string } } & Amounts)[];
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
        : counted?.hint && own?.unclassified && own.amounts.vatMinor === "0" && own.amounts.deductibleMinor === "0" ? hintExplained(own.amounts, counted)
        : null;
      result.push({ area: "303", period: periodText({ year, quarter }), document, title: own?.title ?? counted?.title ?? document,
        book: amountsText(own?.amounts ?? null), calc: amountsText(counted ?? null), explained });
    }
  }
  return result;
}

/** Half a cent away from zero: the share the calculation cuts (spain-tax/quarter.ts). */
const shareOf = (minor: bigint, percent: number): bigint => minor < 0n ? -shareOf(-minor, percent) : (minor * BigInt(percent) + 50n) / 100n;

/**
 * An unconfirmed regime explains exactly what the calculation names (small slice 7 and its review, finding 1): the books
 * keep the whole sum as the base without IVA, the calculation its base and the IVA it deducts by the hint — of the invoice
 * whole, or of its share of business use. Any other difference stays red.
 */
function hintExplained(book: Amounts, row: VatCalc["rows"][number]): string | null {
  if (row.deductibleMinor === "0") return null;
  const whole = BigInt(book.baseMinor);
  if (!row.share) return whole === BigInt(row.baseMinor) + BigInt(row.deductibleMinor)
    ? "режим счёта не подтверждён владельцем: расчёт берёт его по подсказке, книга IVA не считает — укажите режим в «Налогах Испании»" : null;
  const { percent, baseMinor, vatMinor } = row.share;
  const exact = whole === BigInt(baseMinor) + BigInt(vatMinor) && BigInt(row.baseMinor) === shareOf(BigInt(baseMinor), percent)
    && BigInt(row.deductibleMinor) === shareOf(BigInt(vatMinor), percent);
  return exact ? `режим счёта не подтверждён владельцем: расчёт берёт его по подсказке и долю делового использования ${percent} % (ст. 95 LIVA), `
    + "книга — всю сумму без IVA — укажите режим в «Налогах Испании»" : null;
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
/** Cost rows the calculation keeps on purpose instead of the books' (K2b, check 1): a filed 130 quarter, an unconfirmed
 *  IVA regime; `deltaMinor` — the books' sum minus the calculation's. */
export type HeldCosts = readonly ({ reason: "filed130"; year: number; quarter: number; deltaMinor: string } | { reason: "unconfirmed"; deltaMinor: string })[];

const heldText = (held: HeldCosts) => held.map(row => row.reason === "filed130"
  ? `поданная 130 за ${romanQuarter[row.quarter - 1]} квартал ${row.year}: расходы — состав подачи, книга больше на ${euro(row.deltaMinor)}`
  : `режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на ${euro(row.deltaMinor)}`).join("; ");

/** A book line that differs from the calculation's live row of its document (K2b, check 2): never explained. */
export type CostMismatches = readonly { document: string; title: string; bookMinor: string; calcMinor: string }[];

const mismatchTitle = (row: CostMismatches[number], source: string) => {
  const delta = BigInt(row.bookMinor) - BigInt(row.calcMinor);
  return `расход документа «${row.title}» (${source}): книга ${delta > 0n ? "больше" : "меньше"} на ${euro((delta < 0n ? -delta : delta).toString())}`;
};

/**
 * `held` — what the calculation keeps apart from the books, counted from the calculation alone; `mismatches` — book lines of
 * those quarters and purchases that differ from the calculation's live row of their document. The costs' difference is
 * explained only when it is exactly `held` and no line differs; otherwise it is red, the explained part and each differing
 * document are listed apart (K2b, check 2).
 */
export function reconcileIrpf(book: { incomeMinor: string; expensesMinor: string }, calc: { incomeMinor: string; expensesMinor: string; shownExpensesMinor?: string },
  year: number, source: string, closed: { on: string; live: { incomeMinor: string; expensesMinor: string } } | null = null,
  held: HeldCosts = [], mismatches: CostMismatches = []): Difference[] {
  const result: Difference[] = [];
  const heldMinor = held.reduce((sum, row) => sum + BigInt(row.deltaMinor), 0n);
  for (const [title, field] of [["доход", "incomeMinor"], ["расходы и амортизация", "expensesMinor"]] as const) {
    if (book[field] === calc[field]) continue;
    // Only the whole difference is explained — by what changed after the closing and by the rows the calculation keeps
    // apart from the books; a remainder stays unexplained.
    const live = closed ? closed.live[field] : calc[field];
    const costs = field === "expensesMinor";
    const keeps = costs && held.length > 0 && !mismatches.length && BigInt(book[field]) - BigInt(live) === heldMinor;
    const exact = BigInt(book[field]) === BigInt(live) || keeps;
    const closing = closed && live !== calc[field]
      ? `год закрыт ${closed.on.split("-").reverse().join(".")}: модель 100 держит цифры закрытия, после закрытия изменилось на ${euro((BigInt(live) - BigInt(calc[field])).toString())}`
      : null;
    // The calculation's sum keeps the filed rows; «Кешфлоу» shows a document moved after the filing once — both named, so
    // the two sums do not read as a contradiction (small slice 9, item 4).
    const shown = costs && calc.shownExpensesMinor !== undefined && calc.shownExpensesMinor !== calc[field]
      ? `«Расчёт показывает» — сумма расчёта со строками поданных кварталов (${euro(calc[field])}); «Кешфлоу» показывает расходы года с документом, `
        + `перенесённым после подачи, один раз (${euro(calc.shownExpensesMinor)})` : null;
    const explained = !exact ? null : [closing, keeps ? heldText(held) : null, shown].filter(Boolean).join("; ") || null;
    result.push({ area: "IRPF", period: String(year), document: null, title: `${title} (${source})`, book: euro(book[field]), calc: euro(calc[field]), explained });
    if (!costs || explained !== null) continue;
    if (held.length) result.push({ area: "IRPF", period: String(year), document: null, title: `расходы: объяснённая часть (${source})`, book: euro(heldMinor.toString()),
      calc: euro("0"), explained: heldText(held) });
    for (const row of mismatches) result.push({ area: "IRPF", period: String(year), document: row.document, title: mismatchTitle(row, source),
      book: euro(row.bookMinor), calc: euro(row.calcMinor), explained: null });
  }
  return result;
}

/** Why a year «по начислению» is not reconciled (review 3 of K2a, 1). */
export const ACCRUAL_NOT_RECONCILED = "Сверка при начислении пока не выполняется: книга относит доход к дате операции, а расчёт — к периоду IVA, куда документ поставило размещение (исправление в следующем году, поздний импорт). Отличить дефект книги от такого сдвига по суммам года нельзя, поэтому IRPF этого года не сравнивается; 303 и 349 сверяются как обычно.";

/** Under the issued book's totals by devengo (review 4 of K2a, 2): what «—» in «Доход IRPF» means, the reason left to the
 * reconciliation's note above. */
export const ACCRUAL_INCOME_HIDDEN = "Доход IRPF при начислении не показан: итоги книги идут по периоду IVA, а доход при начислении относится к дате операции — сумма по периоду ввела бы в заблуждение. Почему IRPF не сверяется — в блоке сверки выше.";

/**
 * The IRPF of the years against one calculation, each as `reconcileIrpf` — by cash and by devengo alike (K2b, stage 3): the
 * books now date a sale's income by devengo by the calculation's own rule (a correction where its 303 row stands), so a
 * year is compared as it is; the shift between years review 3 of K2a found is no longer a difference to guess. A year left
 * unreconciled (`accrualYears`) — none now; kept for the answer's shape.
 */
export function reconcileIrpfYears(rows: readonly { year: number; book: { incomeMinor: string; expensesMinor: string }; calc: { incomeMinor: string; expensesMinor: string };
  closed?: Parameters<typeof reconcileIrpf>[4]; held?: HeldCosts; mismatches?: CostMismatches }[], source: string, criteria: ReadonlyMap<number, "accrual" | "cash">) {
  void criteria;
  return { differences: rows.flatMap(row => reconcileIrpf(row.book, row.calc, row.year, source, row.closed ?? null, row.held ?? [], row.mismatches ?? [])),
    accrualYears: [] as number[] };
}

/**
 * The IRPF of a year by quarter, as model 130 counts it — from 1 January to each quarter's end (small slice 8, item 1;
 * review of K2b stage 3, finding 1): a year whose sum agrees can still put an income in another quarter, and the 130 of
 * that quarter changes. Each cumulative quarter is compared as the year is (`reconcileIrpf`); where one differs, the
 * documents are named with their quarter — a book line and a row of the calculation are the same receipt when the day and
 * the sum agree. Never explained beyond what `reconcileIrpf` explains.
 */
export function reconcileIrpfQuarters(input: { year: number; source: string; lines: readonly BookLine[]; today: string;
  calcIncome: readonly { id: string; date: string; minor: string; description: string }[];
  quarters: readonly { quarter: number; book: { incomeMinor: string; expensesMinor: string }; calc: { incomeMinor: string; expensesMinor: string };
    held?: HeldCosts }[] }): Difference[] {
  const { year, source, today } = input;
  const sums = input.quarters.flatMap(row => reconcileIrpf(row.book, row.calc, year, source, null, row.held ?? [], [])
    .map(own => ({ ...own, period: periodText({ year, quarter: row.quarter }),
      title: own.title.replace(/ \(/u, ` с 1 января до конца ${romanQuarter[row.quarter - 1]} квартала (`) })));
  if (!sums.some(row => row.explained === null && row.title.startsWith("доход"))) return sums;
  const quarterOf = (date: string) => Math.ceil(Number(date.slice(5, 7)) / 3);
  const documents: Difference[] = [];
  for (let quarter = 1; quarter <= 4; quarter++) {
    const inQuarter = (date: string) => date.startsWith(`${year}-`) && date <= today && quarterOf(date) === quarter;
    const theirs = new Map<string, { id: string; description: string; minor: string }[]>();
    for (const row of input.calcIncome) if (inQuarter(row.date)) theirs.set(`${row.date}|${row.minor}`, [...theirs.get(`${row.date}|${row.minor}`) ?? [], row]);
    const where = `${romanQuarter[quarter - 1]} квартале`;
    for (const line of input.lines) {
      if (line.book !== "issued" || !line.irpf || line.outside || !inQuarter(line.irpf.date)) continue;
      const same = theirs.get(`${line.irpf.date}|${line.irpf.minor}`);
      if (same?.length) {
        same.shift();
        continue;
      }
      documents.push({ area: "IRPF", period: periodText({ year, quarter }), document: line.document,
        title: `доход документа «${line.number && !line.title.includes(line.number) ? `${line.title} · счёт № ${line.number}` : line.title}» в ${where} (${source})`,
        book: euro(line.irpf.minor), calc: euro("0"), explained: null });
    }
    for (const rows of theirs.values()) for (const row of rows) documents.push({ area: "IRPF", period: periodText({ year, quarter }), document: row.id,
      title: `доход документа «${row.description}» в ${where} (${source})`, book: euro("0"), calc: euro(row.minor), explained: null });
  }
  return [...sums, ...documents];
}

/**
 * By devengo, the income of a year by document (K2b, stage 3): each sale's IRPF part in the books against the calculation's
 * own row of the invoice (`sale:<id>`), in the year it counts them — listed where the year differs, so a lost or moved
 * document is named, never only a sum. Never explained.
 */
export function incomeByDocument(lines: readonly BookLine[], calc: readonly { id: string; minor: string; description: string }[], year: number, today: string): Difference[] {
  const book = new Map<string, { title: string; minor: bigint }>();
  for (const line of lines) {
    if (line.book !== "issued" || !line.document.startsWith("sale:") || !line.irpf || line.outside || !line.irpf.date.startsWith(`${year}-`) || line.irpf.date > today) continue;
    const own = book.get(line.document) ?? { title: line.number ? `${line.title} · счёт № ${line.number}` : line.title, minor: 0n };
    own.minor += BigInt(line.irpf.minor);
    book.set(line.document, own);
  }
  const counted = new Map<string, { title: string; minor: bigint }>();
  for (const row of calc) {
    const key = `sale:${row.id}`;
    const own = counted.get(key) ?? { title: row.description, minor: 0n };
    own.minor += BigInt(row.minor);
    counted.set(key, own);
  }
  return [...new Set([...book.keys(), ...counted.keys()])].sort().flatMap(document => {
    const own = book.get(document)?.minor ?? 0n;
    const theirs = counted.get(document)?.minor ?? 0n;
    return own === theirs ? [] : [{ area: "IRPF" as const, period: String(year), document,
      title: `доход документа «${book.get(document)?.title ?? counted.get(document)?.title ?? document}» (год отнесения ${year})`,
      book: euro(own.toString()), calc: euro(theirs.toString()), explained: null }];
  });
}

/** «Сходятся» only with the guard clean, every difference explained and no year left unreconciled by devengo. */
export function booksVerdict(input: { guardOk: boolean; differences: readonly Difference[]; accrualYears: readonly number[] }) {
  const years = [...new Set(input.accrualYears)].sort((a, b) => a - b);
  return { ok: input.guardOk && input.differences.every(row => row.explained !== null) && !years.length,
    accrual: years.length ? { years, text: ACCRUAL_NOT_RECONCILED } : null };
}
