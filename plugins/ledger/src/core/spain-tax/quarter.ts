// IVA 303 of one quarter from what Ledger holds: sales by the client's type, autónomo purchases by the owner's word on
// the supplier (reverse charge for the EU and third countries), Spanish IVA of Ledger expenses, and the credit carried
// from the filed 303 before. The general result goes through `forecastTax` (`vat-general`); the rest are the form's
// boxes. An estimate waiting for the gestoría (PBA).
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import { clientTreatment, type VatClient } from "./clients.ts";
import { countryOfVatNumber } from "./places.ts";
import type { VatBox, VatQuarterView, VatRow } from "./contract.ts";
import { form349Of } from "./form349.ts";
import { invoiceHint, invoiceId, type InvoiceDecision, type InvoiceExpense, type InvoiceRegime, type KnownSupplier } from "./invoices.ts";
import { outsideExpenseKinds } from "./scope.ts";
import { residenceFor, type TaxResidence } from "./residence.ts";
import { dayText, euro, plural, romanQuarter } from "./text.ts";
import { supplierBrand, supplierKey, supplierTitle, type SupplierDecision } from "./suppliers.ts";

export type VatDebit = {
  account: string; id: string; date: string;
  /** Negative: a debit, in the account's currency. */
  minor: string; currency: string; description: string;
  /** Why it is autónomo: a Ledger expense, an autónomo subscription, the owner's (or his rule's) mark. */
  reason: "expense" | "subscription" | "business";
  /** A client reimburses it (a subscription with «Возмещает»). */
  reimbursed?: boolean;
};
/** A Ledger expense — the supplier's invoice — counted by its own date; `debit` is the bank debit that paid it (EUR). */
export type VatExpense = InvoiceExpense & {
  date: string; currency: string; minor: string; category: string;
  debit: { account: string; id: string; minor: string; currency: string } | null;
};
export type VatSale = {
  id: string; number: string; date: string; client: VatClient | null; currency: string; minor: string;
  /** A manual invoice's line regime when it is not «by the client»; absent — by the client's type in the registry. */
  treatment?: "domestic" | "eu_b2b" | "non_eu";
  /** The IVA the invoice itself charges on this base (fixed at issue); absent — 21 % counted here. */
  quotaMinor?: string;
  /** The Spanish rate of that IVA (K1 audit): 303 places base and quota in the boxes of the rate; absent — 21 %. */
  rate?: "21" | "10" | "4";
  /** A voided sale of a filed earlier quarter: the quarter it corrects and the base declared there. */
  rectifies?: { year: number; quarter: number; declaredMinor: string };
  /** Counts in this model only: a void placed apart for 303 and 349 when only one of them was filed. */
  form?: "303" | "349";
  /** Outside the filed 349 of that period: a complementaria there, no line of this quarter's sum. */
  late?: { year: number; quarter: number };
  /** Outside the filed 303 of that period (review 5): an autoliquidación of that period, no casilla of this quarter. */
  late303?: { year: number; quarter: number; date: string };
};
/** The result of a filed 303 (casilla 71) and the earlier credit still pending after it (casilla 87). */
export type FiledVat = { year: number; quarter: number; resultMinor: string; pendingMinor: string };

type Input = {
  year: number; quarter: number; sales: readonly VatSale[];
  /** Ledger expenses with their debits already matched (`matchDebits`). */
  expenses: readonly VatExpense[];
  /** Autónomo debits no invoice stands behind. */
  debits: readonly VatDebit[];
  decisions: ReadonlyMap<string, SupplierDecision>;
  /** The owner's word on invoices by `invoiceId`. */
  invoices: ReadonlyMap<string, InvoiceDecision>;
  filed: readonly FiledVat[];
  /** Tax residence of the year (slice C); without it — the default. */
  residence?: readonly TaxResidence[];
  /** The start of the activity (alta): quarters before it carry nothing. */
  activityFrom?: string | null;
};

/** What the purchase rows read: invoices, debits and the owner's word on them. */
type Purchases = Pick<Input, "expenses" | "debits" | "decisions" | "invoices">;

const rate = 21n;
/** 21 % of a base in cents, half a cent away from zero (a refund's quota is negative). */
export const quotaOf = (base: bigint): bigint => base < 0n ? -quotaOf(-base) : (base * rate + 50n) / 100n;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;
const scenario = { kind: "scenario", id: "spain-tax-303" } as const;

