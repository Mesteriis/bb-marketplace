// The one model of «a business expense for IRPF» (estimación directa simplificada): the purchase rows of IVA (slice A)
// give each invoice and debit once, and the IRPF expense is what stays a cost after model 303 — the base without the
// IVA deducted there, the whole amount when nothing was deducted. Outside IVA but costs: RETA and bank fees of the
// autónomo. An expense the owner turned into a fixed asset leaves the list; its depreciation takes its place.
import { matchDebits } from "../spain-tax/purchases.ts";
import { purchaseRows, type VatDebit, type VatExpense } from "../spain-tax/quarter.ts";
import type { CompensationMark } from "../expenses/compensation.ts";
import { outsideExpenseKinds } from "../spain-tax/scope.ts";
import type { VatRow } from "../spain-tax/contract.ts";
import { invoiceId, type InvoiceDecision } from "../spain-tax/invoices.ts";
import type { SupplierDecision } from "../spain-tax/suppliers.ts";
import { supplierTitle } from "../spain-tax/suppliers.ts";
import { dayText, plural } from "../spain-tax/text.ts";
import { assetGroups, depreciationOf, depreciationThrough, type FixedAsset } from "./assets.ts";
import { lawRules, type LowValueRule } from "./low-value.ts";
import type { DeductionRow, DeductionsView } from "./contract.ts";

export type DeductionsInput = {
  year: number;
  /** Ledger expenses with their debits matched (`matchDebits`) and the autónomo's debits no invoice stands behind. */
  expenses: readonly VatExpense[]; debits: readonly VatDebit[];
  /** The autónomo's debits outside IVA that are still costs: RETA, bank fees. */
  outside: readonly VatDebit[];
  decisions: ReadonlyMap<string, SupplierDecision>; invoices: ReadonlyMap<string, InvoiceDecision>;
  assets: readonly FixedAsset[];
  /** The start of the activity (alta): nothing before it is deducted or depreciated. */
  activityFrom: string | null;
  /** The compensation marks of Ledger expenses by `invoiceId` (expenses.compensationLedger): the only word on a client's
   * reimbursement. */
  compensations?: ReadonlyMap<string, CompensationMark>;
  /** Escaso valor versions (the law's by default). */
  rules?: readonly LowValueRule[];
  /**
   * Years closed with an earlier version: their compensations keep the earlier rule (received next year — net 0 in the
   * expense's year), and no later year counts that reimbursement again.
   */
  earlierRuleYears?: ReadonlySet<number>;
  /**
   * The years' criteria of imputation (absent year — cash, as the books count it). By cash a Ledger expense is a cost of the
   * day its linked debit paid it (tax audit item 3); absent — every expense on its invoice's day, as before.
   */
  criteria?: ReadonlyMap<number, "cash" | "accrual">;
};

const dayOf = (date: string) => date.split("-").reverse().join(".");
/** The note of the part of an expense no linked debit paid (by cash): it stays on the invoice's day. */
export const unconfirmedPaymentNote = "Кассовый критерий: дата оплаты не подтверждена выпиской — расход по дате счёта.";

/**
 * By cash («cobros y pagos», RIRPF art. 7.2) the expense's row moves to the day of its linked debit, in the share it paid —
 * never more than the expense; the rest stays on the invoice's day. The same rule and rounding as the books (`buildBooks`).
 */
function byPayment(row: DeductionRow, expense: VatExpense | undefined, criteria: DeductionsInput["criteria"]): DeductionRow[] {
  const paid = expense?.debit;
  if (!criteria || !expense || !paid?.date || row.assetId !== null || row.irpfMinor === null) return [row];
  const criterion = (date: string) => criteria.get(Number(date.slice(0, 4))) ?? "cash";
  if (criterion(row.date) !== "cash" || criterion(paid.date) !== "cash") return [row];
  const cost = BigInt(row.irpfMinor);
  if (cost <= 0n) return [row];
  const gross = expense.currency === "EUR" ? BigInt(expense.minor) : paid.currency === "EUR" ? BigInt(paid.minor) : 0n;
  const part = paid.currency !== "EUR" || gross <= 0n || BigInt(paid.minor) >= gross ? cost : (cost * BigInt(paid.minor) * 2n + gross) / (2n * gross);
  const moved: DeductionRow = { ...row, date: paid.date, quarter: quarterOfDate(paid.date), irpfMinor: part.toString(),
    note: [row.note, `Кассовый критерий: расход по дате списания ${dayOf(paid.date)}.`].filter(Boolean).join(" ") };
  if (part === cost) return [moved];
  return [moved, { ...row, id: `unpaid:${row.id}`, irpfMinor: (cost - part).toString(), paidMinor: "0", vatDeductedMinor: "0", candidate: null,
    note: unconfirmedPaymentNote }];
}

