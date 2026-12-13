// The summary on top of «Обзор» (stage A1 of docs/specs/2026-12-10-ui-redesign-overview-design.md): four figures of one
// region, the forecast of its free money and its accounts with the goal. State-free: the adapter owns the choices.
import { createElement as h, type ReactNode } from "react";
import type { CashflowTarget, RegionCash } from "../../core/cashflow/contract.ts";
import type { ForecastCardView } from "../../core/forecast/contract.ts";
import { targetActions } from "../cashflow/model.ts";
import { LineChart } from "../kit/line-chart.ts";
import { amount } from "../kit/money.ts";
import { Segmented } from "../kit/segmented.ts";
import { forecastSeries, type ForecastInput, type Horizon } from "./forecast-model.ts";
import { figureBreakdown, type Breakdown } from "./breakdown-model.ts";
import { accountRows, goalLine, summaryFigures, type SummaryFigure } from "./summary-model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
/** `ALL` — «Все»: both regions as one sum in euros «в эквиваленте» (A2). */
export type SummaryRegion = "ALL" | "ES" | "RU";
export type SummaryGoal = { goal: NonNullable<ForecastCardView["ES"]["goal"]>; currency: string };

export interface OverviewSummaryProps {
  region: SummaryRegion;
  onRegion(region: SummaryRegion): void;
  horizon: Horizon;
  onHorizon(horizon: Horizon): void;
  /** The chosen region's money; for «Все» the combined one. */
  cash: Resource<RegionCash>;
  forecast: Resource<ForecastInput>;
  /** The goals shown under the accounts, each in its own currency. */
  goals: Resource<readonly SummaryGoal[]>;
  /** «Все» only: the line about the rate the roubles are converted with. */
  equivalent?: Resource<string> | null;
  /** Added to the forecast's caption («Все»: which rate the future roubles are taken at). */
  forecastNote?: string;
  /** Why the forecast has nothing to draw, when the reason is not the accounts («Все» without a rate). */
  forecastEmpty?: string;
  /** Stage C: opens the regions' envelopes — what the free sum consists of («Состав суммы» on the first figure). */
  onComposition?(): void;
  /** «Свежесть данных»: the line at the end of the bar (docs/specs/2026-12-12-ui-freshness-design.md). */
  freshness?: ReactNode;
  /** «С прошлого визита»: the card above the figures, present only when something moved. */
  since?: ReactNode;
  /** Stage B: «Требует внимания», beside the forecast; with it the accounts move to the second row. */
  attention?: ReactNode;
  /** Stage B: «Счета и поступления», beside the accounts in the second row; absent where no invoices are issued. */
  invoices?: ReactNode;
  /** Marks of the figures' labels: the host's icons, which `src/ui` cannot import. */
  icons?: Partial<Record<SummaryFigure["id"], ReactNode>>;
  navigate(target: CashflowTarget): void;
}

const regions = [{ id: "ALL", label: "Все" }, { id: "ES", label: "Испания" }, { id: "RU", label: "Россия" }];
const horizons = [{ id: "1", label: "Месяц" }, { id: "3", label: "Квартал" }, { id: "12", label: "Год" }];
const partLabels = { free: "свободно", reserves: "резервы", other: "прочее" } as const;

/**
 * Each block shows or fails on its own: a failed part names itself in place. `slot` — the class that keeps the line in
 * its part's place of the wide layout (review of W1: without it the line fell under the three columns).
 */
function part<T>(data: Resource<T>, loadingText: string, render: (value: T) => ReactNode, slot?: string): ReactNode {
  const className = (base: string) => slot ? `${base} ${slot}` : base;
  if (data.status === "loading") return h("p", { role: "status", className: className("ledger-summary-muted") }, loadingText);
  if (data.status === "error") return h("p", { role: "alert", className: className("ledger-summary-problem") }, data.message);
  return render(data.value);
}

/** The rows under a figure: what it is made of, each a sum the server answered, and the figure's own total. */
function breakdownList(breakdown: Breakdown): ReactNode {
  return h("dl", { className: "ledger-summary-breakdown" },
    breakdown.rows.map((row, index) => h("div", { key: index, "data-depth": row.depth, "data-apart": row.apart },
      // The sign is read as a word: a bare «−» is skipped or spelt by a screen reader.
      h("dt", null, row.sign ? [h("span", { key: "sign", className: "ledger-summary-breakdown-sign", "aria-hidden": true }, row.sign),
        h("span", { key: "word", className: "ledger-visually-hidden" }, "минус ")] : null, row.label),
      h("dd", null, row.value))),
    breakdown.total && h("div", { "data-total": true }, h("dt", null, `= ${breakdown.total.label}`), h("dd", null, breakdown.total.value)));
}