export const vatAssumptions = [
  "Деловые операции — расходы Ledger, подписки autónomo и операции, размеченные владельцем как autónomo; личное и «под вопросом» не входят.",
  "Покупки у поставщиков ЕС и третьих стран — услуги; IVA 21 % начисляется и вычитается в том же квартале.",
  "База самоначисления — сумма счёта в EUR; для счёта в валюте — сумма списания в EUR по курсу банка, а не по курсу продажи Banco de España (ст. 79.Once LIVA) — ждёт PBA.",
  "Квота — по каждой строке (счёту), 21 % с округлением половины цента от нуля.",
  "Возмещаемые клиентом расходы — как обычные расходы по счёту на владельца; возмещение — отдельная операция (ждёт PBA).",
  "Счета MacTower датированы последним днём месяца периода; счета Ledger — датой выпуска.",
  "Номера casillas — модель 303, инструкции AEAT на 2026 год.",
];

/**
 * The 303 boxes of Spanish IVA by rate (base, cuota; the tipo between them): 4 % — 01/03, 10 % — 04/06, 21 % — 07/09.
 * AEAT, Modelo 303, instrucciones 2026, «(3) Liquidación – Régimen general»:
 * https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/iva/modelo-303-iva-autoliquidacion_/instrucciones-2026.html
 */
const rateBoxes = { "4": ["01", "03"], "10": ["04", "06"], "21": ["07", "09"] } as const satisfies Record<string, readonly string[]>;

function saleRow(sale: VatSale): VatRow {
  const base = { kind: "sale" as const, id: sale.id, account: null, date: sale.date, title: sale.client?.name ?? `Счёт № ${sale.number}`,
    key: sale.client?.id ?? null, basis: "none" as const, expense: null, reference: sale.number, baseMinor: sale.minor, outputMinor: "0", deductibleMinor: "0", boxes: [] as string[],
    country: sale.client?.country ?? null, vatNumber: sale.client?.taxId ?? null, note: null as string | null,
    ...sale.rectifies ? { rectifies: sale.rectifies } : {}, ...sale.form ? { form: sale.form } : {}, ...sale.late ? { late: sale.late } : {},
    ...sale.late303 ? { late303: sale.late303 } : {} };
  if (sale.currency !== "EUR") return { ...base, treatment: "foreign_currency", note: `Счёт в ${sale.currency}: нужна сумма в EUR.` };
  const treatment = sale.treatment ? { kind: sale.treatment, warning: null }
    : sale.client ? clientTreatment(sale.client) : { kind: "unknown" as const, warning: null };
  switch (treatment.kind) {
    case "domestic":
      return { ...base, treatment: "domestic", outputMinor: sale.quotaMinor ?? quotaOf(BigInt(sale.minor)).toString(),
        boxes: [...rateBoxes[sale.rate ?? "21"]], note: treatment.warning };
    case "eu_b2b":
      return { ...base, treatment: "eu_b2b", boxes: ["59"], country: sale.client?.country ?? countryOfVatNumber(sale.client?.taxId) };
    case "non_eu":
      return { ...base, treatment: "non_eu", boxes: ["120"], note: "No sujeta: ст. 69 LIVA." };
    case "unknown":
      return { ...base, treatment: "unknown_client", note: "У клиента нет страны и типа для налогов: заполните в «Клиентах»." };
  }
}

const noInvoice = "Нет фактуры с IVA: не вычитается.";
const chargedByEu = "IVA начислен поставщиком ЕС как частному лицу — к вычету нельзя; попросите исправленный счёт (ст. 94.Tres LIVA).";

type Draft = Omit<VatRow, "treatment">;

/** The row of a regime: the base `amount` (EUR) for a reverse charge, the expense's own IVA for a Spanish invoice. */
function regimeRow(row: Draft, regime: InvoiceRegime, amount: string, vat: InvoiceExpense["vat"]): VatRow {
  const quota = quotaOf(BigInt(amount)).toString();
  switch (regime) {
    case "es_vat":
      if (!vat || vat.vatMinor === "0") return { ...row, treatment: "missing_vat", note: "Счёт с IVA, но в расходе нет суммы IVA: внесите базу и IVA." };
      return { ...row, treatment: "es_vat", baseMinor: vat.baseMinor, deductibleMinor: vat.vatMinor, boxes: ["28", "29"] };
    case "eu_reverse":
      return { ...row, treatment: "eu_services", outputMinor: quota, deductibleMinor: quota, boxes: ["10", "11", "36", "37"] };
    case "eu_charged":
      return { ...row, treatment: "eu_charged", note: chargedByEu };
    case "foreign_reverse":
      return { ...row, treatment: "isp", outputMinor: quota, deductibleMinor: quota, boxes: ["12", "13", "28", "29"] };
    case "no_invoice":
      return { ...row, treatment: "no_invoice", note: noInvoice };
  }
}