/** Equipment sellers: an expense of theirs above EUR 300 is a candidate to depreciate. */
const equipmentSellers = /\b(amazon|amzn|apple|pccomponentes|media\s*markt|mediamarkt|dell|lenovo|fnac|el\s+corte\s+ingl[eé]s|ikea|leroy\s+merlin|samsung|logitech|bq)\b/iu;
const candidateFromMinor = 30_001n;

export const deductionAssumptions = [
  "Деловые расходы — те же, что у IVA: расходы Ledger по дате счёта, подписки autónomo, операции, размеченные владельцем; связанное со счётом списание второй раз не входит.",
  "Расход IRPF = база строки 303: без IVA, вычтенного в 303; невычтенный IVA (режимы 3 и 5, без счёта) входит в расход.",
  "Seguridad Social (RETA) и комиссии банка autónomo — расход полной суммой.",
  "Возмещаемые клиентом расходы — по отметкам компенсаций: в счёте клиенту — брутто (расход и доход по оплате счёта, ст. 28.1 LIRPF → правила IS); «компенсировано» вне счёта — нетто 0; без отметки получения — расход полностью. Одинаково в 130 и 100 — ждёт PBA.",
  "Расходы до начала деятельности не вычитаются; налоги (расход Ledger вида «налог», платежи AEAT) — не расход.",
  "Амортизация — tabla simplificada (Orden 27.03.1998), максимальный коэффициент группы, по дням; новое до 300 € — целиком в году ввода (ст. 12.3.e LIS, до 25 000 € в год). Ускоренная ERD (ст. 103 LIS) не применяется — ждёт PBA.",
];

const keyOf = (account: string, id: string) => `${account}\u0000${id}`;
const quarterOfDate = (date: string) => Math.ceil(Number(date.slice(5, 7)) / 3);
const reimbursedDebitNote = "Возмещается клиентом — оформите расходом Ledger и отметьте получение в компенсациях.";
const dueNote = "Возмещается клиентом — отметьте получение в компенсациях.";
const invoicedNote = "В счёте клиенту: брутто — расход вычитается, возмещение — доход по оплате счёта (ждёт PBA).";

function rowOf(vat: VatRow, reason: DeductionRow["reason"], reimbursed: boolean, assetId: string | null, candidate: string | null): DeductionRow {
  const foreign = vat.treatment === "foreign_currency";
  const deducted = vat.treatment === "es_vat" ? vat.deductibleMinor : "0";
  const paid = foreign ? "0" : (BigInt(vat.baseMinor) + BigInt(deducted)).toString();
  return { id: vat.id, quarter: quarterOfDate(vat.date), date: vat.date, title: vat.title, account: vat.account, expense: vat.expense,
    reference: vat.reference, treatment: vat.treatment, basis: vat.basis, reason, paidMinor: paid, vatDeductedMinor: deducted,
    irpfMinor: foreign ? null : vat.baseMinor, assetId, candidate, reimbursed,
    note: [vat.note, reimbursed ? reimbursedDebitNote : null].filter(Boolean).join(" ") || null };
}

/**
 * A purchase used for the activity in part (small slice 5, item 3; review of it, finding 1). For a service or a supply (a
 * subscription) the share of business use is the owner's estimate — no article settles it for IRPF, the accountant
 * confirms; it is taken alike for every IVA regime (a Spanish invoice has its base cut by the share already, art. 95 LIVA).
 * A fixed asset is not cut: art. 29.2 LIRPF / 22.3 RIRPF — «En ningún caso serán susceptibles de afectación parcial elementos
 * patrimoniales indivisibles» — so the whole sum is kept beside it (`wholeMinor`) and an asset made of the expense takes that,
 * as before the slice. Half a cent away from zero, as 303 cuts it.
 */
