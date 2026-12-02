export type OfficialQuote = {
  /** Exact value in RUB for the entire published nominal, with a decimal point. */
  value: string;
  nominal: number;
};

export type BillingRatesResult =
  | { status: "manual_confirmation_required"; reason: "unconfirmed_calendar" }
  | {
    status: "manual_confirmation_required";
    reason: "source_unavailable" | "date_mismatch" | "invalid_snapshot";
    date: string;
    source: string;
  }
  | {
    status: "official";
    date: string;
    source: string;
    calendarSource: string;
    baseCurrency: "RUB";
    rates: Record<"RUB" | "USD" | "EUR", OfficialQuote>;
  };
