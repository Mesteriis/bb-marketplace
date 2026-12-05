// «Налоговая цель года» (Spain): the year's IRPF advances by model 130 from what Ledger already holds. Ordinary IRPF,
// estimación directa normal, 20 % of the net income of the activity year to date, through `tax-forecast`. Every
// figure is an estimate waiting for the gestoría (PBA). The Russian contour (salary, НДФЛ) never enters.
import { neutralSpheres } from "../personal/label.ts";
import { isAeatTaxPayment } from "../personal/tax-payment.ts";
import { autonomoReason } from "./autonomo.ts";
import { addDays, daysBetween } from "../subscriptions/dates.ts";
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import { simplifiedAllowance } from "../tax-forecast/irpf.ts";
import type { TaxTarget } from "./contract.ts";

export type CashOperation = {
  account: string; id: string; date: string; minor: string; currency: string; description: string; accountTitle: string;
  region: "ES" | "RU"; sphere: string; category: string | null;
  /** Who set the sphere: `owner` or `rule` are the owner's word; `default` follows the account. */
  source: string;
  invoice: unknown | null; expense: unknown | null; subscription: { id: string; title: string } | null;
};
export type SubscriptionFact = {
  id: string; title: string; region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; category: string | null;
  reimbursedBy: string | null;
};
/** A payment of the AEAT archive, by the model and year of its declaration. */
export type ArchivePayment = {
  id: string; model: string; year: number;
  /** The declaration it pays (its period and model); absent in older callers. */
  declarationId?: string;
  /** The quarter of the declaration's period (1T–4T); `null` when the period is not a quarter. */
  quarter: number | null; paidOn: string; minor: string; bank: { account: string; operationId: string } | null;
};

/** The IRPF regime of the activity: from a tax planning profile when there is one. */
export type TaxRegime = {
  method: "normal" | "simplified"; activity: "business" | "professional"; startsOn: string | null; source: string; confirmed: boolean;
};

/** A declaration of the AEAT archive by model and quarter: a filed 130 is the quarter's advance, whatever Ledger estimates. */
export type ArchiveDeclaration = { id: string; model: string; year: number; quarter: number | null;
  /** The filed result the owner entered (signed); absent — only the payments tell the filed sum. */
  resultMinor?: string };

const scenario = { kind: "scenario", id: "cashflow-owner-irpf-130" } as const;
/** No art. 110.3(c) reduction: the last year's net income is taken as above EUR 12,000 (an assumption for PBA). */
const previousAboveReduction = "1200001";
const sourceLimit = 50;
export function assumptionsFor(regime: TaxRegime, year: number, deductions = false, rate: number | null = null) {
  return [
    `Авансы ${rate ?? 20} % по модели 130 с начала года${regime.startsOn && regime.startsOn > `${year}-01-01` ? ` деятельности (${regime.startsOn.split("-").reverse().join(".")})` : ""}.`,
    ...regime.method === "simplified" ? [
      "Gastos de difícil justificación (estimación directa simplificada): 5 % чистого дохода до 2 000 € в год (ст. 30.2.4 RIRPF); на 2026 год +5 п. п. до 3 000 € (DA 67 LIRPF, RDL 43/2026), в авансе IV квартала 2026.",
    ] : [],
    "Клиенты не удерживают IRPF: удержания 0.",
    "Уменьшение по ст. 110.3(c) не применяется: доход прошлого года считается выше 12 000 €.",
    deductions
      ? "Вычеты — модель вычетов IRPF («IRPF»): расходы без IVA, вычтенного в 303, по дате счёта; RETA и комиссии банка; амортизация основных средств по дням; возмещаемые клиентом — брутто."
      : "Вычеты — расходы Ledger, подписки autónomo и операции, размеченные владельцем как autónomo; амортизация, Amazon Business и IVA поставщиков — в части «Налоги Испании».",
    "Поданная 130 из архива AEAT главнее оценки Ledger: аванс квартала — сумма её платежей (negativa — 0).",
    "Без архива «Pago de impuestos» на сумму оценки в окне срока — аванс 130; единственное другое в окне — «вероятно, аванс», ждёт декларации в архиве.",
    "Российский контур (зарплата, НДФЛ у работодателя) не входит.",
  ];
}
export const romanQuarter = ["I", "II", "III", "IV"] as const;

