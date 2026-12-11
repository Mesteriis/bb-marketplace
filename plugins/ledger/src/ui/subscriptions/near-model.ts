// «Подписки» beside another tab of «Финансы» (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): what the
// subscriptions take in the next thirty days, by country and sphere, as the screen's own block says it
// (`subscriptions.list`, `upcoming`). Each sum keeps its currency; what is in doubt stands apart.
import type { Forecast } from "../../core/subscriptions/forecast.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { regionTitles, subscriptionSphereLabels } from "./model.ts";

type Total = Forecast["totals"][number];
const place = (row: Total) => `${regionTitles[row.region]} · ${subscriptionSphereLabels[row.sphere]}`;

export function nearSubscriptions(forecast: Forecast): NearView {
  const until = `до ${formatDay(forecast.to)}`;
  const [first, ...others] = forecast.totals;
  if (!first) return { value: "—", tone: "neutral", note: `Списаний по подпискам ${until} не ожидается.`, rows: [] };
  return {
    value: amount(first.minor, first.currency), tone: "neutral", note: `До ${formatDay(forecast.to)} · ${place(first)} · списаний: ${first.count}`,
    rows: [...others.map(row => ({ label: `${place(row)} · списаний: ${row.count}`, value: amount(row.minor, row.currency) })),
      ...forecast.doubtful.map(row => ({ label: `Под вопросом · ${place(row)}`, value: amount(row.minor, row.currency) }))],
  };
}
