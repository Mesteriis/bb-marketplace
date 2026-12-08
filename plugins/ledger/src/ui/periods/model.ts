// What the «Периоды» screen says (K3a): a state's name, a month's name, the section that opens a document of a change.
import type { PeriodState } from "../../core/periods/contract.ts";

export const stateNames: Record<PeriodState, string> = { open: "Открыт", closed: "Закрыт владельцем", filed: "Подан", closed_year: "Закрыт годом" };
const monthNames = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
export const monthName = (month: string) => `${monthNames[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const sections = { sale: "invoices", purchase: "expenses", income: "bank", fee: "bank", cost: "personal", compensation: "expenses", advance: "bank", asset: "irpf" } as const;
/** The section of Ledger where the document of a change is: a sale — «Счета», a purchase — «Расходы», others — «Налоги Испании»;
 *  a bare id (a deduction row of 130) — «IRPF». */
export function documentSection(document: string) {
  const kind = document.includes(":") ? document.slice(0, document.indexOf(":")) : "";
  return kind ? sections[kind as keyof typeof sections] ?? "spainTax" : "irpf";
}
