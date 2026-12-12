// The 12-month forecast over the budget, the goals, the balances and the tax deadlines; Spain and Russia apart. A
// scenario is counted beside the base and never saved; reads write nothing.
import type { CashBalance } from "../../../core/cashflow/balances.ts";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import { mandatoryMonth, type MandatoryMonth } from "../../../core/budget/mandatory.ts";
import { regionLines, mainCurrency } from "../../../core/cashflow/balances.ts";
import { forecastMonthList, forecastMonths, type ExpectedReceipt, type PayslipFigure } from "../../../core/forecast/build.ts";
import type { ForecastCardView, ForecastView } from "../../../core/forecast/contract.ts";
import { forecastRegion, type ForecastScenario, type GoalPlan } from "../../../core/forecast/forecast.ts";
import type { GoalView } from "../../../core/goals/progress.ts";
import type { Region } from "../../../core/personal/summary.ts";
import type { Budget } from "../budget/service.ts";
import type { BudgetTaxes } from "../budget/taxes.ts";

export type ForecastDeps = {
  today(): string;
  /** The data's version (`dataVersion`): the forecast is counted once per version and day. */
  version(): string;
  budget: Pick<Budget, "plan">;
  goals: { active(): Promise<GoalView[]> };
  /** The views and the one source of their balances (`accounts/current.ts`): never the stored statement rows. */
  accounts: { views(): AccountView[]; currentBalances(): CashBalance[] };
  taxes?: ((month: string) => Promise<BudgetTaxes>) & { ready?(month: string): Promise<BudgetTaxes> | null };
  invoices(): ExpectedReceipt[];
  /** «Взаиморасчёты не сверены…» while the register waits for the owner's correction. */
  settlementWarning?(): string | null;
  payslips(): Promise<PayslipFigure[]>;
  /** Expected credits of exchange deals not yet closed (small slice 18): the month's exchange where there are any. */
  exchangeExpected?(): { region: "ES" | "RU"; month: string; minor: string; currency: string; account: string }[];
  /** Credits that closed an expected credit of a deal of an earlier month (keys `JSON.stringify([account, id])`). */
  exchangeClosedLater?(): ReadonlySet<string>;
};

const regions = ["ES", "RU"] as const;

