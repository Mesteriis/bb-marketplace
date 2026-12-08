// K2b, stage 3, «старый расчёт = новый» by devengo through the core, 1 000 random pairs of years: the target of model 130
// and the year's figures (model 100) counted by the frozen former code (tests/support/former-tax.ts, origin/main 51d41733),
// which by devengo takes income from the invoices (`incomeRecognition`, as the adapter builds it: a sale on its day, a
// correction where its 303 row stands, at its own day while a list holds it), and counted reading the record books built
// by `buildBooks` from the same sale documents — to the cent. Mixed years (one by cash, one by devengo), corrections of an
// invoice of the other year, held corrections, USD sales, negative bases, quarters whose 130 is filed, depreciation, costs.
// Then mutations of the books (± income, a lost line, the wrong year): the reconciliation of the year is never «Сходятся».
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBooks } from "../../src/core/books/build.ts";
import type { SaleDocument } from "../../src/core/books/documents.ts";
import { booksIrpf } from "../../src/core/books/irpf.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { booksVerdict, irpfOfYear, reconcileIrpf } from "../../src/core/books/reconcile.ts";
import { yearTaxTarget, yearTotals, type IncomeRecognition, type TaxDeductions } from "../../src/core/cashflow/tax.ts";
import { yearTaxTarget as formerYearTaxTarget, yearTotals as formerYearTotals } from "../support/former-tax.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const quarterOfDay = (date: string) => Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
const quarterEnd = (year: number, q: number) => `${year}-${pad(q * 3)}-${q === 1 || q === 4 ? "31" : "30"}`;
const regime = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "test", confirmed: true };
const client = { id: "c", name: "Cliente", country: "ES", taxId: "B00000000", taxKind: "es_business" };

export function accrualYear(seed: number) {
  const next = generator(seed);
  const criteria = new Map<number, "accrual" | "cash">([[2026, next(3) ? "accrual" : "cash"], [2027, next(3) ? "accrual" : "cash"]]);
  if (![...criteria.values()].includes("accrual")) criteria.set(2027, "accrual");
  const today = next(3) === 0 ? `2026-${pad(4 + next(9))}-${pad(1 + next(28))}` : `2027-${pad(1 + next(12))}-${pad(1 + next(28))}`;
  const day = (year: number) => `${year}-${pad(1 + next(12))}-${pad(1 + next(28))}`;
  const sales: SaleDocument[] = [];
  const invoices: { date: string; base: bigint }[] = [];
  for (let index = 0; index < 1 + next(6); index++) {
    const date = day(2026 + next(2));
    if (date > today) continue;
    const base = BigInt(1_000 + next(900_000));
    const usd = next(12) === 0;
    invoices.push({ date, base });
    sales.push({ key: `sale:s${index}`, invoice: `s${index}`, number: `N-${index}`, date, issuedOn: date, currency: usd ? "USD" : "EUR", client, baseMinor: base.toString(),
      vat: "domestic", rate: "21", quotaMinor: null, origin: null, retention: null, placed: { period303: { year: Number(date.slice(0, 4)), quarter: quarterOfDay(date) }, date303: date } });
  }
  // Corrections: of an invoice of the same or the year before; 303 places one in its invoice's period, at its own day, or holds it.
  for (let index = 0; index < next(4) && invoices.length; index++) {
    const origin = invoices[next(invoices.length)];
    const date = day(Number(origin.date.slice(0, 4)) + next(2));
    if (date > today || date < origin.date) continue;
    const where = next(3);
    const date303 = where === 0 ? origin.date : where === 1 ? date : null;
    sales.push({ key: `sale:r${index}`, invoice: `r${index}`, number: `R-${index}`, date, issuedOn: date, currency: "EUR", client,
      baseMinor: (-BigInt(1 + next(Number(origin.base)))).toString(), vat: "domestic", rate: "21", quotaMinor: null, origin: { date: origin.date }, retention: null,
      placed: { period303: date303 ? { year: Number(date303.slice(0, 4)), quarter: quarterOfDay(date303) } : null, date303 } });
  }
  // The calculation's own income by devengo, as the adapter builds it (irpf/service.ts, recognitionOf).
  const accrual: IncomeRecognition["accrual"][number][] = sales.filter(sale => sale.currency === "EUR").map(sale => ({ id: sale.invoice,
    date: sale.origin ? sale.placed.date303 ?? sale.date : sale.date, minor: sale.baseMinor, description: `Счёт № ${sale.number}` }));
  const incomeRecognition: IncomeRecognition = { criteria, accrual };
  // Costs and depreciation: the same rows in the model and in the books.
  const lines: BookLine[] = [];
  const rows: TaxDeductions["rows"][number][] = [];
  const head = { number: null, title: "Doc", counterparty: null, currency: "EUR", vat: null } as const;
  for (let index = 0; index < next(5); index++) {
    const date = day(2026 + next(2));
    const minor = (next(6) === 0 ? -1n : 1n) * BigInt(100 + next(300_000));
    const document = next(3) === 0 ? `cost:c${index}` : `purchase:p${index}`;
    rows.push({ date, minor: minor.toString(), account: "", accountTitle: "Книги учёта", id: document, description: "Doc", reason: "expense" });
    lines.push({ ...head, book: "received", document, operationOn: date, period: { year: Number(date.slice(0, 4)), quarter: quarterOfDay(date) }, irpf: { minor: minor.toString(), date } });
  }
  const quotas = [2026, 2027].flatMap(year => [1, 2, 3, 4].filter(q => quarterEnd(year, q) < today && next(3) === 0).map(q => ({ year, q, minor: BigInt(1 + next(50_000)) })));
  for (const quota of quotas) lines.push({ ...head, book: "assets", document: `asset:m:${quota.year}Q${quota.q}`, operationOn: "2026-01-02",
    period: { year: quota.year, quarter: quota.q }, irpf: { minor: quota.minor.toString(), date: quarterEnd(quota.year, quota.q) } });
  const filed = new Set([1, 2, 3, 4].filter(q => quarterEnd(2026, q) < today && next(4) === 0).map(q => `2026:${q}`));
  const deductions: TaxDeductions = { rows, depreciationThrough(date) {
    const minor = quotas.filter(quota => quarterEnd(quota.year, quota.q) <= date && date.startsWith(String(quota.year))).reduce((sum, quota) => sum + quota.minor, 0n);
    return { minor, rows: minor ? [{ id: "m", title: "Doc", minor }] : [] };
  } };
  const built = buildBooks({ today, activityFrom: null, sales, suplidos: [], purchases: [], costs: [], payments: [], advances: [], assets: [], rules: [], criteria });
  const all = [...built.lines, ...lines];
  const input = { today, operations: [], subscriptions: new Map(), archivePayments: [], archiveDeclarations: [], regime, deductions, incomeRecognition };
  const books = (bookLines: readonly BookLine[]) => booksIrpf({ lines: bookLines, running: [], today, criteria, closedYears: new Set(), filed130: filed });
  return { input, all, books, criteria, today, sales, next };
}

