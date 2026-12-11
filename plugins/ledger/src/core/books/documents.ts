// The source documents the books count from (K2a, review 1): what the documents say, never a sum another calculation made.
// The adapter reads them from the plugin's stores; the books' own pure functions (amounts.ts, income.ts, depreciation.ts)
// turn them into entries. What the books share with the calculations is only this: the documents themselves, which of them
// are one document (duplicates of the register, a debit paying an invoice) and the period each is placed in (placement.ts,
// the filings' lists).
import type { RateDirection } from "../spain-tax/sale-rate.ts";
import type { BookPeriod } from "./model.ts";

export type BookClient = { id: string; name: string; country: string | null; taxId: string | null;
  /** The registry's tax kind of the client: es_business, es_individual, eu_business, eu_individual, non_eu_business… */
  taxKind: string | null };

/** Where 303 and 349 place a document (the one placement rule of K1) — the books never place on their own. */
export type Placed = {
  /** The period of 303; `null` — held by a provisional list. */
  period303: BookPeriod | null;
  /** The date 303 shows it with (a correction in its invoice's period — the invoice's date). */
  date303: string | null;
  /** A sale its filed 303 did not hold: a rectificativa of that period (`period303` is that period). */
  late303?: BookPeriod;
  /** A document its 303 period's recorded list holds: the period is filed with it. */
  filed303?: boolean;
  /** 349 (intra-EU documents only): its period, a rectification of a filed one, a complementaria of a filed one. */
  in349?: { period: BookPeriod; rectifies: BookPeriod | null; complementary: BookPeriod | null } | null;
};

/**
 * One taxable part of an invoice to a client: a line of a Ledger invoice, a correction of it (a rectifying invoice on a
 * part, the void of what is left), an invoice of a month calculation, an invoice carried over from MacTower.
 */
export type SaleDocument = {
  /** The key of the filings' lists: `sale:<id>`. */
  key: string;
  /** The invoice the owner reads (its catalog id) — the payments of the register point at it. */
  invoice: string;
  number: string; date: string; currency: string;
  /** The day the invoice was issued (Fecha Expedición); `date` is the operation's. */
  issuedOn: string;
  client: BookClient | null;
  /** The taxable base of the part (signed: a correction is negative). */
  baseMinor: string;
  /** The line's regime when the invoice sets it; `client` — by the client's type. */
  vat: "domestic" | "eu_b2b" | "non_eu" | "client";
  /** The Spanish rate the invoice charges, when it says so. */
  rate: "21" | "10" | "4" | null;
  /** The IVA the invoice itself charges on this base, when the document fixes it. */
  quotaMinor: string | null;
  /** A correction: the date of the invoice it corrects. */
  origin: { date: string } | null;
  /** The client's IRPF retention of the invoice (on its first part only), as the invoice fixes it. */
  retention: { rate: string; minor: string } | null;
  /** Another currency: the owner's rate at the devengo day (fx income, slice 3); absent — none, the sale stays outside. */
  fx?: { rate: string; on: string; source: string; direction?: RateDirection };
  placed: Placed;
};

/** A suplido of an invoice: the client's money paid in the client's name (HAC/773/2019 art. 6.1.d). */
export type SuplidoDocument = { key: string; invoice: string; number: string; date: string; currency: string; client: BookClient | null;
  description: string; minor: string };

/** The owner's word on a supplier's invoice (the regime of «Налоги Испании») or on the supplier (its place). */
export type PurchaseRegime = "es_vat" | "eu_reverse" | "eu_charged" | "foreign_reverse" | "no_invoice";