function Figure({ figure, region, equivalent, icon, navigate, onComposition }: { figure: SummaryFigure; region: RegionCash; equivalent: boolean; icon?: ReactNode; navigate: OverviewSummaryProps["navigate"]; onComposition?(): void }) {
  const target = figure.target;
  const value = h("strong", { className: "ledger-summary-value" }, figure.value);
  // A figure that is made of something opens its rows in place (docs/specs/2026-12-13-ui-breakdown-design.md).
  const breakdown = figureBreakdown(region, figure.id, { equivalent });
  return h("article", { className: "ledger-summary-figure", "data-figure": figure.id, "data-tone": figure.tone, "aria-label": figure.label },
    h("p", { className: "ledger-summary-label" }, icon, figure.label),
    breakdown.rows.length ? h("details", { className: "ledger-summary-figure-details" },
      h("summary", { "aria-label": `${figure.value}. Из чего складывается` }, value),
      breakdownList(breakdown)) : value,
    h("p", { className: "ledger-summary-note" }, figure.note),
    target && h("button", { type: "button", className: "ledger-text-link", onClick: () => navigate(target) }, targetActions[target]),
    figure.id === "free" && onComposition && h("button", { type: "button", className: "ledger-text-link", onClick: onComposition }, "Состав суммы"),
    figure.parts.length > 0 && h("div", {
      className: "ledger-summary-parts", role: "img",
      "aria-label": figure.parts.map(row => `${partLabels[row.id]} ${Math.round(row.share * 100)} %`).join(", "),
    }, figure.parts.map(row => h("i", { key: row.id, "data-part": row.id, style: { flexGrow: row.share } }))),
  );
}

function accountList(cash: RegionCash): ReactNode {
  const rows = accountRows(cash);
  return rows.length
    ? h("ul", { className: "ledger-summary-accounts" }, rows.map(row => h("li", { key: row.id, "data-debt": row.debt || undefined },
      h("span", { className: "ledger-summary-account-badge", "aria-hidden": true }, [...row.title.trim()][0]?.toUpperCase() ?? ""),
      h("div", null, h("span", { className: "ledger-summary-account-title" }, row.title), h("span", { className: "ledger-summary-muted" }, row.note)),
      h("strong", null, row.value))))
    : h("p", { className: "ledger-summary-muted" }, "Счетов в этом регионе нет.");
}

function goalBlock({ goal, currency }: SummaryGoal): ReactNode {
  const line = goalLine(goal, currency);
  return line && h("div", { key: `${currency}:${line.title}`, className: "ledger-summary-goal" },
    h("p", { className: "ledger-summary-goal-head" }, h("strong", null, line.title),
      line.percent !== null && h("span", { className: "ledger-summary-muted" }, `${line.percent} %`)),
    line.percent !== null && h("div", { role: "progressbar", "aria-label": line.title, "aria-valuemin": 0, "aria-valuemax": 100,
      "aria-valuenow": line.percent, className: "ledger-summary-progress" }, h("i", { style: { inlineSize: `${line.percent}%` } })),
    h("p", { className: "ledger-summary-muted" }, line.text));
}

export function OverviewSummary({ region, onRegion, horizon, onHorizon, cash, forecast, goals, equivalent, forecastNote, forecastEmpty, freshness, since, attention, invoices, icons, navigate, onComposition }: OverviewSummaryProps) {
  const accounts = h("section", { className: "ledger-summary-card ledger-summary-accounts-card", "aria-label": "Счета и накопления" },
    h("header", { className: "ledger-summary-card-head" },
      h("div", null, h("h2", null, "Счета и накопления"), h("p", { className: "ledger-summary-muted" }, "Остатки по банкам"))),
    // The figures above already say that the money is loading or failed: the list does not repeat it.
    cash.status === "ready" && accountList(cash.value),
    part(goals, "Загрузка цели…", value => value.map(goalBlock)));
  return h("section", { className: "ledger-summary", "aria-label": "Сводка денег", tabIndex: -1 },
    h("div", { className: "ledger-summary-bar" },
      h(Segmented, { label: "Регион", options: regions, value: region, onChange: id => onRegion(id as SummaryRegion) }),
      freshness),
    equivalent && part(equivalent, "Загрузка курса ЦБ РФ…", text => h("p", { className: "ledger-summary-equivalent" }, text), "ledger-summary-equivalent"),
    since,
    part(cash, "Загрузка сводки…", value => h("div", { className: "ledger-summary-figures" },
      summaryFigures(value).map(figure => h(Figure, { key: figure.id, figure, region: value, equivalent: region === "ALL", icon: icons?.[figure.id], navigate, onComposition }))), "ledger-summary-figures-state"),
    h("div", { className: "ledger-summary-lower" },
      h("section", { className: "ledger-summary-card ledger-summary-forecast-card", "aria-label": "Прогноз остатка" },
        h("header", { className: "ledger-summary-card-head" },
          h("div", null, h("h2", null, "Прогноз остатка"), h("p", { className: "ledger-summary-muted" }, "Остаток по месяцам: поступления минус платежи, налоги и цели")),
          h(Segmented, { label: "Горизонт прогноза", options: horizons, value: String(horizon), onChange: id => onHorizon(Number(id) as Horizon) })),
        part(forecast, "Загрузка прогноза…", value => {
          const series = forecastSeries(value, horizon);
          return [
            h("p", { key: "figure", className: "ledger-summary-forecast" },
              h("strong", { className: "ledger-summary-forecast-figure" }, series.figure),
              h("span", { className: "ledger-badge", "data-tone": "success" }, "Прогноз")),
            series.caption && h("p", { key: "caption", className: "ledger-summary-forecast-caption" }, // The note (which rate) goes with a counted end only.
              [series.caption, series.figure === "нет данных" ? "" : forecastNote].filter(Boolean).join(" · ")),
            h(LineChart, { key: "chart", label: "Свободные деньги по месяцам", series,
              empty: forecastEmpty ?? "Прогнозу не от чего считать: нет остатка на счетах.", format: minor => amount(minor, value.currency) }),
          ];
        })),
      attention ?? accounts),
    attention && h("div", { className: "ledger-summary-second", "data-single": !invoices || undefined }, invoices, accounts));
}