function businessShare(row: DeductionRow, percent: number | undefined): DeductionRow {
  if (percent === undefined || row.treatment === "es_vat" || row.irpfMinor === null || row.assetId !== null) return row;
  const minor = BigInt(row.irpfMinor);
  const part = (minor < 0n ? -((-minor * BigInt(percent) + 50n) / 100n) : (minor * BigInt(percent) + 50n) / 100n).toString();
  return { ...row, irpfMinor: part, wholeMinor: row.irpfMinor,
    note: [row.note, `Расход IRPF — доля делового использования ${percent} %: оценка владельца, требует подтверждения бухгалтера.`].filter(Boolean).join(" ") };
}

export function irpfDeductions(given: DeductionsInput): DeductionsView {
  // IRPF reads an expense in another currency by the euros its debit paid, not the owner's rate of 303 — until the
  // accountant answers which one it is (old tails of the tax audit, review 1 of move 1; accountant's question № 5).
  const input = { ...given, expenses: given.expenses.map(({ fx: _rate, ...row }) => row) };
  const { year } = input;
  const inYear = (date: string) => date.startsWith(`${year}-`);
  const started = (date: string) => !input.activityFrom || date >= input.activityFrom;
  const assetBySource = new Map(input.assets.flatMap(asset => asset.source ? [[invoiceId(asset.source), asset.id] as const] : []));
  const debitInfo = new Map([...input.debits, ...input.outside].map(row => [keyOf(row.account, row.id), row]));
  const expenseInfo = new Map(input.expenses.map(row => [invoiceId(row), row]));

  // One payment, one deduction: an outside-IVA debit a Ledger expense stands behind (linked, or the same supplier, sum
  // and within five days, as in IVA) is the expense's own row.
  const outside = matchDebits(input.expenses.filter(row => !outsideExpenseKinds.has(row.category)), input.outside).debits;
  const early = purchaseRows(input, date => inYear(date) && !started(date)).length
    + outside.filter(row => inYear(row.date) && !started(row.date)).length;
  // By cash an expense of the year before or after may be paid in this one: its rows are read, and kept by their own day.
  const near = (date: string) => Math.abs(Number(date.slice(0, 4)) - year) <= (input.criteria ? 1 : 0);
  const vatRows = purchaseRows(input, date => near(date) && started(date));
  const rows: DeductionRow[] = vatRows.flatMap(vat => {
    if (vat.expense) {
      const id = invoiceId(vat.expense);
      const assetId = assetBySource.get(id) ?? null;
      const expense = expenseInfo.get(id);
      const amount = vat.treatment === "foreign_currency" ? 0n : BigInt(vat.baseMinor);
      const looksLike = expense && (expense.category === "equipment" || equipmentSellers.test(expense.supplier));
      const candidate = !assetId && looksLike && amount >= candidateFromMinor
        ? "Похоже на оборудование от 300 € — проверьте: амортизировать как основное средство?" : null;
      return byPayment(byMark(businessShare(rowOf(vat, "expense", false, assetId, candidate), expense?.vat?.businessPercent), input.compensations?.get(id), year,
        input.earlierRuleYears?.has(year) ?? false), expense, input.criteria).filter(row => inYear(row.date));
    }
    if (!inYear(vat.date)) return [];
    const debit = vat.account ? debitInfo.get(keyOf(vat.account, vat.id)) : undefined;
    return [rowOf(vat, debit?.reason ?? "business", Boolean(debit?.reimbursed), null, null)];
  });
  for (const debit of outside.filter(row => inYear(row.date) && started(row.date))) {
    const amount = debit.minor.startsWith("-") ? debit.minor.slice(1) : `-${debit.minor}`;
    const foreign = debit.currency !== "EUR";
    rows.push({ id: debit.id, quarter: quarterOfDate(debit.date), date: debit.date, title: supplierTitle(debit.description), account: debit.account,
      expense: null, reference: null, treatment: foreign ? "foreign_currency" : "outside_vat", basis: "none", reason: debit.reason,
      paidMinor: foreign ? "0" : amount, vatDeductedMinor: "0", irpfMinor: foreign ? null : amount, assetId: null, candidate: null,
      reimbursed: Boolean(debit.reimbursed), note: foreign ? `Списание в ${debit.currency}: нужна сумма в EUR.` : "Вне IVA, расход IRPF полной суммой." });
  }
  // A compensation received outside an invoice in this year for an expense of an earlier one: the earlier year keeps its
  // expense, the reimbursement is this year's — a negative deduction on its day (art. 28.1 LIRPF).
  for (const vat of purchaseRows(input, date => date < `${year}-01-01` && started(date))) {
    if (!vat.expense || vat.treatment === "foreign_currency" || assetBySource.has(invoiceId(vat.expense))) continue;
    // The expense's year was closed with the earlier rule: the reimbursement already netted it there.
    if (input.earlierRuleYears?.has(Number(vat.date.slice(0, 4)))) continue;
    const mark = input.compensations?.get(invoiceId(vat.expense));
    if (!mark || mark.state !== "settled" || mark.invoice || !inYear(mark.settledOn) || BigInt(vat.baseMinor) <= 0n) continue;
    rows.push({ id: `compensation:${vat.expense.expenseId}`, quarter: quarterOfDate(mark.settledOn), date: mark.settledOn,
      title: `Возмещение клиентом: ${vat.title}`, account: null, expense: vat.expense, reference: vat.reference, treatment: vat.treatment,
      basis: vat.basis, reason: "expense", paidMinor: "0", vatDeductedMinor: "0", irpfMinor: `-${vat.baseMinor}`, assetId: null, candidate: null,
      reimbursed: true, note: `Расход ${dayText(vat.date)} возмещён клиентом вне счёта ${dayText(mark.settledOn)}: доход этого года (ст. 28.1 LIRPF) — ждёт бухгалтера.` });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const counted = (row: DeductionRow) => row.irpfMinor !== null && row.assetId === null;
  const sum = (list: readonly DeductionRow[]) => list.filter(counted).reduce((total, row) => total + BigInt(row.irpfMinor!), 0n);
  const yearAssets = input.assets;
  let before = 0n;
  const quarters = [1, 2, 3, 4].map(quarter => {
    const through = `${year}-${String(quarter * 3).padStart(2, "0")}-${quarter === 1 || quarter === 4 ? "31" : "30"}`;
    const accrued = depreciationThrough(yearAssets, through, input.activityFrom, input.rules ?? lawRules).minor;
    const own = rows.filter(row => row.quarter === quarter);
    const expenses = sum(own);
    const depreciation = accrued - before;
    before = accrued;
    return { quarter, expensesMinor: expenses.toString(), depreciationMinor: depreciation.toString(), totalMinor: (expenses + depreciation).toString(),
      count: own.filter(counted).length };
  });
  const depreciation = depreciationOf(yearAssets, year, input.activityFrom, input.rules ?? lawRules).filter(row => row.yearMinor !== "0" || row.asset.inServiceOn.startsWith(`${year}-`))
    .map(row => ({ ...row, ratePercent: assetGroups[row.asset.group].ratePercent, groupLabel: assetGroups[row.asset.group].label }));
  const expenses = sum(rows);
  const depreciationTotal = depreciation.reduce((total, row) => total + BigInt(row.yearMinor), 0n);

  const foreign = rows.filter(row => row.irpfMinor === null).length;
  const candidates = rows.filter(row => row.candidate).length;
  const reimbursed = rows.filter(row => row.reimbursed).length;
  const conflicts = depreciation.filter(row => row.conflict).length;
  const frozenInConflict = depreciation.filter(row => row.asset.writeOff?.source.startsWith("конфликт версий")).length;
  const issues = [
    ...foreign ? [`Счета в валюте без суммы в EUR: ${foreign} — не вычтены.`] : [],
    ...early && input.activityFrom ? [`До начала деятельности (${dayText(input.activityFrom)}): ${early} — не вычтены (ждёт PBA).`] : [],
    ...candidates ? [`Похоже на оборудование: ${candidates} ${plural(candidates, "расход", "расхода", "расходов")} — проверьте, не амортизировать ли.`] : [],
    ...reimbursed ? [`Возмещаемые клиентом: ${reimbursed} — брутто, ждёт PBA.`] : [],
    ...conflicts ? [`Конфликт версий порога escaso valor: ${conflicts} — укажите приоритет и основание; расчёт неполный.`] : [],
    ...frozenInConflict ? [`Закрыто при конфликте версий порога: ${frozenInConflict} — зафиксировано по таблице.`] : [],
  ];
  return { year, review: "needs_review", activityFrom: input.activityFrom, quarters, rows, depreciation,
    expensesMinor: expenses.toString(), depreciationMinor: depreciationTotal.toString(), totalMinor: (expenses + depreciationTotal).toString(),
    issues, assumptions: deductionAssumptions };
}

/** A Ledger expense the client reimburses, by its compensation mark: received apart from an invoice — net 0; in an
 * invoice to the client — gross (the income is that invoice's payment); marked due — the whole expense until received. */
function byMark(row: DeductionRow, mark: CompensationMark | undefined, year: number, earlierRule = false): DeductionRow {
  if (!mark || mark.state === "none") return row;
  const note = (text: string) => [row.note, text].filter(Boolean).join(" ");
  if (mark.state === "due") return { ...row, reimbursed: true, note: note(dueNote) };
  if (mark.state === "invoiced" || mark.invoice) return { ...row, reimbursed: true, note: note(invoicedNote) };
  if (row.irpfMinor === null || BigInt(row.irpfMinor) <= 0n) return { ...row, reimbursed: true };
  // Received in a later year: this year's expense stands; the reimbursement is that year's (art. 28.1 LIRPF).
  if (mark.settledOn > `${year}-12-31` && !earlierRule) return { ...row, reimbursed: true,
    note: note(`Компенсировано клиентом ${dayText(mark.settledOn)} — в следующем году: расход ${year} не меняется, возмещение — доход ${mark.settledOn.slice(0, 4)} года (ст. 28.1 LIRPF) — ждёт бухгалтера.`) };
  return { ...row, reimbursed: true, irpfMinor: "0",
    note: note(`Компенсировано клиентом ${dayText(mark.settledOn)} вне счёта: нетто 0 (ст. 28.1 LIRPF) — ждёт PBA.`) };
}

/** What the tax target (model 130) subtracts through a day of the year: dated expense rows and depreciation so far. */
export type TaxDeductions = {
  rows: readonly { date: string; minor: string; account: string; accountTitle: string; id: string; description: string;
    reason: "expense" | "subscription" | "business" | "asset" }[];
  depreciationThrough(date: string): { minor: bigint; rows: { id: string; title: string; minor: bigint }[] };
  /** The deductions view's issues of a year (a conflict of escaso valor versions makes it incomplete). */
  issuesFor(year: number): readonly string[];
  /** The live rows, before a filed 130 or a closing froze them, by the books' document (K2b, check 2). */
  live: readonly { document: string; date: string; minor: string; title: string; hintVatMinor: string | null }[];
};

/** The tax target's deductions from the model: every year's counted rows, depreciation on any day. */
/** The books' document of a deduction row (K2b, check 2): the key the books give the same purchase, cost or reimbursement. */
export function bookDocumentOf(row: Pick<DeductionRow, "id" | "expense" | "account" | "treatment">) {
  if (row.expense) return row.id.startsWith("compensation:") ? `compensation:purchase:${row.expense.expenseId}` : `purchase:${row.expense.expenseId}`;
  return row.treatment === "outside_vat" && row.account ? `cost:${row.account}:${row.id}` : `purchase:${row.id}`;
}

export function taxDeductions(views: readonly DeductionsView[], assets: readonly FixedAsset[], accountTitle: (account: string | null) => string,
  activityFrom: string | null = null, rules: readonly LowValueRule[] = lawRules, liveViews: readonly DeductionsView[] = [],
  /** A day of a filed 130 quarter of an open year: the cumulative 130 of a later quarter counts its live rows. */
  filed?: (date: string) => boolean): TaxDeductions {
  const rowsOf = (list: readonly DeductionsView[]) => list.flatMap(view => view.rows.filter(row => row.irpfMinor !== null && row.assetId === null).map(row => ({
    date: row.date, minor: row.irpfMinor!, account: row.account ?? "", accountTitle: accountTitle(row.account), id: row.expense ? row.expense.expenseId : row.id,
    description: row.title, reason: row.reason,
  })));
  return {
    ...filed && liveViews.length ? { whole: { rows: rowsOf(liveViews), frozen: filed } } : {},
    live: liveViews.flatMap(view => view.rows.filter(row => row.irpfMinor !== null && row.assetId === null).map(row => ({
      document: bookDocumentOf(row), date: row.date, minor: row.irpfMinor!, title: row.title,
      hintVatMinor: row.basis === "invoice_hint" ? row.vatDeductedMinor : null }))),
    rows: rowsOf(views),
    issuesFor(year) {
      return views.find(view => view.year === year)?.issues.filter(issue => issue.startsWith("Конфликт версий порога")) ?? [];
    },
    depreciationThrough(date) {
      const result = depreciationThrough(assets, date, activityFrom, rules);
      return { minor: result.minor, rows: result.rows.map(row => ({ id: row.asset.id, title: row.asset.title, minor: row.minor })) };
    },
  };
}