/** Without an invoice: by the owner's word on where the supplier is; not classified otherwise. */
function bySupplier(row: Draft, input: Purchases, amount: string, unclassified: string): VatRow {
  const decision = row.key ? input.decisions.get(row.key) : undefined;
  if (!decision || decision.place === "unknown") return { ...row, treatment: "unclassified", note: unclassified };
  const regime: InvoiceRegime = decision.place === "es" ? "no_invoice" : decision.place === "eu" ? "eu_reverse" : "foreign_reverse";
  return regimeRow({ ...row, basis: "supplier", country: decision.country, vatNumber: decision.vatNumber }, regime, amount, null);
}

const bankRate = "База в EUR по курсу банка из списания, не по курсу продажи Banco de España на дату devengo (ст. 79.Once LIVA) — ждёт PBA.";
const reimbursedNote = "Возмещает клиент: IVA учтён как обычный расход по счёту на владельца — ждёт PBA.";

const empty = { outputMinor: "0", deductibleMinor: "0", boxes: [] as string[], country: null, vatNumber: null, note: null, reference: null };

function expenseRow(expense: VatExpense, input: Purchases, known: ReadonlyMap<string, KnownSupplier>): VatRow {
  const amount = expense.currency === "EUR" ? expense.minor : expense.debit?.currency === "EUR" ? expense.debit.minor : null;
  const base: Draft = { ...empty, kind: "purchase", id: expense.expenseId, account: expense.debit?.account ?? null, date: expense.date,
    title: expense.supplier, key: supplierKey(expense.supplier), basis: "none",
    expense: { projectId: expense.projectId, expenseId: expense.expenseId }, baseMinor: amount ?? expense.minor };
  if (amount === null) {
    return { ...base, treatment: "foreign_currency", note: `Счёт в ${expense.currency}: курс неизвестен — свяжите его со списанием в EUR («Потрачено»).` };
  }
  const vat = expense.currency === "EUR" ? expense.vat : null;
  const converted = (row: VatRow): VatRow => expense.currency !== "EUR" && (row.treatment === "eu_services" || row.treatment === "isp")
    ? { ...row, note: [row.note, bankRate].filter(Boolean).join(" ") } : row;
  const decision = input.invoices.get(invoiceId(expense));
  if (decision) {
    return converted(regimeRow({ ...base, basis: "invoice", title: decision.supplierName, reference: decision.reference,
      country: decision.country, vatNumber: decision.vatNumber }, decision.regime, amount, vat));
  }
  const brand = supplierBrand(expense.supplier);
  const hint = invoiceHint(expense, brand ? known.get(brand) : undefined);
  if (hint.regime) {
    const row = converted(regimeRow({ ...base, basis: "invoice_hint", country: hint.country }, hint.regime, amount, vat));
    return { ...row, note: [row.note, `Подсказка: ${hint.reason}`].filter(Boolean).join(" ") };
  }
  return converted(bySupplier(base, input, amount, "Режим IVA счёта не определён: укажите его."));
}

function debitRow(debit: VatDebit, input: Purchases): VatRow {
  // A debit is a purchase; a credit here is the supplier's refund and lowers the quarter.
  const amount = debit.minor.startsWith("-") ? debit.minor.slice(1) : `-${debit.minor}`;
  const base: Draft = { ...empty, kind: "purchase", id: debit.id, account: debit.account, date: debit.date, title: supplierTitle(debit.description),
    key: supplierKey(debit.description), basis: "none", expense: null, baseMinor: amount };
  if (debit.currency !== "EUR") return { ...base, treatment: "foreign_currency", note: `Списание в ${debit.currency}: нужна сумма в EUR.` };
  const row = bySupplier(base, input, amount, "Поставщик не классифицирован: укажите, где он.");
  return debit.reimbursed ? { ...row, note: [row.note, reimbursedNote].filter(Boolean).join(" ") } : row;
}