export function createForecast(deps: ForecastDeps) {
  /** Everything both regions build on; `wait: false` — the tax deadlines only when already counted (the overview card). */
  async function gather(wait: boolean) {
    const months = forecastMonthList(deps.today());
    const notes = new Set<string>();
    let taxesCounted = true;
    let past: BudgetTaxes["past"];
    // The tax deadlines and the budget's facts share one labelling pass per data version: asked together, not one after
    // the other.
    const taxesRead = Promise.all(months.map(async month => {
      if (!deps.taxes) return [];
      let value: BudgetTaxes;
      if (!wait) {
        const ready = deps.taxes.ready?.(month) ?? null;
        if (!ready) {
          taxesCounted = false;
          return [];
        }
        value = await ready;
      } else {
        value = await deps.taxes(month);
        for (const note of value.notes) notes.add(note);
      }
      past ??= value.past;
      return value.rows;
    }));
    const [plan, taxes, payslips] = await Promise.all([deps.budget.plan(), taxesRead, deps.payslips()]);
    const { today } = plan;
    const mandatory: MandatoryMonth[] = months.map((month, index) =>
      mandatoryMonth({ month, today, categories: plan.categories, recurring: plan.payments, taxes: taxes[index], credits: plan.credits }));
    const goals = await deps.goals.active();
    const views = deps.accounts.views();
    const money = regionLines(views.map(view => ({ id: view.id, title: accountTitle(view), country: view.country, kind: view.kind, purpose: view.purpose,
      currencies: view.currencies, closedOn: view.closedOn, archived: view.archived })), deps.accounts.currentBalances(), today);
    return { plan, months, mandatory, goals, money, notes, taxesCounted, past, payslips };
  }

  function regionInput(region: Region, data: Awaited<ReturnType<typeof gather>>) {
    const { plan, months, mandatory, goals, money } = data;
    const currency = mainCurrency[region];
    const total = money[region].totals.find(row => row.currency === currency);
    const known = money[region].lines.some(line => line.currency === currency && line.minor !== null);
    const own = goals.filter(row => row.region === region);
    const saved = own.reduce((sum, row) => sum + BigInt(row.savedMinor ?? "0"), 0n);
    const opening = known && total ? {
      minor: (BigInt(total.minor) - saved).toString(),
      lines: [{ label: total.partial ? "На счетах (не по всем счетам есть выписка)" : "На счетах", minor: total.minor },
        ...saved ? [{ label: "Накоплено в целях", minor: (-saved).toString() }] : []],
    } : { minor: null, lines: [] };
    const inputs = forecastMonths({ today: plan.today, region, operations: plan.operations, categories: plan.categories, mandatoryRefs: plan.refs,
      waitingRefs: plan.waitingRefs, limits: plan.limits, mandatory: new Map(months.map((month, index) => [month, mandatory[index][region]])),
      receipts: region === "ES" ? deps.invoices() : [], payslips: region === "RU" ? data.payslips : [],
      ...region === "ES" && data.past ? { pastTaxes: data.past } : {},
      // The region's own currency only, as every exchange line of the forecast.
      exchangeExpected: (deps.exchangeExpected?.() ?? []).filter(row => row.region === region && row.currency === (region === "ES" ? "EUR" : "RUB")),
      exchangeClosedLater: deps.exchangeClosedLater?.() });
    const plans: GoalPlan[] = own.filter(row => row.state !== "reached" && row.contribution && row.contribution.minor !== "0")
      .map(row => ({ id: row.id, title: row.title, minor: row.contribution!.minor, lastMonth: row.deadline ? row.deadline.slice(0, 7) : null,
        leftMinor: row.leftMinor, savedMinor: row.savedMinor }));
    // Goals without a contribution still hold their saved money for the cushion check.
    const idle = own.filter(row => !plans.some(item => item.id === row.id))
      .map(row => ({ id: row.id, title: row.title, minor: "0", lastMonth: null, leftMinor: "0", savedMinor: row.savedMinor }));
    const cushion = own.find(row => row.kind === "cushion")?.targetMinor ?? null;
    return { region, opening, months: inputs, goals: [...plans, ...idle], cushionMinor: cushion };
  }

  /** What a read builds on: the gathered data, each region's input and its forecast without a scenario. */
  function count(data: Awaited<ReturnType<typeof gather>>) {
    const inputs = { ES: regionInput("ES", data), RU: regionInput("RU", data) };
    return { data, inputs, base: { ES: forecastRegion(inputs.ES), RU: forecastRegion(inputs.RU) } };
  }
  type Counted = ReturnType<typeof count>;
  type Kept = { stamp: string; value: Promise<Counted> };
  // Counted once per data version and day, as the cashflow is (`cashflowState`): «Обзор» reads the card and the forecast
  // page the view from the same count, and requests that come meanwhile wait for it. `full` waited for the tax
  // deadlines; `quick` is the card's own count, kept only once the deadlines were counted without waiting.
  const kept: { full?: Kept; quick?: Kept } = {};
  const stamp = () => `${deps.version()}:${deps.today()}`;
  function keep(slot: "full" | "quick", now: string, value: Promise<Counted>) {
    const entry = { stamp: now, value };
    kept[slot] = entry;
    const drop = () => { if (kept[slot] === entry) kept[slot] = undefined; };
    // Valid for the version it started on only; a failed count is not kept.
    value.then(counted => { if (slot === "quick" && !counted.data.taxesCounted) drop(); }, drop);
    return value;
  }
  function full() {
    const now = stamp();
    return kept.full?.stamp === now ? kept.full.value : keep("full", now, gather(true).then(count));
  }
  function quick(): Promise<Counted> {
    const now = stamp();
    const own = () => kept.quick?.stamp === now ? kept.quick.value : keep("quick", now, gather(false).then(count));
    // The page's count when there is one; if it fails (the tax deadlines cannot be counted) the card still answers
    // without waiting for them, as it always did.
    return kept.full?.stamp === now ? kept.full.value.catch(own) : own();
  }

  return {
    async view(scenario?: ForecastScenario): Promise<ForecastView> {
      const { data, inputs, base } = await full();
      const pair = (region: Region) => {
        const touched = scenario && (scenario.region === region || (scenario.exchange?.[region] ?? null) !== null);
        return { base: base[region], scenario: touched ? forecastRegion(inputs[region], scenario) : null };
      };
      const notes = [...data.notes];
      const unsettled = deps.settlementWarning?.();
      if (unsettled) notes.push(unsettled);
      for (const region of regions) {
        if (!data.money[region].lines.some(line => line.currency === mainCurrency[region] && line.minor !== null)) {
          notes.push(`${region === "ES" ? "Испания" : "Россия"}: нет данных об остатках — остатки месяцев не считаются.`);
        }
      }
      return { today: data.plan.today, months: data.months, ES: pair("ES"), RU: pair("RU"), notes,
        goals: data.goals.filter(row => row.state !== "reached").map(row => ({ id: row.id, title: row.title, region: row.region })) };
    },

    /** «Обзор»: the nearest goal and the first dip by region; the tax deadlines only when already counted. */
    async card(): Promise<ForecastCardView> {
      const { data, base } = await quick();
      const region = (name: Region) => {
        const own = data.goals.filter(row => row.region === name && row.state !== "reached")
          .sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999") || a.title.localeCompare(b.title, "ru"));
        const goal = own[0] ?? null;
        return { currency: mainCurrency[name], firstDip: base[name].firstDip,
          goal: goal && { title: goal.title, savedMinor: goal.savedMinor, targetMinor: goal.targetMinor, deadline: goal.deadline, state: goal.state } };
      };
      return { taxes: data.taxesCounted || !deps.taxes, ES: region("ES"), RU: region("RU") };
    },
  };
}

export type Forecast = ReturnType<typeof createForecast>;
