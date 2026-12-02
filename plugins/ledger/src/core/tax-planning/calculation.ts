import { forecastTax, type ForecastRequest, type Period } from "../tax-forecast/index.ts";
import { nominalPeriod } from "./calendar.ts";
import {
  financialSnapshot, TaxPlanningError, type FinancialSnapshot, type Profile, type Scenario, type Selection,
} from "./model.ts";

export interface TaxFinancials {
  read(query: {
    taxpayerId: string;
    regime: Profile["regime"];
    rule: Profile["regime"]["rule"];
    period: Period;
    on: string;
    component: Selection["component"];
  }): FinancialSnapshot | Promise<FinancialSnapshot>;
}

const reviewDates: Readonly<Record<string, string>> = {
  "655c84e35708b393b53fb8809a0d97e61c45312c": "2026-12-01",
};

function normalizedRequest(
  regime: Profile["regime"], context: Pick<ForecastRequest, "basis" | "date">,
  data: FinancialSnapshot["data"], scenario: Scenario | null, component: Selection["component"],
): ForecastRequest {
  const { entries, cashEntries } = data;
  switch (regime.rule) {
    case "vat-general":
      return { ...context, ...regime, entries: entries && [...entries, ...(scenario?.vatEntries ?? [])] };
    case "vat-cash":
      return { ...context, ...regime, entries: cashEntries && [...cashEntries, ...(scenario?.cashEntries ?? [])] };
    case "vat-annual":
      return component === "advance"
        ? { ...context, ...regime, component, previousTurnoverMinor: data.previousTurnoverMinor, reference: data.reference }
        : { ...context, ...regime, component: "balance", previousTurnoverMinor: data.previousTurnoverMinor,
          advancesMinor: data.advancesMinor, entries: entries && [...entries, ...(scenario?.vatEntries ?? [])] };
    case "irpf-direct": {
      const { incomeMinor, expensesMinor, ...parameters } = data;
      const netBeforeAllowanceMinor = incomeMinor !== undefined && expensesMinor !== undefined
        ? (BigInt(incomeMinor) + BigInt(scenario?.incomeDeltaMinor ?? "0")
          - BigInt(expensesMinor) - BigInt(scenario?.expenseDeltaMinor ?? "0")).toString()
        : undefined;
      const { withholdingShareBps, excludeSimplifiedAllowance, withholdingYtdMinor,
        priorAdvanceBeforeReductionMinor, previousNetIncomeMinor, unusedSmallIncomeReductionMinor, comparison } = parameters;
      return { ...context, ...regime, netBeforeAllowanceMinor, withholdingShareBps, excludeSimplifiedAllowance,
        withholdingYtdMinor, priorAdvanceBeforeReductionMinor, previousNetIncomeMinor, unusedSmallIncomeReductionMinor, comparison };
    }
    default:
      return { ...context, ...regime };
  }
}

function validateScenario(scenario: Scenario | null, rule: Profile["regime"]["rule"], component: Selection["component"]) {
  if (!scenario) return;
  if ((scenario.incomeDeltaMinor !== undefined || scenario.expenseDeltaMinor !== undefined) && rule !== "irpf-direct"
    || scenario.vatEntries !== undefined && rule !== "vat-general" && !(rule === "vat-annual" && component === "balance")
    || scenario.cashEntries !== undefined && rule !== "vat-cash") {
    throw new TaxPlanningError("invalid", "Изменения сценария неприменимы к выбранному расчёту.");
  }
}

export async function planForecast(selection: Selection, profile: Profile, scenario: Scenario | null, financials: TaxFinancials) {
  const { taxpayerId, on, component } = selection;
  const { regime, verification, startsOn, endsBefore } = profile;
  if (on < startsOn || endsBefore && on >= endsBefore) {
    throw new TaxPlanningError("invalid", "Профиль не действует на выбранную дату.");
  }
  if ((regime.rule === "vat-annual") !== (component !== undefined)) {
    throw new TaxPlanningError("invalid", "Укажите вид платежа только для годового IVA.");
  }
  validateScenario(scenario, regime.rule, component);
  const target = nominalPeriod(profile, on);
  const coversPeriod = startsOn <= target.from && (!endsBefore || target.through < endsBefore);
  const basis = scenario ? { kind: "scenario" as const, id: scenario.id }
    : verification && coversPeriod ? { kind: "confirmed" as const }
    : { kind: "unconfirmed" as const };
  const supportedData = ["vat-general", "vat-cash", "vat-annual", "irpf-direct"].includes(regime.rule);
  const snapshot = basis.kind !== "unconfirmed" && supportedData
    ? financialSnapshot.parse(await financials.read({ taxpayerId, regime, rule: regime.rule, period: target, on, component }))
    : null;
  let result = forecastTax(normalizedRequest(regime, { basis, date: on }, snapshot?.data ?? {}, scenario, component));
  const checkedOn = reviewDates[result.rule.reviewSha];
  if (!checkedOn) throw new TaxPlanningError("invalid", "Не зарегистрирована дата проверки версии налоговых правил.");
  const dataGaps = snapshot?.gaps ?? [];
  if (dataGaps.length && result.applicability === "applicable") {
    result = { ...result, applicability: "unknown", estimate: null, issues: [...result.issues, "incomplete-financial-data"] };
  }
  if (verification && !scenario && !coversPeriod) {
    result = { ...result, issues: [...result.issues, "profile-does-not-cover-period"] };
  }
  const correction = selection.correction ?? null;
  if (correction && !result.estimate) {
    throw new TaxPlanningError("invalid", "Для ручной корректировки нужен рассчитанный прогноз.");
  }
  const amount = result.estimate ? BigInt(correction?.amountMinor ?? result.estimate.amountMinor) : null;
  return { selection, profile, scenario, result, correction, checkedOn, dataSource: snapshot?.source ?? null,
    dataGaps, reserveMinor: amount === null ? null : (amount > 0n ? amount : 0n).toString() };
}