/** The legal entity and country of each supplier (by brand) from the invoices the owner decided. */
function knownSuppliers(input: Purchases) {
  const known = new Map<string, KnownSupplier>();
  for (const expense of input.expenses) {
    const decision = input.invoices.get(invoiceId(expense));
    if (!decision?.country) continue;
    for (const name of [expense.supplier, decision.supplierName]) {
      const brand = supplierBrand(name);
      if (brand && !known.has(brand)) known.set(brand, { supplierName: decision.supplierName, country: decision.country });
    }
  }
  return known;
}

/** The purchase rows of the days `inside` lets in: every Ledger invoice (not a tax) and every debit no invoice stands
 * behind, each by its regime. The IRPF deductions (slice B) read the same rows. */
export function purchaseRows(input: Purchases, inside: (date: string) => boolean): VatRow[] {
  const known = knownSuppliers(input);
  return [
    ...input.expenses.filter(row => inside(row.date) && !outsideExpenseKinds.has(row.category)).map(row => expenseRow(row, input, known)),
    ...input.debits.filter(row => inside(row.date)).map(row => debitRow(row, input)),
  ];
}

const sumOf = (rows: readonly VatRow[], field: "baseMinor" | "outputMinor" | "deductibleMinor", treatments: readonly VatRow["treatment"][]) =>
  rows.filter(row => treatments.includes(row.treatment)).reduce((sum, row) => sum + BigInt(row[field]), 0n);

/** The credit carried in from the filed 303 of the quarter before (the IV quarter of last year for the first). */
function carryIn(year: number, quarter: number, filed: Input["filed"], activityFrom: string | null) {
  const previous = quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 };
  const name = `${romanQuarter[previous.quarter - 1]} квартал ${previous.year}`;
  if (activityFrom && periodFor(previous.year, previous.quarter * 3, "quarterly").through < activityFrom) {
    return { inMinor: 0n, known: true, note: `До начала деятельности (${dayText(activityFrom)}) переноса нет.` };
  }
  const found = filed.find(row => row.year === previous.year && row.quarter === previous.quarter);
  if (!found) return { inMinor: 0n, known: false, note: `Перенос неизвестен: результат поданной 303 за ${name} не внесён.` };
  const result = BigInt(found.resultMinor);
  const pending = BigInt(found.pendingMinor);
  const inMinor = (result < 0n ? -result : 0n) + pending;
  const parts = [result < 0n ? `${euro(found.resultMinor)} a compensar` : `результат ${euro(found.resultMinor)}`,
    ...pending > 0n ? [`ещё не применено ${euro(found.pendingMinor)}`] : []];
  return { inMinor, known: true, note: `Из поданной 303 за ${name}: ${parts.join(", ")}.` };
}

