// «Налоги Испании» beside another tab of «Налоги» (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): the current
// quarter's result of the 303 as the screen says it (`spainTax.quarter`), the two sums behind it, the state of the
// quarter's data and the deadline.
import type { VatQuarterView } from "../../core/spain-tax/contract.ts";
import { formatDay } from "../kit/dates.ts";
import type { NearView } from "../shell/near.ts";
import { boxValue, resultText } from "./model.ts";

export function nearSpainTax(view: VatQuarterView): NearView {
  // A casilla the quarter does not hold is not written as a zero.
  const box = (code: string, label: string) => view.boxes.filter(row => row.box === code).map(row => ({ label, value: boxValue(row) }));
  const result = resultText(view);
  return {
    value: result.value, tone: result.tone === "success" ? "success" : "neutral", note: `Результат 303 · ${view.quarter} квартал ${view.year} · ${result.note}`,
    rows: [...box("27", "Начислено (27)"), ...box("45", "К вычету (45)"),
      { label: "Данные квартала", value: view.complete ? "полные" : "неполные" },
      ...view.dueOn ? [{ label: "Срок", value: formatDay(view.dueOn) }] : []],
  };
}
