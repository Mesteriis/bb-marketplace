// The neighbours of a «Cash Flow» sub-page in the wide dashboard's right column (docs/specs/2026-12-11-ui-wide-dashboard-design.md,
// S4): «Бюджет» and «Конверты» in a short form. Every sum is the screen's own: nothing is counted here again.
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import type { RegionCash } from "../../core/cashflow/contract.ts";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { notSubtracted, summaryFigures } from "../overview/summary-model.ts";
import { freeFigure } from "./model.ts";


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