/** The nearest quarterly AEAT deadline on or after a payment's day: the period it most likely paid. */
export function aeatDeadline(date: string) {
  const year = Number(date.slice(0, 4));
  for (const [periodYear, month] of [[year - 1, 12], [year, 3], [year, 6], [year, 9], [year, 12]] as const) {
    const period = periodFor(periodYear, month, "quarterly");
    const deadline = filingDeadline(period, "quarterly");
    if (deadline.dueOn >= date) return { year: periodYear, dueOn: deadline.dueOn };
  }
  throw new Error("Срок AEAT не найден.");
}

const latest = <T extends { date: string }>(rows: T[]) => ({
  count: rows.length, rows: rows.sort((a, b) => a.date.localeCompare(b.date)).slice(-sourceLimit),
});
const positive = (value: bigint) => value > 0n ? value : 0n;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;
/** A bank payment and an archive one this close are one payment. */
const sameDays = 10;

/** Model 130 of one quarter: its period and the filing window from the AEAT calendar of `tax-forecast`. */
export function quarterOf(year: number, quarter: number) {
  const period = periodFor(year, quarter * 3, "quarterly");
  const deadline = filingDeadline(period, "quarterly");
  return { quarter, from: period.from, through: period.through, opensOn: deadline.opensOn!, dueOn: deadline.dueOn, certainty: deadline.status };
}

/** The year whose advances are in play: until the deadline of its fourth quarter (30 January) it is the last one. */
export function targetYear(today: string) {
  const year = Number(today.slice(0, 4));
  return today <= quarterOf(year - 1, 4).dueOn ? year - 1 : year;
}

/** The IRPF deductions of «IRPF» (slice B): dated expense rows of every year and depreciation on any day. Without them the
 * target counts the autónomo's EUR debits as they are (the old simplification). */
export type TaxDeductions = {
  rows: readonly { date: string; minor: string; account: string; accountTitle: string; id: string; description: string;
    reason: "expense" | "subscription" | "business" | "asset" }[];
  depreciationThrough(date: string): { minor: bigint; rows: readonly { id: string; title: string; minor: bigint }[] };
  /** What makes the year's deductions incomplete (a conflict of escaso valor versions): shown with the target. */
  issuesFor?(year: number): readonly string[];
};

type TargetInput = {
  today: string; operations: readonly CashOperation[]; subscriptions: ReadonlyMap<string, SubscriptionFact>;
  archivePayments: readonly ArchivePayment[]; archiveDeclarations?: readonly ArchiveDeclaration[]; regime: TaxRegime;
  deductions?: TaxDeductions;
  /** The owner's advance rate of a year that depends on an earlier one's turnover (2027), waiting for PBA. */
  advanceRates?: ReadonlyMap<number, 19 | 20>;
};

/** The year in play, and the quarters of the year before still not paid after their deadline: a debt does not vanish
 * with the turn of the year. */
export function yearTaxTarget(input: TargetInput): TaxTarget {
  const year = targetYear(input.today);
  const target = computeYear(input, year);
  if (year !== Number(input.today.slice(0, 4)) || (input.regime.startsOn && input.regime.startsOn > `${year - 1}-12-31`)) return target;
  const previous = computeYear(input, year - 1);
  const carryover = previous.quarters.filter(row => row.state === "overdue" && row.unpaidMinor !== null && row.unpaidMinor !== "0")
    .map(row => ({ year: year - 1, quarter: row.quarter, dueOn: row.dueOn, unpaidMinor: row.unpaidMinor! }));
  // A payment of this year after the window of last year's overdue quarter is probably its late advance.
  const rows = target.sources.payments.rows;
  const lateNotes: string[] = [];
  for (const debt of [...carryover]) {
    const candidate = rows.find(row => row.kind === "other" && row.date > addDays(debt.dueOn, sameDays));
    if (!candidate) continue;
    Object.assign(candidate, { kind: "probable", quarter: debt.quarter, deadline: debt.dueOn });
    carryover.splice(carryover.indexOf(debt), 1);
    lateNotes.push(`Вероятно, просроченный аванс 130 за ${romanQuarter[debt.quarter - 1]} квартал ${debt.year} — подтвердите: внесите декларацию в архив AEAT.`);
  }
  const other = rows.filter(row => row.kind === "other").reduce((sum, row) => sum + BigInt(row.minor), 0n);
  const withLate = lateNotes.length ? { ...target, otherPaidMinor: other.toString(),
    notes: [...lateNotes, ...target.notes.filter(note => other > 0n || !note.startsWith("Другие налоговые платежи"))] } : target;
  if (!carryover.length) return withLate;
  return { ...withLate, carryover,
    notes: [...carryover.map(row => `Не внесён аванс 130 за ${romanQuarter[row.quarter - 1]} квартал ${row.year} — внесите сразу.`), ...withLate.notes] };
}

