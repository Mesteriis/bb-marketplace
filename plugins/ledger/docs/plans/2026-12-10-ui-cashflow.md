# «Cash Flow»: the forecast as a screen of its own — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** the forecast with «что если» becomes the section «Прогноз» of «Cash Flow» in the prototype's layout.

**Architecture:** the kit's line chart learns a second line; a pure model gives the three figures and both lines over one
grid; the forecast's panel is laid out anew and moves from a tab of «Бюджет» to a screen of its own. No server change.

**Tech Stack:** TypeScript, React, node:test, the native-workspace browser stand.

**Spec:** `docs/specs/2026-12-10-ui-redesign-cashflow-design.md`.

## Global Constraints

- Reads only besides what the tab did; Spain and Russia apart; «нет данных» is never zero.
- The texts and labels the forecast already has stay (the notices, the table's label and columns, the fields of «Что если»).
- `src/core` and `src/ui` free of host code; expected values in tests are literals.

## Review Focus

- A scenario that ends below the base: the effect keeps its minus and the error ink; above — plus and success.
- No receipts data from a month on: both lines stop there, the figures read «нет данных», the notice stays.
- A scenario counted, then the region switched: the other region shows its own scenario line or none, never the first one's.
- A sum of seven digits at 1163 px: the figures and the table do not break inside a number.
- A saved link `…/ledger/forecast`; «Бюджет» without the tab still opens on «Месяц».

---

### Task 1: a second line in the kit's chart

**Files:** modify `src/ui/kit/line-chart.ts`, `line-chart.css`; test `tests/ui-kit/line-chart.test.ts`.

**Produces:** `LineChart({ …, compare?: { label: string; points: readonly LinePoint[] }, legend?: string })` — `legend` names the main line.

- [ ] Failing tests: with `compare` a second path `ledger-line-compare` without an area, its marks, a legend of two names,
  the table with a column a line; without it the tree is as before.
- [ ] Implement; run; commit.

### Task 2: the plan's model

**Files:** modify `src/ui/overview/forecast-model.ts`; test `tests/ui-overview/forecast-model.test.ts`.

**Produces:** `forecastPlan(base, scenario | null, horizon): { series: ForecastSeries; compare: LinePoint[] | null; figures: PlanFigure[] }`
(`PlanFigure = { id: "opening" | "end" | "effect"; label; value; note; tone }`).

- [ ] Failing tests: the three figures with and without a scenario (literals), the effect's sign and tone, one grid over
  both lines, a gap, an opening without data.
- [ ] Implement; run; commit.

### Task 3: the screen

**Files:** modify `src/ui/shell/sections.ts`, `areas.ts`, `src/ui/theme/icons.ts`, `src/ui/budget/forecast.tsx`, `src/ui/budget/index.tsx`,
`src/ui/budget/budget.css` (or the forecast's own), `src/adapters/bb/app-shell/budget.tsx`, `screens.tsx`; tests `tests/ui-shell/areas.test.ts`,
`tests/ui-plan/verify.mjs`, `tests/ui-density/verify.mjs`, `tests/ui-areas/verify.mjs`.

- [ ] Failing tests: 28 sections, «Cash Flow» = «Прогноз», «Бюджет», «Конверты»; the browser — the section opens by its
  address, three figures, the chart with a horizon and both lines after «Посчитать», the effect, the plan's table with
  its sources; «Бюджет» has two tabs; the grids at 1440, no horizontal scroll at 1163 and 390 in both themes.
- [ ] Implement; re-point `ui-plan`; run; commit.

### Task 4: Verification

- [ ] Review Focus, each line; one independent review; the full run on the final build.
