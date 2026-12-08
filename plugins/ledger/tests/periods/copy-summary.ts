// K3a: the owner's probe summary of periods.view — how many years, quarters and months are in each state and what
// changed after a freeze (counted, with the first lines in the order of the answer: year, its quarters, their months).
import type { PeriodsView } from "../../src/core/periods/contract.ts";

const roman = ["I", "II", "III", "IV"];
const count = (states: readonly string[]) => states.reduce<Record<string, number>>((acc, state) => ({ ...acc, [state]: (acc[state] ?? 0) + 1 }), {});

export function summarizePeriods(view: PeriodsView, firstLines = 10) {
  const quarters = view.years.flatMap(year => year.quarters.map(quarter => ({ year: year.year, ...quarter })));
  const months = quarters.flatMap(quarter => quarter.months);
  const changed = view.years.flatMap(year => [
    ...year.changed.map(item => `${year.year}: ${item.text}`),
    ...year.quarters.flatMap(quarter => [
      ...quarter.changed.map(item => `${year.year} ${roman[quarter.quarter - 1]}: ${item.text}`),
      ...quarter.months.flatMap(month => month.changed.map(item => `${month.month}: ${item.text}`)),
    ]),
  ]);
  return {
    today: view.today,
    years: count(view.years.map(year => year.state)),
    quarters: count(quarters.map(quarter => quarter.state)),
    months: count(months.map(month => month.state)),
    changed: { count: changed.length, first: changed.slice(0, firstLines) },
  };
}
