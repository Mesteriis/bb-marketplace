# «Обзор» A2: «Все» in euros at the Bank of Russia rate — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** the region switch of the summary gets «Все»: one sum in euros «в эквиваленте» at the Bank of Russia rate.

**Architecture:** one new read of the stored rate on the server; the sum is made on the screen by a pure model that
builds a combined `RegionCash` and a combined forecast, so the figures, the chart and the lists of A1 are reused as they are.

**Tech Stack:** TypeScript, zod, React `createElement`, node:test, the native-workspace browser stand.

**Spec:** `docs/specs/2026-12-10-ui-redesign-overview-design.md`, section A2.

## Global Constraints

- Reads only: no write, no network, no table created by `russiaTax.eurRateToday`.
- Spain and Russia are added only in «Все»; a side without data gives «нет данных», never a partial sum.
- `src/core` and `src/ui` stay free of host code; expected values in tests are literals.
- Text sizes stay on the scale `[11, 12, 13, 15, 20, 22, 27, 33]`.

## Review Focus

- No rate (a fresh Ledger, a history older than 14 days): «Все» says so, shows no sum, the two regions still work.
- A negative rouble sum (the credit card larger than the balance): the sign survives the conversion.
- A rate with a nominal other than 1: the sum follows `value` roubles for `nominal` euros.
- One region without accounts: the combined figure reads «нет данных», not the other region's sum.
- The switch after a change of the region and back: no stale row or figure of another mode.

---

### Task 1: `russiaTax.eurRateToday`

**Files:** modify `src/adapters/bb/russia-tax/cbr-history.ts` (`cbrLatestRate(db, today)`), `src/core/russia-tax/contract.ts`,
`src/adapters/bb/russia-tax/rpc.ts`, `src/adapters/bb/composition/irpf.ts`; test `tests/russia-tax/eur-rate-today.test.ts`.

**Produces:** `"russiaTax.eurRateToday": { input: {}, output: { today: date, rate: { setOn: date, value: string, nominal: int } | null } }`.

- [ ] Failing test through the plugin's RPC: empty history → `rate: null` and no history table created; a rate set on
  2026-12-09 with the history covered through 2026-12-09 and today 2026-12-10 → that rate with `setOn: "2026-12-09"`;
  the last rate 15 days old → `null`; a rate set before the covered span → `null`; `fetch` never called; the tables' rows unchanged.
- [ ] Implement; run; commit.

### Task 2: the combined model

**Files:** create `src/ui/overview/combined-model.ts`; modify `src/ui/overview/forecast-model.ts` (a narrower input type);
test `tests/ui-overview/combined-model.test.ts`.

**Produces:** `type EurRate = { setOn: string; value: string; nominal: number }`;
`combinedCash(spain: RegionCash, russia: RegionCash, rate: EurRate | null): RegionCash` (region `"ES"`, title «Все», currency EUR,
lines of both regions, envelopes `accounts`, `taxes`, `social`, `subscriptions`, `receivable`, `free` by the spec's rule);
`combinedForecast(spain: ForecastInput, russia: ForecastInput, rate: EurRate | null): ForecastInput`;
`rateLine(rate: EurRate | null): string`.

- [ ] Failing tests with the rate 100 ₽ for 1 €: accounts 24 824,00 € + 318 400,00 ₽ → 28 008,00 €; the note names both
  parts; a negative rouble sum; nominal 10; a side with `minor: null` → `null`; no rate → every envelope Russia has is
  `null` with the note «Нет курса ЦБ РФ.»; the forecast adds month ends, a `null` on a side stays `null`; the two lines of text.
- [ ] Implement; run; commit.

### Task 3: «Все» in the block, the adapter and the browser

**Files:** modify `src/ui/overview/summary.ts` (`SummaryRegion` with `"ALL"`, the `equivalent` line, `goals` as a list),
`src/ui/overview/summary.css`, `src/adapters/bb/app-shell/overview-summary.tsx`; tests `tests/ui-overview/summary.test.ts`,
`tests/ui-overview-summary/verify.mjs`.

- [ ] Failing element-tree test: three radios «Все», «Испания», «Россия»; the equivalent line shown only when given; two goals.
- [ ] Failing browser scenario: with a seeded rate «Все» is chosen at opening and shows the sums of the seed in euros
  (literals), the rate line, both regions' accounts in their currencies; the switch to «Испания» and «Россия» gives A1's
  figures; without a rate «Все» says so and shows «нет данных»; the keyboard; widths 1440, 1163, 390 in both themes.
- [ ] Implement; run; commit.

### Task 4: Verification

- [ ] Review Focus, each line, by a test or in the browser.
- [ ] One independent review of the branch; then the full run on the final build: `npm run check`, `npm run build`,
  manifests, all `tests/ui-*/verify.mjs` except `ui-theme`.
