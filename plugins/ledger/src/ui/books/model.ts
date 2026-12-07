// What the «Книги» screen says of an entry (K2a): the document of the row, the section that opens it, the marks.
import type { BookEntry, BookPeriod } from "../../core/books/model.ts";
import { romanQuarter } from "../../core/spain-tax/text.ts";

const kinds: Record<string, string> = { sale: "Счёт", purchase: "Покупка", income: "Поступление", expense: "Расход", asset: "Амортизация", cost: "Расход вне IVA",
  compensation: "Возмещение", suplido: "Суплидо" };
const sections = { sale: "invoices", purchase: "expenses", expense: "expenses", income: "bank", asset: "irpf", cost: "personal", compensation: "expenses", suplido: "invoices" } as const;
/** The section's title as the menu names it: the row opens that section, not the document itself. */
export const sectionNames: Record<string, string> = { invoices: "Счета", expenses: "Расходы и компенсации", bank: "Банковская сверка", irpf: "IRPF", personal: "Личные финансы", spainTax: "Налоги Испании" };
export const periodTitle = (period: BookPeriod) => `${romanQuarter[period.quarter - 1]} квартал ${period.year}`;
const kindOf = (entry: BookEntry) => entry.document.slice(0, entry.document.indexOf(":"));

/** «Счёт DEAL/2026/1», «Поступление · Synthetic client payment». */
export function entryDocument(entry: BookEntry) {
  const kind = kinds[kindOf(entry)] ?? "Документ";
  return entry.number ? `${kind} ${entry.number}` : `${kind} · ${entry.title}`;
}

/** The section of Ledger where the source document is. */
export function entrySection(entry: BookEntry) {
  return sections[kindOf(entry) as keyof typeof sections] ?? "spainTax";
}

export function entryMarks(entry: BookEntry): string[] {
  const marks: string[] = [];
  if (entry.reverses !== null) marks.push(`Сторно записи № ${entry.reverses}`);
  if (entry.difference) marks.push(`По разнице к поданному периоду (ст. 70 RIVA)`);
  if (entry.outside) marks.push(`Вне книги: нет курса (${entry.currency})`);
  if (entry.held) marks.push("IVA ждёт записи подачи");
  if (entry.irpf?.withheldMinor && entry.irpf.withheldMinor !== "0") marks.push(`Удержание IRPF ${entry.irpf.retentionRate ? `${entry.irpf.retentionRate} %` : ""}`.trim());
  const vat = entry.vat;
  if (vat?.held303) marks.push("В 303 удержано до записи подачи");
  if (vat?.amends) marks.push(`Rectificativa за ${periodTitle(vat.amends)}`);
  if (vat?.form349) {
    const form = vat.form349;
    const how = form.complementary ? `complementaria ${periodTitle(form.complementary)} · ` : form.rectifies ? `rectificación ${periodTitle(form.rectifies)} · ` : "";
    marks.push(`349: ${how}${form.key} · ${form.country} ${form.vatNumber ?? "без NIF-IVA"} · ${periodTitle(form.period)}`);
  }
  return marks;
}
