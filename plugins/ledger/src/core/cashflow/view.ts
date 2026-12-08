// «Кешфлоу» of the owner: two regions in their own currencies and the year's tax target, from plain data.
import type { BooksIrpf } from "../books/irpf.ts";
import type { ExpectedPayment } from "../subscriptions/forecast.ts";
import type { VatEntry } from "../tax-forecast/index.ts";
import { regionLines, type CashAccount, type CashBalance } from "./balances.ts";
import { receivableEnvelope, type Receivable } from "./receivable.ts";
import type { CashflowView } from "./contract.ts";
import {
  accountsEnvelope, creditEnvelope, freeEnvelope, reimbursableEnvelope, setAsideFor, socialEnvelope, subscriptionsEnvelope,
  taxesEnvelope, type Compensation,
} from "./envelopes.ts";
import {
  quarterVat, yearTaxTarget, type ArchiveDeclaration, type ArchivePayment, type CashOperation, type SubscriptionFact, type TaxDeductions,
  type TaxRegime, type IncomeRecognition, type AdvanceFacts,
} from "./tax.ts";
import type { TaxSettlement } from "../taxes/settlement.ts";
import { excessIncomeNotes, todayLabel, yearEndLabel, type ClientExcess } from "../settlements/excess.ts";

export type { ArchiveDeclaration, ArchivePayment, CashAccount, CashBalance, CashOperation, Compensation, SubscriptionFact, TaxRegime };
export type CashflowInput = {
  today: string; accounts: readonly CashAccount[]; balances: readonly CashBalance[]; operations: readonly CashOperation[];
  subscriptions: readonly SubscriptionFact[];
  /** Expected subscription charges in 30 days (`subscriptions.forecast("30d").payments`). */
  upcoming: readonly ExpectedPayment[];
  compensations: readonly Compensation[]; clients?: readonly { id: string; name: string }[];
  /** What clients owe by the settlements register (K1); absent — no line. */
  receivables?: readonly Receivable[];
  /** «Взаиморасчёты не сверены…» while a discrepancy waits for the owner; null otherwise. */
  receivablesWarning?: string | null;
  /** The client's unallocated money that came in within each year, at its end or today (small slice 6): said next to 130. */
  clientExcess?: readonly { year: number; rows: readonly ClientExcess[] }[];
  archivePayments: readonly ArchivePayment[];
  /** Declarations of the AEAT archive: a filed 130 outranks the estimate of its quarter. */
  archiveDeclarations?: readonly ArchiveDeclaration[];
  /** Confirmed IVA quotas of the current quarter; `null` — no IVA data. */
  vat: readonly VatEntry[] | null;
  /** Without confirmed quotas: the IVA line counted by «Налоги Испании» (`minor: null` — not counted, says why). */
  vatLine?: { minor: string | null; label: string } | null;
  regime: TaxRegime;
  /** The IRPF deductions model («IRPF»); without it the target counts the autónomo's debits as they are. */
  deductions?: TaxDeductions;
  /** The owner's advance rate of a year that depends on an earlier one's turnover (2027). */
  advanceRates?: ReadonlyMap<number, 19 | 20>;
  /** What paid the taxes: the one distribution over every obligation; absent — over model 130 alone. */
  taxSettlement?: TaxSettlement;
  incomeRecognition?: IncomeRecognition;
  advanceFacts?: ReadonlyMap<number, AdvanceFacts>;
  /** K2b: the record books' IRPF by cash (absent — the calculation's own selection). */
  books?: BooksIrpf;
  /** K3b: the income each filed 130 quarter was filed with (discrepancy 9). */
  filedIncome?: Parameters<typeof yearTaxTarget>[0]["filedIncome"];
};

export function cashflowView(input: CashflowInput): CashflowView {
  const { today } = input;
  const facts = new Map(input.subscriptions.map(row => [row.id, row]));
  const money = regionLines(input.accounts, input.balances, today);
  const target = yearTaxTarget({ today, operations: input.operations, subscriptions: facts, archivePayments: input.archivePayments,
    archiveDeclarations: input.archiveDeclarations, regime: input.regime, deductions: input.deductions, advanceRates: input.advanceRates,
    ...input.taxSettlement ? { settlement: input.taxSettlement } : {},
    ...input.incomeRecognition ? { incomeRecognition: input.incomeRecognition } : {},
    ...input.advanceFacts ? { advanceFacts: input.advanceFacts } : {}, ...input.books ? { books: input.books } : {},
    ...input.filedIncome ? { filedIncome: input.filedIncome } : {} });
  // Small slices 4 and 6: the client's unallocated money that came in within the target's year — beside the income it is in.
  const excess = excessIncomeNotes(input.clientExcess?.find(row => row.year === target.year)?.rows,
    target.year === Number(today.slice(0, 4)) ? todayLabel : yearEndLabel(target.year), input.incomeRecognition?.criteria.get(target.year) ?? null);
  const taxTarget = excess.length ? { ...target, notes: [...target.notes, ...excess] } : target;

  const esAccounts = accountsEnvelope("ES", money.ES);
  const taxes = taxesEnvelope(taxTarget, input.vat ? quarterVat(today, input.vat) : input.vatLine ?? null);
  const social = socialEnvelope(today, input.upcoming, facts, input.operations);
  const esSubscriptions = subscriptionsEnvelope("ES", input.upcoming, facts);
  const reimbursable = reimbursableEnvelope(input.upcoming, input.compensations, input.clients ?? []);
  const receivable = receivableEnvelope(input.receivables ?? [], input.receivablesWarning ?? null);
  const ruAccounts = accountsEnvelope("RU", money.RU);
  const ruSubscriptions = subscriptionsEnvelope("RU", input.upcoming, facts);
  return {
    today,
    spain: { region: "ES", title: "Испания", currency: "EUR", ...money.ES, note: null,
      envelopes: [esAccounts, taxes, social, esSubscriptions, reimbursable, ...receivable ? [receivable] : [], freeEnvelope("ES", esAccounts, [taxes, social, esSubscriptions],
        money.ES.totals.some(row => row.currency === "EUR" && row.partial))] },
    russia: { region: "RU", title: "Россия", currency: "RUB", ...money.RU, note: "Налогов нет: НДФЛ удерживает работодатель.",
      envelopes: [ruAccounts, ruSubscriptions, creditEnvelope(money.RU), freeEnvelope("RU", ruAccounts, [ruSubscriptions],
        money.RU.totals.some(row => row.currency === "RUB" && row.partial))] },
    taxTarget, setAside: setAsideFor(today, taxes, taxTarget, input.accounts, money.ES),
  };
}
