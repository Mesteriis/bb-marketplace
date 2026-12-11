// «Налоги Испании» beside another tab of «Налоги» (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): the current
// quarter's result of the 303 as the screen says it (`spainTax.quarter`), the two sums behind it, the state of the
// quarter's data and the deadline.
import type { VatQuarterView } from "../../core/spain-tax/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { resultText } from "./model.ts";

export function nearSpainTax(view: VatQuarterView): NearView {
  const box = (code: string) => view.boxes.find(row => row.box === code)?.minor ?? "0";
  const result = resultText(view);
  return {
    value: result.value, tone: result.tone === "success" ? "success" : "neutral", note: `Результат 303 · ${view.quarter} квартал ${view.year} · ${result.note}`,
    rows: [{ label: "Начислено (27)", value: amount(box("27"), "EUR") }, { label: "К вычету (45)", value: amount(box("45"), "EUR") },
      { label: "Данные квартала", value: view.complete ? "полные" : "неполные" },
      ...view.dueOn ? [{ label: "Срок", value: formatDay(view.dueOn) }] : []],
  };
}