function computeYear(input: TargetInput, year: number): TaxTarget {
  const { today, regime } = input;
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const until = today < yearEnd ? today : yearEnd;
  // Before the activity began there is nothing of it to count (the empty quarters before the alta).
  const from = regime.startsOn && regime.startsOn > yearStart ? regime.startsOn : yearStart;
  // Tax payments of a year: after the window of the last year's fourth quarter, up to the end of its own (30 January + 10).
  const paymentsFrom = addDays(quarterOf(year - 1, 4).dueOn, sameDays);
  const ownEnd = addDays(quarterOf(year, 4).dueOn, sameDays);
  const paymentsUntil = today < ownEnd ? today : ownEnd;
  const linked = new Set(input.archivePayments.flatMap(row => row.bank ? [`${row.bank.account}\u0000${row.bank.operationId}`] : []));
  const income: TaxTarget["sources"]["income"]["rows"] = [];
  const expenses: TaxTarget["sources"]["expenses"]["rows"] = [];
  const model = input.deductions;
  if (model) for (const row of model.rows) if (row.date >= from && row.date <= until) expenses.push({ ...row });
  const bankTaxes: CashOperation[] = [];
  let foreignIncome = 0;
  for (const row of input.operations) {
    if (row.region !== "ES") continue;
    const debit = row.minor.startsWith("-");
    const taxPayment = debit && isAeatTaxPayment(row.description);
    // «Не учитывать» is the owner's word: such a payment counts nowhere.
    if (taxPayment) {
      if (row.sphere !== "excluded" && row.sphere !== "exchange" && row.currency === "EUR" && row.date > paymentsFrom && row.date <= paymentsUntil
        && !linked.has(`${row.account}\u0000${row.id}`)) bankTaxes.push(row);
      continue;
    }
    if (row.date < from || row.date > until) continue;
    const source = { account: row.account, accountTitle: row.accountTitle, id: row.id, date: row.date, description: row.description,
      minor: abs(row.minor) };
    if (!debit && row.minor !== "0" && row.invoice) {
      if (row.currency !== "EUR") foreignIncome++;
      else income.push(source);
      continue;
    }
    if (!debit || row.currency !== "EUR" || row.category === "taxes" || neutralSpheres.has(row.sphere)) continue;
    if (model) continue;
    const subscription = row.subscription ? input.subscriptions.get(row.subscription.id) : undefined;
    // A charge the client reimburses comes back: it does not lower the base.
    if (subscription?.reimbursedBy) continue;
    // Deductions: Ledger expenses, autónomo subscriptions and what the owner (or his rule) marked autónomo.
    const reason = autonomoReason(row, subscription);
    if (reason) expenses.push({ ...source, reason });
  }
  const total = (rows: readonly { minor: string }[]) => rows.reduce((sum, row) => sum + BigInt(row.minor), 0n);
  // Depreciation of the year to a day (the activity's days only): the model gives it; the old way has none.
  const depreciation = (date: string) => model && date >= from ? model.depreciationThrough(date).minor : 0n;
  const netThrough = (date: string) => total(income.filter(row => row.date <= date)) - total(expenses.filter(row => row.date <= date))
    - depreciation(date);

  // A filed 130 outranks the estimate: the quarter's advance is what its payments carry (a negative or zero result has
  // none). Later quarters take the filed sums as the earlier advances.
  const archive = input.archivePayments.filter(row => row.model === "130" && row.year === year).map(row => ({
    ...row, quarter: row.quarter ?? quarterOfPayment(year, row.paidOn),
  }));
  // Only a payment tells the filed sum: a declaration without one is counted as not filed and asks for its payment
  // (a payment of 0 marks a negativa).
  const filed = new Map<number, bigint>();
  const unpaidDeclarations = new Set<number>();
  /** Quarters whose filed sum is only what their payments carry: the result of the form is not entered. */
  const byPayments = new Set<number>();
  for (const declaration of input.archiveDeclarations ?? []) {
    if (declaration.model !== "130" || declaration.year !== year || !declaration.quarter) continue;
    // The entered result is the filed sum; the payments then only pay it (a part payment leaves the rest to pay).
    if (declaration.resultMinor !== undefined) {
      const result = BigInt(declaration.resultMinor);
      filed.set(declaration.quarter, (filed.get(declaration.quarter) ?? 0n) + (result > 0n ? result : 0n));
      continue;
    }
    const own = archive.filter(row => row.declarationId === declaration.id);
    if (!own.length) {
      unpaidDeclarations.add(declaration.quarter);
      continue;
    }
    filed.set(declaration.quarter, (filed.get(declaration.quarter) ?? 0n) + own.reduce((sum, row) => sum + BigInt(row.minor), 0n));
    byPayments.add(declaration.quarter);
  }
  for (const quarter of filed.keys()) unpaidDeclarations.delete(quarter);

  // Cumulative 20 % to the end of each quarter (or today), less the earlier quarters' own advances.
  const currentQuarter = today <= yearEnd ? Math.ceil(Number(today.slice(5, 7)) / 3) : 4;
  const issues = new Set<string>();
  let accruedBefore = 0n;
  let cumulative: bigint | null = 0n;
  const accrued: (bigint | null)[] = [];
  const estimates: (bigint | null)[] = [];
  for (let quarter = 1; quarter <= currentQuarter; quarter++) {
    const period = quarterOf(year, quarter);
    if (regime.startsOn && period.through < regime.startsOn) {
      accrued.push(0n);
      estimates.push(null);
      continue;
    }
    const on = quarter === currentQuarter && until < period.through ? until : period.through;
    const ownerRate = input.advanceRates?.get(year);
    const result = forecastTax({
      rule: "irpf-direct", basis: scenario, territory: "common", date: on, method: regime.method, activity: regime.activity,
      ...ownerRate ? { ownerRatePercent: ownerRate } : {},
      withholdingShareBps: 0, netBeforeAllowanceMinor: netThrough(on).toString(), withholdingYtdMinor: "0",
      ...regime.method === "simplified" ? { excludeSimplifiedAllowance: false } : {},
      priorAdvanceBeforeReductionMinor: "0", previousNetIncomeMinor: previousAboveReduction,
    });
    let estimate: bigint | null = null;
    if (!result.estimate || cumulative === null) {
      for (const issue of result.issues) issues.add(issue);
      cumulative = null;
    } else {
      cumulative = BigInt(result.estimate.amountMinor);
      estimate = positive(cumulative - accruedBefore);
    }
    estimates.push(estimate);
    const own = filed.get(quarter) ?? estimate;
    accrued.push(own);
    if (own !== null) accruedBefore += own;
  }

  // Payments: the archive's 130 is the payment; a bank «Pago de impuestos» is an advance only when it pays the
  // accrued sum of a quarter in its filing window and is not that same archive payment again.
  const payments: TaxTarget["sources"]["payments"]["rows"] = [];
  const paid = new Array<bigint>(5).fill(0n);
  for (const row of archive) {
    payments.push({ kind: "archive", id: row.id, date: row.paidOn, minor: row.minor, label: "Modelo 130", quarter: row.quarter,
      deadline: row.quarter ? quarterOf(year, row.quarter).dueOn : null });
    if (row.quarter) paid[row.quarter] += BigInt(row.minor);
  }
  const usedArchive = new Set<string>();
  const matchedBank = new Set<number>();
  for (const row of bankTaxes.sort((a, b) => a.date.localeCompare(b.date))) {
    const minor = abs(row.minor);
    const twin = archive.find(item => !usedArchive.has(item.id) && item.minor === minor
      && Math.abs(daysBetween(item.paidOn, row.date)) <= sameDays);
    if (twin) {
      usedArchive.add(twin.id);
      continue;
    }
    const quarter = [1, 2, 3, 4].find(index => {
      if (index > accrued.length || matchedBank.has(index) || filed.has(index)) return false;
      const own = quarterOf(year, index);
      return row.date >= own.opensOn && row.date <= addDays(own.dueOn, sameDays) && accrued[index - 1] !== null
        && accrued[index - 1]! > 0n && accrued[index - 1]!.toString() === minor && paid[index] === 0n;
    });
    const base = { id: `${row.account}:${row.id}`, date: row.date, minor, label: row.description };
    if (quarter) {
      matchedBank.add(quarter);
      paid[quarter] += BigInt(minor);
      payments.push({ ...base, kind: "bank", quarter, deadline: quarterOf(year, quarter).dueOn });
    } else payments.push({ ...base, kind: "other", quarter: null, deadline: null });
  }

  // Without the archive: the unassigned tax payments in a quarter's window are probably its 130. They are not counted as
  // paid, but the quarter is not shown overdue nor asked for again until the owner files it in the archive. A payment
  // after the window of an overdue quarter is probably its late advance.
  const probable = new Set<number>();
  const crowded: number[] = [];
  const late: number[] = [];
  const open = (index: number) => !filed.has(index) && paid[index] === 0n && Boolean(accrued[index - 1]);
  const mark = (rows: typeof payments, index: number) => {
    for (const row of rows) Object.assign(row, { kind: "probable", quarter: index, deadline: quarterOf(year, index).dueOn });
    probable.add(index);
  };
  for (let index = 1; index <= accrued.length; index++) {
    const own = quarterOf(year, index);
    if (!open(index) || today < own.opensOn) continue;
    const candidates = payments.filter(row => row.kind === "other" && row.date >= own.opensOn && row.date <= addDays(own.dueOn, sameDays));
    if (candidates.length) mark(candidates, index);
    if (candidates.length > 1) crowded.push(index);
  }
  for (let index = 1; index <= accrued.length; index++) {
    const own = quarterOf(year, index);
    if (!open(index) || probable.has(index) || today <= addDays(own.dueOn, sameDays)) continue;
    const candidate = payments.find(row => row.kind === "other" && row.date > addDays(own.dueOn, sameDays));
    if (candidate) {
      mark([candidate], index);
      late.push(index);
    }
  }

  // What was paid covers the quarters in order: an overpaid quarter covers the next one, as the cumulative 130 does.
  let left = paid.reduce((sum, value) => sum + value, 0n);
  const quarters: TaxTarget["quarters"] = [1, 2, 3, 4].map(index => {
    const { certainty: _, ...own } = quarterOf(year, index);
    const owed = index > accrued.length ? 0n : accrued[index - 1];
    let unpaid: bigint | null = null;
    if (probable.has(index)) unpaid = 0n;
    else if (owed !== null) {
      const covered = owed < left ? owed : left;
      left -= covered;
      unpaid = owed - covered;
    }
    const state: TaxTarget["quarters"][number]["state"] = regime.startsOn && own.through < regime.startsOn ? "before_start"
      : index > accrued.length ? "upcoming"
      : index === currentQuarter && today <= own.through ? "accruing"
      : owed === null ? "accruing"
      : probable.has(index) ? "probable"
      : owed === 0n ? "nothing"
      : unpaid === 0n ? "paid"
      : today > own.dueOn ? "overdue" : "due";
    const estimate = index > estimates.length ? null : estimates[index - 1];
    return { ...own, estimateMinor: estimate === null ? null : estimate.toString(),
      filedMinor: filed.has(index) ? filed.get(index)!.toString() : null,
      accruedMinor: owed === null ? null : owed.toString(), paidMinor: paid[index].toString(),
      unpaidMinor: unpaid === null ? null : unpaid.toString(), state };
  });

  if (model && until >= from) {
    for (const row of model.depreciationThrough(until).rows) {
      expenses.push({ account: "", accountTitle: "Основные средства", id: row.id, date: until, description: `Амортизация: ${row.title}`,
        minor: row.minor.toString(), reason: "asset" });
    }
  }
  const incomeTotal = total(income);
  const expenseTotal = total(expenses);
  const net = incomeTotal - expenseTotal;
  // Model 130 returns nothing: the year's advances are the quarters' own ones, even when a later quarter turns lower.
  const advance = accrued.some(value => value === null) ? null : accrued.reduce((sum: bigint, value) => sum + value!, 0n);
  const paidTotal = paid.reduce((sum, value) => sum + value, 0n);
  const other = total(payments.filter(row => row.kind === "other"));
  const allowance = regime.method === "simplified" ? simplifiedAllowance(net, year, currentQuarter) : null;
  const status = advance !== null ? "estimated" : issues.has("unsupported-year") ? "unsupported" : "needs_data";
  const notes: string[] = [];
  if (regime.startsOn && regime.startsOn > today) notes.push("Деятельность ещё не началась: авансов нет.");
  if (status === "unsupported") notes.push(`Правила IRPF ${year} года не заведены: аванс не считается.`);
  else if (status === "needs_data" && issues.has("comparison")) {
    notes.push(`Ставка аванса ${year} — 19 или 20 %: зависит от оборота ${year - 2} года (ст. 101.11 LIRPF), Ledger его не знает — ждёт PBA. Когда gestoría подтвердит, укажите её в «IRPF» → «Решения года»; до того аванс не считается.`);
  } else if (status === "needs_data") notes.push(`Аванс не считается: не хватает данных (${[...issues].join(", ")}) — ждёт PBA.`);
  if (!payments.some(row => row.kind === "archive" || row.kind === "bank")) notes.push("Нет данных об уплате авансов: внесено считается 0.");
  if (other > 0n) notes.push("Другие налоговые платежи не отнесены к авансам 130: renta, 303 или иное — ждёт PBA.");
  for (const index of probable) {
    const name = romanQuarter[index - 1];
    notes.push(late.includes(index) ? `Вероятно, просроченный аванс 130 за ${name} квартал — подтвердите: внесите декларацию в архив AEAT.`
      : crowded.includes(index) ? `Несколько налоговых платежей в окне срока ${name} квартала — вероятно уплачено, подтвердите: внесите декларацию в архив AEAT.`
      : `Вероятно, аванс 130 за ${name} квартал — подтвердите: внесите декларацию в архив AEAT.`);
  }
  for (const index of byPayments) {
    notes.push(`130 за ${romanQuarter[index - 1]} квартал: подано = сумма платежей архива, результат подачи не внесён — при частичной оплате остаток не виден; внесите результат (casilla 19) в «Налогах Испании».`);
  }
  for (const index of unpaidDeclarations) {
    notes.push(`Декларация 130 за ${romanQuarter[index - 1]} квартал в архиве, платёж не внесён — добавьте платёж (для negativa — платёж 0,00 €).`);
  }
  if (foreignIncome) notes.push(`Оплаты клиентов не в EUR не учтены: ${foreignIncome}.`);
  if (model?.issuesFor) notes.push(...model.issuesFor(year).filter(issue => issue.startsWith("Конфликт версий порога")));
  notes.push(`Годовая декларация ${year}: возможен учёт дохода из России — уточняется с PBA.`);

  // The quarter to pay next: one due now in its window (or overdue), otherwise the current one.
  const next = quarters.find(row => row.state === "due") ?? quarters.find(row => row.state === "accruing")
    ?? quarters.find(row => row.state === "upcoming");
  const nextFull = next && quarterOf(year, next.quarter);
  return {
    review: "needs_review", year, status,
    regime: { method: regime.method, startsOn: regime.startsOn, source: regime.source, confirmed: regime.confirmed },
    allowanceMinor: allowance?.toString() ?? null,
    incomeMinor: incomeTotal.toString(), expensesMinor: expenseTotal.toString(), netMinor: net.toString(),
    advanceMinor: advance?.toString() ?? null, paidMinor: paidTotal.toString(), paidKnown: payments.some(row => row.kind === "archive" || row.kind === "bank"),
    otherPaidMinor: other.toString(),
    dueMinor: quarters.some(row => row.unpaidMinor === null) ? null
      : quarters.reduce((sum, row) => sum + BigInt(row.unpaidMinor!), 0n).toString(),
    quarter: next && nextFull ? { form: "130", quarter: next.quarter, year, from: next.from, through: next.through, dueOn: next.dueOn,
      certainty: nextFull.certainty } : null,
    quarters, carryover: [], assumptions: assumptionsFor(regime, year, Boolean(model), input.advanceRates?.get(year) ?? null), notes,
    sources: { income: latest(income), expenses: latest(expenses), payments: latest(payments) },
  };
}

/** The quarter an archive payment without its period paid: the nearest deadline on or after it in that year. */
function quarterOfPayment(year: number, date: string) {
  const deadline = aeatDeadline(date);
  if (deadline.year !== year) return null;
  return [1, 2, 3, 4].find(index => quarterOf(year, index).dueOn === deadline.dueOn) ?? null;
}

/** IVA 303 of the current quarter from the classified quotas; `null` without data. Never below zero in the envelope. */
export function quarterVat(today: string, entries: readonly VatEntry[] | null) {
  if (!entries) return null;
  const result = forecastTax({ rule: "vat-general", cadence: "quarterly", basis: scenario, territory: "common", date: today, entries });
  if (!result.estimate || !result.period) return null;
  const quarter = Math.ceil(Number(result.period.through.slice(5, 7)) / 3);
  return { minor: positive(BigInt(result.estimate.amountMinor)).toString(), label: `IVA 303 · ${romanQuarter[quarter - 1]} квартал` };
}