const shape = (target: ReturnType<typeof yearTaxTarget>) => [target.year, target.incomeMinor, target.expensesMinor, target.netMinor, target.advanceMinor,
  target.quarters.map(row => [row.quarter, row.estimateMinor, row.accruedMinor])];

test("K2b, этап 3: старый расчёт = новый при начислении через ядро — доход, расходы, итог, оценка каждого квартала и цифры обоих лет до цента (1 000 пар лет)", () => {
  const seen = { accrualYears: 0, mixed: 0, crossYear: 0, held: 0, usd: 0, negative: 0 };
  const mismatched: string[] = [];
  for (let round = 0; round < 1000; round++) {
    const { input, all, books, criteria, sales } = accrualYear(91000 + round);
    const now = { ...input, books: books(all) };
    if (JSON.stringify(shape(yearTaxTarget(now))) !== JSON.stringify(shape(formerYearTaxTarget(now)))) mismatched.push(`год ${round}: цель`);
    for (const year of [2026, 2027]) {
      const a = yearTotals(now, year);
      const b = formerYearTotals(now, year);
      if (a.incomeMinor !== b.incomeMinor || a.expensesMinor !== b.expensesMinor) mismatched.push(`год ${round}: ${year} ${b.incomeMinor}/${b.expensesMinor} → ${a.incomeMinor}/${a.expensesMinor}`);
    }
    seen.accrualYears += [...criteria.values()].filter(value => value === "accrual").length;
    if (new Set(criteria.values()).size === 2) seen.mixed++;
    seen.crossYear += sales.filter(sale => sale.origin && sale.origin.date.slice(0, 4) !== sale.date.slice(0, 4)).length;
    seen.held += sales.filter(sale => sale.origin && !sale.placed.date303).length;
    seen.usd += sales.filter(sale => sale.currency !== "EUR").length;
    seen.negative += sales.filter(sale => sale.baseMinor.startsWith("-")).length;
  }
  assert.deepEqual(mismatched, []);
  assert.ok(seen.accrualYears > 1300 && seen.mixed > 400 && seen.crossYear > 100 && seen.held > 80 && seen.usd > 100 && seen.negative > 300, JSON.stringify(seen));
});

test("K2b, этап 3: мутации книги при начислении (± доход, потерянная строка, не тот год) — сверка года никогда не «Сходятся»; без мутаций — всегда (1 000 пар лет)", () => {
  const kinds = { plus: 0, minus: 0, lost: 0, year: 0, clean: 0 };
  for (let round = 0; round < 1000; round++) {
    const { input, all, books, criteria, next } = accrualYear(95000 + round);
    const candidates = all.filter(line => line.document.startsWith("sale:") && line.irpf);
    const kind = candidates.length && next(5) ? (["plus", "minus", "lost", "year"] as const)[next(4)] : "clean";
    let mutated = all;
    if (kind !== "clean") {
      const target = candidates[next(candidates.length)];
      const day = target.irpf!.date;
      const other = `${Number(day.slice(0, 4)) === 2026 ? 2027 : 2026}${day.slice(4)}`;
      mutated = kind === "lost" ? all.filter(line => line !== target) : all.map(line => line !== target ? line
        : { ...line, irpf: kind === "year" ? { ...line.irpf!, date: other } : { ...line.irpf!, minor: (BigInt(line.irpf!.minor) + (kind === "plus" ? 1n : -1n) * BigInt(1 + next(10_000))).toString() } });
    }
    kinds[kind]++;
    // As books.reconcile: each year against the target counted from the (mutated) books and against the former selection.
    const now = { ...input, books: books(mutated) };
    const differences = [2026, 2027].flatMap(year => {
      const book = irpfOfYear(mutated, year, [], input.today);
      const target = yearTotals(now, year);
      const former = yearTotals(input, year);
      return [...reconcileIrpf(book, target, year, "сбор года модели 130", null, target.held, target.mismatches),
        ...reconcileIrpf(book, former, year, "прежний расчёт 130", null, target.held, []).filter(row => row.explained === null)];
    });
    const ok = booksVerdict({ guardOk: true, differences, accrualYears: [] }).ok;
    assert.equal(ok, kind === "clean", `пара ${round}: ${kind} ${JSON.stringify(differences)} ${JSON.stringify([...criteria])}`);
  }
  for (const [kind, count] of Object.entries(kinds)) assert.ok(count >= 100, `${kind}: ${count}`);
});
