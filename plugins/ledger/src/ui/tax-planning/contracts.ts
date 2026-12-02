import type {
  Profile, SavedForecast, Scenario, Selection,
  calendarEntry, closeProfile, compare, comparisonResult, forecast, linkAnnualPayment, matchPayment, notice, saveForecast,
} from "../../core/tax-planning/model.ts";
import type { output } from "zod";

export type Forecast = output<typeof forecast>;
export type CalendarEntry = output<typeof calendarEntry>;
export type Comparison = output<typeof comparisonResult>;
export type Notice = output<typeof notice>;
export type BankChoice = { id: string; label: string };
export type AnnualPayment = { id: string; paidOn: string; minor: string; reference: string };

/** Each option uses the tax date that the core will resolve into its nominal period. */
export interface TaxPeriodOption {
  on: string;
  label: string;
}

export type TaxPlanningData =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
    status: "ready";
    profiles: readonly Profile[];
    scenarios: readonly Scenario[];
    versions: readonly SavedForecast[];
    calendar: readonly CalendarEntry[];
    notices?: readonly Notice[];
    moreVersions?: () => Promise<void>;
  };

export interface TaxPlanningOperations {
  preview(input: Selection): Promise<Forecast>;
  getForecast(input: { id: string }): Promise<SavedForecast | null>;
  compare(input: output<typeof compare>): Promise<Comparison>;
  payments?: {
    accounts: readonly string[];
    bankChoices(selection: output<typeof compare>, paymentId: string, account: string): Promise<BankChoice[]>;
    match(selection: output<typeof compare>, input: output<typeof matchPayment>): Promise<void>;
    annualChoices(forecastId: string): Promise<AnnualPayment[]>;
    linkAnnual(input: output<typeof linkAnnualPayment>): Promise<void>;
  };
  /** Successful writes return the persisted value. The caller refreshes the affected lists. */
  write?: {
    acknowledge?(id: string): Promise<void>;
    closeProfile?(input: output<typeof closeProfile>): Promise<void>;
    saveProfile(input: Profile): Promise<Profile>;
    saveScenario(input: Scenario): Promise<Scenario>;
    saveForecast(input: output<typeof saveForecast>): Promise<SavedForecast>;
  };
}

export interface TaxPlanningScreenProps {
  taxpayerId: string;
  periods: readonly TaxPeriodOption[];
  data: TaxPlanningData;
  operations: TaxPlanningOperations;
  newId(): string;
}