/** A purchase: a Ledger expense (the supplier's invoice) or an autónomo debit no invoice stands behind. */
export type PurchaseDocument = {
  key: string; kind: "expense" | "debit";
  title: string; number: string | null; date: string;
  supplier: { name: string; country: string | null; taxId: string | null } | null;
  /** The document's own amount, in its currency (a debit: positive for a payment, negative for a refund). */
  minor: string; currency: string;
  /** EUR of a foreign invoice: the owner's devengo rate, or the EUR debit that paid it. */
  euro: { fxRate: string } | { debitMinor: string } | null;
  /**
   * The IRPF part of an expense in another currency: the euros its linked EUR debit paid; none without one — the owner's
   * rate is for 303 only until the accountant's answer (old tails of the tax audit, review 1 of move 1).
   */
  paidEuro?: string | null;
  /** The IVA the invoice states (EUR invoices), the share of business use (art. 95 LIVA), the day it was received. */
  vat: { baseMinor: string; vatMinor: string; rate: string; businessPercent: number | null; receivedOn: string | null } | null;
  /** The owner's word: on the invoice first, otherwise the supplier's place; `null` — not decided. */
  regime: PurchaseRegime | null;
  /** Where the regime comes from: the invoice decision, the supplier's place, or an unconfirmed hint of the calculation. */
  basis: "invoice" | "supplier" | "none";
  /** A client reimburses it: `invoiced` — in an invoice to the client (gross); `settled` on a day outside an invoice. */
  compensation: { state: "invoiced" } | { state: "settled"; on: string } | null;
  /** Turned into a fixed asset: depreciated instead (its id). */
  asset: string | null;
  /** The bank debit the owner linked to the expense (its day and sum, in its currency): by cash the IRPF expense's day. */
  paid?: { date: string; minor: string; currency: string };
  placed: Placed;
};

/** An autónomo cost outside IVA that is an IRPF expense (RETA, bank fees). */
export type CostDocument = { key: string; title: string; date: string; minor: string; currency: string };

/** A payment of an invoice in the register of settlements: what came in for it (net of the bank fee) and the fee. */
export type PaymentDocument = { key: string; invoice: string; date: string; netMinor: string; feeMinor: string; currency: string;
  /** A receipt in EUR of an invoice in another currency (fx income): this share's euros received and fee, as the bank's. */
  euro?: { netMinor: string; feeMinor: string } };
/**
 * A client's money the register holds above the invoices (an advance or an overpayment), on the receipt's day. By cash it
 * is income of that day, whole (K2b, spec «Аванс клиента: норма»: the calculation's behaviour, the accountant's question).
 */
export type AdvanceDocument = { key: string; clientId: string; date: string; minor: string; feeMinor: string; currency: string;
  /** The advance of a receipt in EUR against another currency (fx income): its share of the bank's euros and fee. */
  euro?: { netMinor: string; feeMinor: string };
  /** A receipt the earlier reconciliation matched to an invoice Ledger does not hold (its archive not loaded): the bank's
   *  description and the archive invoice's number (year/number) the owner finds it by. No client. */
  receipt?: { description: string; number: string } };

/** The client's advance set off against an invoice (a move within the register, no receipt): `pool` — the contract and the
 *  currency whose advances it draws on, in the order they came in (small slice 8, item 3: art. 7.4 RIRPF). */
export type OffsetDocument = { key: string; invoice: string; date: string; minor: string; pool: string };

/** A fixed asset as registered in «IRPF». */
export type AssetDocument = {
  id: string; title: string; inServiceOn: string; costMinor: string; isNew: boolean; intangible: boolean;
  /** The group of the simplified table (Orden 27.03.1998) and its maximum rate. */
  group: string; ratePercent: number;
  /** Frozen when its period closed: at once or by the table. */
  writeOff: "free" | "table" | null;
  addedAt: string | null;
};
/** An escaso valor version (the law's or the owner's): who it covers and its limits. */
export type WriteOffRule = { id: string; from: string; until: string | null; unitLimitMinor: string; annualCapMinor: string; priority: number;
  groups: readonly string[] | null; condition: "new" | "used" | "any" };

export type BookSources = {
  today: string;
  /** The start of the activity (alta): nothing before it is a cost or depreciated. */
  activityFrom: string | null;
  sales: readonly SaleDocument[]; suplidos: readonly SuplidoDocument[];
  purchases: readonly PurchaseDocument[]; costs: readonly CostDocument[];
  payments: readonly PaymentDocument[];
  advances: readonly AdvanceDocument[];
  /** Set-offs of the advances against invoices; absent — none read. */
  offsets?: readonly OffsetDocument[];
  assets: readonly AssetDocument[]; rules: readonly WriteOffRule[];
  /** The owner's criterion of imputation of each year (art. 7.2.1º RIRPF); absent — collections (cobros). */
  criteria: ReadonlyMap<number, "accrual" | "cash">;
};
