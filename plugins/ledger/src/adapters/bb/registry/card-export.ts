// «Реквизиты для договора и оплаты» as files for a counterparty: PDF (the invoices' printer, embedded DejaVu Sans, a row
// never split between pages; a character outside the font refused by name) and DOCX, in RU / EN / ES. Labels in the language, values as entered; the IRPF method and the
// social security regime stay out (card.ts). The file name: the language's code and the organisation's name without
// special characters.
import { cardFooter, cardSections, cardTitle, type CardBank, type CardLanguage, type CardRecord } from "../../../core/registry/card.ts";
import { layoutPdf } from "../billing/layout-pdf.ts";
import { requirePrintable } from "../billing/pdf.ts";
import { writeDocx } from "../export/docx.ts";

const fileTitles: Record<CardLanguage, string> = { ru: "rekvizity", en: "details", es: "datos" };

/** `<details>-<language>-<name>.<ext>`: letters and digits of any script, the rest a dash. */
export function cardFileName(record: CardRecord, language: CardLanguage, extension: "pdf" | "docx") {
  const name = (record.legalName ?? record.name).normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 80);
  return `${fileTitles[language]}-${language}-${name || record.id || "card"}.${extension}`;
}

/** `owned` — a business's linked accounts with their requisites, read from «Банковские счета» by the caller. */
export function cardFile(record: CardRecord, language: CardLanguage, format: "pdf" | "docx", day: string, owned?: readonly CardBank[]) {
  const sections = cardSections(record, language, { owned });
  const title = cardTitle(language);
  const footer = cardFooter(language, day);
  if (format === "docx") return { name: cardFileName(record, language, "docx"), contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes: writeDocx([{ style: "title", text: title },
      ...sections.flatMap(section => [{ style: "heading" as const, text: section.title },
        ...section.rows.map(([label, value]) => ({ style: "body" as const, text: `${label}: ${value}` }))]),
      { style: "body", text: footer }]) };
  // As the invoices: a character the font has not is refused by name before anything is laid out (review 1, finding 3).
  requirePrintable([title, footer, ...sections.flatMap(section => [section.title, ...section.rows.flat()])]);
  return { name: cardFileName(record, language, "pdf"), contentType: "application/pdf",
    bytes: layoutPdf({ language: language === "es" ? "es" : "en", footer: `${footer}   {page} / {pages}`, blocks: [
      { kind: "title", text: title },
      ...sections.map(section => ({ kind: "section" as const, title: section.title,
        rows: section.rows.map(([label, value]) => ({ label, value })) })),
    ] }) };
}
