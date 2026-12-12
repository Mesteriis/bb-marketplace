// «С прошлого визита» (docs/specs/2026-12-13-ui-since-visit-design.md): the card's rows from the changes the core
// counted (`core/visits`). The screen subtracts nothing itself: the differences come with the changes.
import type { VisitChange } from "../../core/visits/contract.ts";
import { amount } from "../kit/money.ts";
import { attentionTexts, type AttentionId } from "../overview/attention-model.ts";

/** Where a row leads: a section of the figure, or a source of «Требует внимания» (opened as its row there). */
export type VisitTarget = "cashflow" | "accounts" | "forecast" | "personal" | AttentionId;
export interface VisitRow { key: string; label: string; value: string; note: string; tone: "up" | "down" | "neutral"; target: VisitTarget }

const figures = { free: ["Свободно", "cashflow"], accounts: ["На счетах", "accounts"], forecast: ["Прогноз на квартал", "forecast"] } as const;
const regions = { ES: "Испания", RU: "Россия" } as const;
const signed = (delta: number) => `${delta > 0 ? "+" : "−"}${String(Math.abs(delta))}`;

export function visitRows(changes: readonly VisitChange[]): VisitRow[] {
  return changes.map((change): VisitRow => {
    if (change.kind === "figure") {
      const [name, region] = change.id.split(":") as [keyof typeof figures, keyof typeof regions];
      const down = change.deltaMinor.startsWith("-");
      return { key: change.id, label: `${figures[name][0]} · ${regions[region]}`, tone: down ? "down" : "up", target: figures[name][1],
        value: `${down ? "−" : "+"}${amount(change.deltaMinor.replace(/^-/u, ""), change.currency)}`,
        note: `было ${amount(change.beforeMinor, change.currency)}, стало ${amount(change.afterMinor, change.currency)}` };
    }
    if (change.id === "operations") {
      return { key: "operations", label: change.delta > 0 ? "Новые операции" : "Операции по счетам", value: signed(change.delta), note: `всего ${String(change.after)}`, tone: "neutral", target: "personal" };
    }
    const id = change.id;
    return { key: id, label: attentionTexts.find(row => row[0] === id)?.[1] ?? id, value: signed(change.delta), note: `было ${String(change.before)}, стало ${String(change.after)}`, tone: "neutral", target: id };
  });
}
