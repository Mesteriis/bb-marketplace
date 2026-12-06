// What the «Книги» screen says of an entry (K2a): the document of the row, the section that opens it, the marks.
import type { BookEntry, BookPeriod } from "../../core/books/model.ts";
import { romanQuarter } from "../../core/spain-tax/text.ts";

const kinds: Record<string, string> = { sale: "Счёт", purchase: "Покупка", income: "Поступление", expense: "Расход", asset: "Амортизация" };
const sections = { sale: "invoices", purchase: "expenses", expense: "expenses", income: "bank", asset: "irpf" } as const;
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
  if (entry.outside) marks.push(`Вне книги: нет курса (${entry.currency})`);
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
