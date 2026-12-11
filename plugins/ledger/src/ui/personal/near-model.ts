// «Личные финансы» beside another tab of «Финансы» (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): the month's
// difference of Spain with its income and expenses, Russia's difference apart. The sums are the month summary's own
// (`personal.summary`); countries and currencies are never added.
import type { MonthSummary } from "../../core/personal/summary.ts";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { regionLabels } from "./model.ts";

const tone = (minor: string) => minor.startsWith("-") ? "error" as const : "success" as const;

export function nearPersonal(summary: MonthSummary): NearView {
  const month = monthTitle(summary.month).toLowerCase();
  const [first, ...others] = summary.regions.filter(region => region.currencies.length > 0);
  if (!first) return { value: "—", tone: "neutral", note: `За ${month} операций нет.`, rows: [] };
  const [main, ...more] = first.currencies;
  const second = others[0]?.currencies[0];
  return {
    value: amount(main.netMinor, main.currency), tone: tone(main.netMinor), note: `Разница · ${month} · ${regionLabels[first.region]}`,
    rows: [{ label: "Доходы", value: amount(main.incomeMinor, main.currency) }, { label: "Расходы", value: amount(main.expensesMinor, main.currency) },
      ...more.map(row => ({ label: `Разница, ${row.currency}`, value: amount(row.netMinor, row.currency) })),
      // Nothing is dropped: what the second sum does not hold — a further currency, a further country — is a line named for it.
      ...others.flatMap((region, at) => region.currencies.slice(at === 0 ? 1 : 0).map(row =>
        ({ label: `Разница · ${regionLabels[region.region]}, ${row.currency}`, value: amount(row.netMinor, row.currency) })))],
    ...second ? { also: { note: `Разница · ${regionLabels[others[0].region]}`, value: amount(second.netMinor, second.currency), tone: tone(second.netMinor) } } : {},
  };
}
