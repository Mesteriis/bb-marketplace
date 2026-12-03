import type { SavedForecast } from "../../core/tax-planning/model.ts";
import type { Comparison, Forecast } from "./contracts.ts";

export function taxAmounts(forecast: Forecast, comparison?: Comparison) {
  const estimate = forecast.result.estimate?.amountMinor ?? null;
  const paid = comparison?.paidMinor ?? null;
  // A payment lookup for a specific model cannot settle a forecast covering multiple models.
  const comparable = forecast.result.forms.length <= 1 && estimate !== null
    && comparison?.estimateMinor === estimate && paid !== null;
  const remaining = comparable ? BigInt(estimate) - BigInt(paid) : null;
  return [
    estimate, forecast.reserveMinor, paid, comparable ? comparison.differenceMinor : null,
    remaining === null ? null : (remaining > 0n ? remaining : 0n).toString(),
  ] as const;
}

function comparisonKey(forecast: Forecast) {
  const { result, selection, profile, dataGaps } = forecast;
  const { period, rule, estimate } = result;
  if (!period || !estimate || result.applicability !== "applicable" || result.issues.length || dataGaps.length
    || result.basis.kind === "unconfirmed" || !profile.verification) return null;
  const periodEndMonth = period.through.slice(5, 7);
  const monthSpan = 12 * (Number(period.through.slice(0, 4)) - Number(period.from.slice(0, 4)))
    + Number(periodEndMonth) - Number(period.from.slice(5, 7));
  return JSON.stringify([
    selection.taxpayerId, profile.id, profile.regime, rule.id, rule.version, rule.reviewSha, estimate.kind,
    selection.component, result.forms, monthSpan,
    estimate.kind === "irpf-advance" ? periodEndMonth : null,
    estimate.kind === "vat-advance" ? result.deadline?.dueOn.slice(5, 7) : null,
  ]);
}

export function comparableVersions(current: SavedForecast, versions: readonly SavedForecast[]) {
  const key = comparisonKey(current);
  return key === null ? [] : versions.filter(version => version.id !== current.id && comparisonKey(version) === key);
}

const civil = (day: string) => day.split("-").reverse().join(".");

/** A saved forecast as people name it: the period's end, the scenario and the day it was recorded. */
export function versionLabel(version: SavedForecast) {
  const { period } = version.result;
  return [civil(period?.through ?? version.selection.on), version.scenario?.reason ?? "Базовый прогноз",
    `записана ${civil(version.recordedAt.slice(0, 10))}`].join(" · ");
}