export function vatQuarter(input: Input): VatQuarterView {
  const { year, quarter } = input;
  const residence = residenceFor(input.residence ?? [], year);
  const period = periodFor(year, quarter * 3, "quarterly");
  const inside = (date: string) => period.from <= date && date <= period.through;
  const rows = [
    ...input.sales.filter(row => inside(row.date)).map(saleRow),
    ...purchaseRows(input, inside),
  ].sort((a, b) => a.kind.localeCompare(b.kind, "en") * -1 || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  // A row placed for 349 only is not in 303, and the other way round. A sale its filed 303 did not hold is in no casilla.
  const vat303 = rows.filter(row => row.form !== "349" && !row.late303);
  const omitted = rows.filter(row => row.kind === "sale" && row.form !== "349" && row.late303);

  const entries: VatEntry[] = vat303.flatMap(row => [
    ...row.outputMinor !== "0" ? [{ side: "output" as const, recognizedOn: row.date, vatMinor: row.outputMinor }] : [],
    ...row.deductibleMinor !== "0" ? [{ side: "deductible" as const, recognizedOn: row.date, vatMinor: row.deductibleMinor }] : [],
  ]);
  const forecast = forecastTax({ rule: "vat-general", cadence: "quarterly", basis: scenario, territory: "common", date: period.through, entries });
  const general = forecast.estimate ? BigInt(forecast.estimate.amountMinor) : null;
  const carry = carryIn(year, quarter, input.filed, input.activityFrom ?? null);
  const applied = general !== null && general > 0n ? (general < carry.inMinor ? general : carry.inMinor) : 0n;

  const domestic = sumOf(vat303, "outputMinor", ["domestic"]);
  const euOut = sumOf(vat303, "outputMinor", ["eu_services"]);
  const ispOut = sumOf(vat303, "outputMinor", ["isp"]);
  const interiorDeductible = sumOf(vat303, "deductibleMinor", ["es_vat", "isp"]);
  const euDeductible = sumOf(vat303, "deductibleMinor", ["eu_services"]);
  const money = (box: string, label: string, minor: bigint | null): VatBox => ({ box, label, minor: minor === null ? null : minor.toString(), text: null });
  const text = (box: string, label: string, value: string): VatBox => ({ box, label, minor: null, text: value });
  const after = (value: (general: bigint) => bigint) => general === null ? null : value(general);
  // Spanish IVA by rate: each rate's base and quota in its own boxes; 4 % and 10 % shown only when used.
  const byBox = (box: string, field: "baseMinor" | "outputMinor") => vat303.filter(row => row.treatment === "domestic" && row.boxes.includes(box))
    .reduce((sum, row) => sum + BigInt(row[field]), 0n);
  const reduced = (["4", "10"] as const).filter(rate => vat303.some(row => row.treatment === "domestic" && row.boxes.includes(rateBoxes[rate][0])))
    .flatMap(rate => {
      const [baseBox, quotaBox] = rateBoxes[rate];
      const middle = String(Number(baseBox) + 1).padStart(2, "0");
      const name = rate === "4" ? "superreducido 4 %" : "reducido 10 %";
      return [money(baseBox, `Régimen general ${name} · base imponible`, byBox(baseBox, "baseMinor")), text(middle, "Tipo %", rate),
        money(quotaBox, `Régimen general ${name} · cuota`, byBox(quotaBox, "outputMinor"))];
    });
  const boxes: VatBox[] = [
    ...reduced,
    money("07", "Régimen general 21 % · base imponible", byBox("07", "baseMinor")),
    text("08", "Tipo %", "21"),
    money("09", "Régimen general 21 % · cuota", byBox("09", "outputMinor")),
    money("10", "Adquisiciones intracomunitarias de bienes y servicios · base", sumOf(vat303, "baseMinor", ["eu_services"])),
    money("11", "Adquisiciones intracomunitarias de bienes y servicios · cuota", euOut),
    money("12", "Otras operaciones con inversión del sujeto pasivo · base", sumOf(vat303, "baseMinor", ["isp"])),
    money("13", "Otras operaciones con inversión del sujeto pasivo · cuota", ispOut),
    money("27", "Total cuota devengada", domestic + euOut + ispOut),
    money("28", "Cuotas soportadas en operaciones interiores corrientes · base", sumOf(vat303, "baseMinor", ["es_vat", "isp"])),
    money("29", "Cuotas soportadas en operaciones interiores corrientes · cuota", interiorDeductible),
    money("36", "Adquisiciones intracomunitarias de bienes y servicios corrientes · base", sumOf(vat303, "baseMinor", ["eu_services"])),
    money("37", "Adquisiciones intracomunitarias de bienes y servicios corrientes · cuota", euDeductible),
    money("45", "Total a deducir", interiorDeductible + euDeductible),
    money("46", "Resultado régimen general", general),
    money("59", "Entregas intracomunitarias de bienes y servicios", sumOf(vat303, "baseMinor", ["eu_b2b"])),
    money("120", "Operaciones no sujetas por reglas de localización", sumOf(vat303, "baseMinor", ["non_eu"])),
    money("64", "Suma de resultados", general),
    text("65", "% atribuible a la Administración del Estado", "100"),
    money("66", "Atribuible a la Administración del Estado", general),
    money("110", "Cuotas a compensar pendientes de periodos anteriores", carry.inMinor),
    money("78", "Cuotas a compensar de periodos anteriores aplicadas en este periodo", applied),
    money("87", "Cuotas a compensar de periodos previos pendientes para periodos posteriores", carry.inMinor - applied),
    money("69", "Resultado", after(value => value - applied)),
    money("71", "Resultado de la liquidación", after(value => value - applied)),
  ];

  const unclassified = new Set(rows.filter(row => row.treatment === "unclassified").map(row => row.key ?? `\u0000${row.id}`)).size;
  const unknownClients = rows.filter(row => row.treatment === "unknown_client").length;
  const foreign = rows.filter(row => row.treatment === "foreign_currency").length;
  const hinted = rows.filter(row => row.basis === "invoice_hint").length;
  const bySupplier = rows.filter(row => row.basis === "supplier").length;
  const missingVat = rows.filter(row => row.treatment === "missing_vat").length;
  const charged = rows.filter(row => row.treatment === "eu_charged").length;
  const stateless = rows.filter(row => (row.treatment === "eu_b2b" || row.treatment === "eu_services") && !row.country).length;
  const converted = rows.filter(row => row.note?.includes(bankRate)).length;
  const reimbursed = rows.filter(row => row.note?.includes(reimbursedNote)).length;
  const issues = [
    ...unclassified ? [`Не классифицированы поставщики: ${unclassified}.`] : [],
    ...hinted ? [`Режим IVA счёта не подтверждён: ${hinted}.`] : [],
    ...bySupplier ? [`Без счёта, по классификации поставщика: ${bySupplier}.`] : [],
    ...missingVat ? [`Счета с IVA без суммы IVA в расходе: ${missingVat}.`] : [],
    ...charged ? [`IVA начислен поставщиком ЕС без вашего NIF-IVA: ${charged} — к вычету нельзя, попросите исправленный счёт.`] : [],
    ...stateless ? [`Контрагенты ЕС без страны для 349: ${stateless}.`] : [],
    ...converted ? [`База в валюте по курсу банка, не официальному (ст. 79.Once LIVA): ${converted} — ждёт PBA.`] : [],
    ...reimbursed ? [`Возмещаемые клиентом расходы: ${reimbursed} — IVA как обычный расход, ждёт PBA.`] : [],
    ...carry.known ? [] : ["Перенос из прошлого квартала неизвестен: внесите результат поданной 303."],
    ...unknownClients ? [`Клиенты без режима IVA: ${unknownClients}.`] : [],
    ...foreign ? [`Списания не в EUR без суммы в EUR: ${foreign}.`] : [],
    ...general === null ? [`Правила IVA ${year} года не заведены: итог не считается.`] : [],
    ...omitted.map(row => `Не вошло в поданную 303 за ${romanQuarter[row.late303!.quarter - 1]} квартал ${row.late303!.year} — «${row.title}», `
      + `счёт № ${row.reference ?? row.id} от ${dayText(row.late303!.date)}, база ${euro(row.baseMinor)}, IVA ${euro(row.outputMinor)}: подаётся autoliquidación `
      + "rectificativa за тот период — та же 303 с отметкой rectificativa (Orden HAC/819/2024; ст. 120.3 и 122.2 LGT, ст. 74 bis RIVA — RD 117/2024), "
      + "в 303 этого квартала не входит."),
  ];
  let dueOn: string | null = null;
  try {
    dueOn = filingDeadline(period, "quarterly").dueOn;
  } catch {
    dueOn = null;
  }
  return {
    year, quarter, from: period.from, through: period.through, dueOn, rows, boxes, form349: form349Of(rows.filter(row => row.form !== "303")),
    carry: { inMinor: carry.inMinor.toString(), note: carry.note }, resultMinor: general === null ? null : (general - applied).toString(),
    complete: !unclassified && !hinted && !bySupplier && !missingVat && !unknownClients && !foreign && !stateless && carry.known && general !== null, unclassified, issues, assumptions: vatAssumptions,
    review: "needs_review", residence: { country: residence.country, source: residence.source },
    ...omitted.length ? { complementary: omitted.map(row => ({ kind: "sale" as const, id: row.id, date: row.late303!.date, title: row.title,
      reference: row.reference, year: row.late303!.year, quarter: row.late303!.quarter, baseMinor: row.baseMinor, vatMinor: row.outputMinor })) } : {},
  };
}

/** The line of the «Налоги» envelope: the IVA due this quarter when every supplier is known; otherwise how many are not. */
export function envelopeVat(view: VatQuarterView): { minor: string | null; label: string } {
  const name = `IVA 303 · ${romanQuarter[view.quarter - 1]} квартал`;
  const hinted = view.rows.filter(row => row.basis === "invoice_hint").length;
  if (hinted) {
    const parts = [
      ...view.unclassified ? [`${view.unclassified} ${plural(view.unclassified, "поставщик", "поставщика", "поставщиков")}`] : [],
      `${hinted} ${plural(hinted, "счёт", "счёта", "счетов")}`,
    ];
    return { minor: null, label: `IVA: не классифицировано — ${parts.join(", ")}` };
  }
  if (view.unclassified) {
    return { minor: null, label: `IVA: ${view.unclassified} ${plural(view.unclassified, "поставщик не классифицирован",
      "поставщика не классифицированы", "поставщиков не классифицированы")}` };
  }
  if (view.resultMinor === null) return { minor: null, label: `${name}: правила года не заведены` };
  const due = BigInt(view.resultMinor);
  return { minor: (due > 0n ? due : 0n).toString(), label: view.complete ? name : `${name} · оценка неполная` };
}
