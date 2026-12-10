# Ledger «Обзор» Summary (stage A1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The top of «Обзор» becomes the prototype's summary — four figures, the forecast of free money and the accounts with the goal — for Spain or Russia by a switch.

**Architecture:** Pure models turn the existing answers (`cashflow.view`, `forecast.view`, `forecast.card`) into what is drawn; two kit primitives (`Segmented`, `LineChart`) and one composed block (`OverviewSummary`) draw it; an adapter reads the answers and puts the block above the present content of «Обзор». No server change.

**Tech Stack:** TypeScript, React, CSS over BB's theme, node:test, the Playwright stand.

**Spec:** `plugins/ledger/docs/specs/2026-12-10-ui-redesign-overview-design.md` (stage A1)

## Global Constraints

- `src/core` and `src/ui` import nothing of the host.
- Colours through `--ledger-*`; sizes are tokens; the type scale is BB's plus 33 px.
- Sums as strings of minor units through `amount()`; «нет данных» is never zero; RUB and EUR are never added.
- Russian interface text; no horizontal scroll at 1440, 1163 and 390; light and dark.
- Reads only. Synthetic data in tests. Nothing is installed or pushed by a task.

## Review Focus

- An envelope without data (`minor: null`) in the sum of the reserves: the figure reads «нет данных», not a partial sum passed off as whole.
- A negative free sum (more reserved than there is): the figure keeps its minus and loses the success ink.
- A forecast with a missing month end (`endMinor: null`): the line breaks there, nothing is drawn as zero.
- A region with no accounts at all: every figure reads «нет данных», the chart says there is nothing to draw.
- The switch by keyboard: arrows move the choice, the figures follow, the focus stays on the switch.

---

### Task 1: Summary model

**Files:** Create `src/ui/overview/summary-model.ts`; Test `tests/ui-overview/summary-model.test.ts`

**Interfaces — Produces:**
`export interface SummaryFigure { id: "free" | "accounts" | "expected" | "reserves"; label: string; value: string; note: string; tone: "success" | "error" | "neutral"; target: CashflowTarget | null; parts: readonly { id: "free" | "reserves" | "other"; share: number }[] }`;
`export function summaryFigures(region: RegionCash): SummaryFigure[]` (four, in this order);
`export interface AccountRow { id: string; title: string; note: string; value: string; debt: boolean }`; `export function accountRows(region: RegionCash): AccountRow[]`;
`export interface GoalLine { title: string; percent: number | null; text: string }`; `export function goalLine(goal: ForecastCardView["ES"]["goal"], currency: string): GoalLine | null`.

- [ ] Failing tests with literals: accounts 2 482 400, taxes 650 000, social 30 000, subscriptions 12 000, credit 0, free 1 078 000, receivable 1 160 000 (EUR) → values «10 780,00 €», «24 824,00 €», «11 600,00 €», «6 920,00 €»; parts of the first figure sum to 1 (free 0.4343, reserves 0.2788, other the rest, to four places); `taxes: null` → reserves «нет данных» with the note «нет данных: Налоги»; free −5 000 → «−50,00 €», tone `error`; no envelopes → four «нет данных»; goal saved 400 000 of 5 000 000 → percent 8, text «4 000,00 € из 50 000,00 €»; goal without a target → percent `null`.
- [ ] Run — fails (no module). Implement. Run — passes. Commit.

### Task 2: Forecast series model

**Files:** Create `src/ui/overview/forecast-model.ts`; Test `tests/ui-overview/forecast-model.test.ts`

**Interfaces — Produces:** `export type Horizon = 1 | 3 | 12`; `export interface ForecastSeries { points: readonly { label: string; minor: string | null }[]; figure: string; caption: string; ticks: readonly { minor: string; label: string }[] }`; `export function forecastSeries(view: RegionForecastView, horizon: Horizon, today: string): ForecastSeries`.

- [ ] Failing tests: opening 1 078 000 and month ends 2 064 400, 2 424 400, 2 784 400 with horizon 3 → four points «Сегодня», «Дек», «Янв», «Фев», figure «27 844,00 €», caption «На конец февраля 2027», five ticks from «0» to a rounded top not below the maximum; horizon 1 → two points; a `null` end keeps its place with `minor: null`; no rows → no points, figure «нет данных».
- [ ] Run — fails. Implement. Run — passes. Commit.

### Task 3: Kit primitives `Segmented` and `LineChart`

**Files:** Create `src/ui/kit/segmented.ts`, `src/ui/kit/segmented.css`, `src/ui/kit/line-chart.ts`, `src/ui/kit/line-chart.css`; Test `tests/ui-kit/segmented.test.ts`, `tests/ui-kit/line-chart.test.ts`; tokens in `src/ui/theme/theme.css`.

**Interfaces — Produces:** `Segmented({ label, options: readonly { id: string; label: string }[], value, onChange })` — a `radiogroup` of `button role="radio"` with `aria-checked`, roving `tabIndex`, arrows move and choose; `chartGeometry(points, ticks, size): { line: string[]; area: string[]; marks: { x: number; y: number }[] }` (a segment per unbroken run); `LineChart({ label, series: ForecastSeries, empty })` — a `figure` with an `svg role="img"` and a table of the values for a screen reader.

- [ ] Failing element-tree tests: three options, the chosen one `aria-checked="true"` and `tabIndex 0`, the others `-1`; a click and ArrowRight call `onChange` with the next id; geometry of four points gives one line and one area, a `null` in the middle gives two lines; an empty series renders the `empty` text and no `svg`.
- [ ] Run — fails. Implement (plain `.ts` components, state-free). Run — passes. Commit.

### Task 4: `OverviewSummary` block and its place on «Обзор»

**Files:** Create `src/ui/overview/summary.ts`, `src/ui/overview/summary.css`, `src/adapters/bb/app-shell/overview-summary.tsx`; modify `src/adapters/bb/app-shell/screens.tsx` (the block above the present content), `src/ui/theme/theme.css`; Test `tests/ui-overview/summary.test.ts`, `tests/ui-overview-summary/verify.mjs`.

**Interfaces — Consumes:** Tasks 1–3. **Produces:** `OverviewSummary({ region, onRegion, horizon, onHorizon, cash, forecast, goal, icons, navigate })`.

- [ ] Failing element-tree test: with ready data four figures in the order of Task 1, a `Segmented` «Регион», the forecast card with a `Segmented` «Горизонт», the accounts' list and the goal; with `cash` loading — one status line; with an error — a notice, the forecast still shown.
- [ ] Implement the block, its CSS from the spec's measurements, and the adapter (three reads through `useFinanceData`, the region and the horizon in state, icons from the host).
- [ ] Browser scenario on the stand with seeded accounts, envelopes and a goal: the four values, the switch to «Россия» changes the currency of every figure to ₽, the horizon switch changes the number of points, a figure's link opens its section; widths 1440, 1163, 390 in both themes without horizontal scroll; the density and frame guards still pass.
- [ ] Commit.

### Task 5: Verification

- [ ] Screenshot at 1440 × 1150 against `01-dashboard.png`: the grid of the figures, the forecast card and the accounts card by numbers; fix geometry first.
- [ ] Review Focus in the browser or by tests, each line.
- [ ] All `tests/ui-*/verify.mjs` except `ui-theme`; `npm run check`; `npm run build`; manifests.
