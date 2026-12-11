// The neighbours of a «Cash Flow» sub-page in the wide dashboard's right column (docs/specs/2026-12-11-ui-wide-dashboard-design.md,
// S4): «Бюджет» and «Конверты» in a short form. Every sum is the screen's own: nothing is counted here again.
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import type { CashflowView, RegionCash } from "../../core/cashflow/contract.ts";
import type { ForecastCardView } from "../../core/forecast/contract.ts";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { notSubtracted, summaryFigures } from "../overview/summary-model.ts";
import { freeFigure } from "./model.ts";
import { monthShort } from "./plan-model.ts";


/** «Бюджет» beside: what is left free of the month and the lines that give it. */
export function nearBudget(view: BudgetMonthView, region: "ES" | "RU"): NearView {
  const budget = view[region];
  const free = freeFigure(budget);
  return { value: free.value, tone: free.tone, note: `${free.label} · ${monthTitle(view.month).toLowerCase()}`,
    rows: budget.freeLines.map(line => ({ label: line.label, value: amount(line.minor, budget.currency) })) };
}

/** «Конверты» beside: the region's free money and the figures of «Обзор» it comes from. */
export function nearEnvelopes(region: RegionCash): NearView {
  const [free, ...others] = summaryFigures(region);
  // A reserve without data leaves the sum too large: the card says it beside the sum, as «Обзор» does.
  return { value: free.value, tone: free.tone, note: [`Свободно · ${region.title}`, notSubtracted(region)].filter(Boolean).join(" · "),
    rows: others.map(figure => ({ label: figure.label, value: figure.value })) };
}

/**
 * «Конверты» beside a page that shows both regions: Spain's free money with what stands behind it, and Russia's free
 * money in its own currency under it — two sums, never one.
 */
export function nearEnvelopesBoth(view: Pick<CashflowView, "spain" | "russia">): NearView {
  const spain = nearEnvelopes(view.spain);
  const [free] = summaryFigures(view.russia);
  return { ...spain, rows: spain.rows.filter(row => row.label !== "Ожидается по счетам"),
    also: { note: [`Свободно · ${view.russia.title}`, notSubtracted(view.russia)].filter(Boolean).join(" · "), value: free.value, tone: free.tone } };
}

/**
 * «Прогноз» beside, from the forecast's light read. It knows the first dip and the nearest goal of a region and nothing
 * else: a missing dip may mean a forecast that could not be counted, so the card never says «провала нет».
 */
export function nearForecast(card: ForecastCardView): NearView {
  const goalText = (region: "ES" | "RU") => {
    const { goal, currency } = card[region];
    if (!goal) return null;
    const saved = goal.savedMinor === null ? "нет данных" : amount(goal.savedMinor, currency);
    return { label: `Цель «${goal.title}»`, value: goal.targetMinor === null ? saved : `${saved} из ${amount(goal.targetMinor, currency)}` };
  };
  const dip = card.ES.firstDip;
  const goal = goalText("ES");
  const russia = card.RU.firstDip;
  const rows = [...dip && goal ? [goal] : [], ...goalText("RU") ? [goalText("RU")!] : []];
  // Russia's dip is a second sum in the error ink: as a line it was easy to miss.
  const also = russia ? { also: { note: `Провал с ${monthShort(russia.month)} · Россия`, value: amount(russia.endMinor, card.RU.currency), tone: "error" as const } } : {};
  if (dip) return { value: amount(dip.endMinor, card.ES.currency), tone: "error", note: `Провал с ${monthShort(dip.month)} · Испания`, rows, ...also };
  if (goal) return { value: goal.value, tone: "neutral", note: `${goal.label} · Испания`, rows, ...also };
  return { value: "—", tone: "neutral", note: "Здесь только первый провал и ближайшая цель: остальное — в прогнозе", rows, ...also };
}
