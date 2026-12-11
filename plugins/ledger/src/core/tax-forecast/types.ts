/** Normalized EUR cents, as decimal strings at the boundary. */
export type Minor = string;
export type Basis =
  | { kind: "confirmed" }
  | { kind: "scenario"; id: string }
  | { kind: "unconfirmed" };

type Context = {
  basis: Basis;
  territory: "common" | "foral" | "outside-tai" | "unknown";
  date: string;
};

export type VatEntry = {
  side: "output" | "deductible";
  /** Date on which the normalized quota belongs in the VAT books. */
  recognizedOn: string;
  vatMinor: Minor;
};

export type CashVatEntry = {
  side: VatEntry["side"];
  occurredOn: string;
  grossMinor: Minor;
  vatMinor: Minor;
  /** Complete known and planned allocations, including explicit [] when unpaid. */
  payments?: readonly { date: string; grossMinor: Minor }[];
};

export type DirectIrpf = Context & {
  rule: "irpf-direct";
  method: "normal" | "simplified";
  activity: "business" | "professional" | "other";
  /** At activity start use the current quarter, otherwise the preceding calendar year. */
  withholdingShareBps?: number;
  /** Net year to date including deductible expenses and amortization, before art. 30. */
  netBeforeAllowanceMinor?: Minor;
  /** Set when the incompatible art. 32.2.1 reduction is applied. */
  excludeSimplifiedAllowance?: boolean;
  withholdingYtdMinor?: Minor;
  /** Earlier quarters of the same year, before applying RIRPF art. 110.3(c). */
  priorAdvanceBeforeReductionMinor?: Minor;
  /** In the absence of activity in the preceding year, provide zero. */
  previousNetIncomeMinor?: Minor;
  /** Unused art. 110.3(c) reduction from earlier quarters of the same year. */
  unusedSmallIncomeReductionMinor?: Minor;
  /** 2027 only, without `comparison`: the rate the owner set (19 or 20 %), waiting for the accountant. */
  ownerRatePercent?: 19 | 20;
  comparison?:
    | { year: number; noActivity: true }
    | { year: number; annualizedTurnoverMinor: Minor; differentialMinor?: Minor; advancesMinor?: Minor };
};

type AnnualVat = Context & { rule: "vat-annual"; previousTurnoverMinor?: Minor } & (
  | {
    /** Date in the charge month, April, July or October. */
    component: "advance";
    reference?:
      | { kind: "start" }
      | { kind: "previous-filings"; balanceMinor: Minor };
  }
  | {
    component: "balance";
    entries?: readonly VatEntry[];
    advancesMinor?: Minor;
  }
);

export type ForecastRequest = DirectIrpf | AnnualVat
  | (Context & { rule: "vat-general"; cadence: "quarterly" | "monthly"; entries?: readonly VatEntry[] })
  | (Context & { rule: "vat-cash"; cadence: "quarterly" | "monthly"; entries?: readonly CashVatEntry[] })
  | (Context & { rule: "vat-group"; groupRole: "parent" | "member" })
  | (Context & { rule: "vat-simplified" | "irpf-modules" | "irpf-aeat" | "irpf-annual" });

export type Period = { year: number; from: string; through: string };
export type Deadline = {
  status: "published" | "statutory";
  filingYear: number;
  opensOn: string | null;
  dueOn: string;
  debitBy: string | null;
  event: "filing" | "automatic-charge";
};

export type Source = { id: string; url: string; provision: string };

export type Estimate = {
  kind: "vat-balance" | "vat-advance" | "irpf-advance";
  amountMinor: Minor;
};

export type ForecastResult = {
  basis: Basis;
  applicability: "applicable" | "not-applicable" | "unknown" | "unsupported";
  period: Period | null;
  form: string | null;
  forms: readonly string[];
  deadline: Deadline | null;
  rule: { id: ForecastRequest["rule"]; version: string; reviewSha: string; sources: readonly Source[] };
  estimate: Estimate | null;
  /** Stable codes for missing fields, unsupported rules and validation failures. */
  issues: readonly string[];
};
