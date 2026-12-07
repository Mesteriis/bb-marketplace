// A quick action's package as files, with the identifiers already put back. The document to send (on the contract's
// language) as DOCX and PDF; the whole package for the owner (deadlines, the document and its translation, the references,
// the checklist, the consequences, the final invoice's draft, the reviewer's verdicts) as DOCX and PDF; all four in a ZIP.
// Ledger sends nothing and signs nothing: the files say so to the owner, the document to send carries no such note.
import { reviewVerdictLabels } from "../../../core/contract-review/contract.ts";
import { actionLabels } from "../../../core/contract-review/actions.ts";
import { groundLabels } from "../../../core/contract-review/lifecycle.ts";
import { packageFileName, packageTitle, type PackageVerdict, type StoredPackage } from "../../../core/contract-review/package-run.ts";
import { layoutPdf } from "../billing/layout-pdf.ts";
import { printable } from "../contract-review/export.ts";
import { writeDocx, type DocxParagraph } from "../export/docx.ts";
import { writeZip } from "../export/zip.ts";

export type PackageHeader = { reference: string; ownerName: string; counterpartyName: string };
type Section = { title: string; rows: { label?: string; value: string }[] };

const shown = (day: string | null) => day ? day.split("-").reverse().join(".") : "не рассчитан";
export const packageNote = "Черновики для вас: Ledger ничего не отправляет и не подписывает. Оценка модели, не юридическое заключение — сверьте с договором.";
const itemTitles: Record<PackageVerdict["itemId"], string> = { document: "Документ", checklist: "Чек-лист", consequences: "Последствия" };

/** The facts of the package: the contract, the action, the dates Ledger computed. */
function facts(header: PackageHeader, value: StoredPackage) {
  return [
    { label: "Договор", value: header.reference }, { label: "Стороны", value: `${header.ownerName}\n${header.counterpartyName}` },
    { label: "Действие", value: `${actionLabels[value.kind]}${value.form.ground ? ` · ${groundLabels[value.form.ground]}` : ""}` },
    { label: "Желаемая дата", value: shown(value.form.date) },
    { label: "Последний день отправки", value: shown(value.deadlines.lastSendDay) },
    { label: "Ближайшая допустимая дата", value: shown(value.deadlines.earliestDate) },
    { label: "Версия", value: String(value.version) },
  ];
}

/** The owner's package, section by section (the order of the screen). */
export function packageSections(value: StoredPackage, verdicts: readonly PackageVerdict[]): Section[] {
  const { body } = value;
  const verdictOf = (itemId: PackageVerdict["itemId"]) => verdicts.find(row => row.itemId === itemId);
  return [
    { title: "Важно", rows: [{ value: packageNote }, ...value.form.comment ? [{ label: "Ваш комментарий", value: value.form.comment }] : []] },
    ...value.deadlines.notes.length ? [{ title: "Сроки", rows: value.deadlines.notes.map(text => ({ value: text })) }] : [],
    { title: `Документ (${body.document.language})`, rows: [{ label: body.document.title, value: body.document.text }] },
    { title: "Перевод на русский", rows: [{ value: body.translationRu }] },
    { title: "Ссылки на пункты", rows: body.references.length ? body.references.map(row => ({ label: `Пункт ${row.clause}`, value: row.quote }))
      : [{ value: "Подтверждённых ссылок нет: сверьте документ с договором." }] },
    { title: "Чек-лист", rows: body.checklist.map((row, index) => ({ label: `${index + 1}. ${row.step}`,
      value: `${row.who}; ${row.where}; ${row.form}; ${row.until ? `до ${shown(row.until)}` : "без срока"}${row.late ? " — позже последнего дня отправки!" : ""}` })) },
    { title: "Последствия", rows: body.consequences.length ? body.consequences.map(row => ({ ...row.clause ? { label: `Пункт ${row.clause}` } : {}, value: row.what }))
      : [{ value: "Не названы." }] },
    ...value.invoiceDraft ? [{ title: "Итоговый счёт", rows: [{ value: value.invoiceDraft.note }] }] : [],
    { title: "Проверяющий", rows: (["document", "checklist", "consequences"] as const).map(itemId => {
      const verdict = verdictOf(itemId);
      return { label: itemTitles[itemId], value: verdict ? `${reviewVerdictLabels[verdict.verdict]} — ${verdict.note}` : "вердикта нет" };
    }) },
  ];
}

/** The document to send: its title and text only. */
export function documentDocx(value: StoredPackage): Buffer {
  return writeDocx([{ style: "title", text: value.body.document.title }, { style: "body", text: value.body.document.text }]);
}
export function documentPdf(value: StoredPackage): Buffer {
  return layoutPdf({ language: "es", footer: "{page} / {pages}", blocks: [
    { kind: "title", text: printable(value.body.document.title) },
    { kind: "section", title: "", rows: [{ value: printable(value.body.document.text) }] },
  ] });
}

export function packageDocx(header: PackageHeader, value: StoredPackage, verdicts: readonly PackageVerdict[]): Buffer {
  const paragraphs: DocxParagraph[] = [{ style: "title", text: packageTitle(value.kind) },
    ...facts(header, value).map(row => ({ style: "body" as const, text: `${row.label}: ${row.value.replace(/\n/gu, "; ")}` })),
    ...packageSections(value, verdicts).flatMap(section => [{ style: "heading" as const, text: section.title },
      ...section.rows.map(row => ({ style: "body" as const, text: row.label ? `${row.label}\n${row.value}` : row.value }))])];
  return writeDocx(paragraphs);
}
export function packagePdf(header: PackageHeader, value: StoredPackage, verdicts: readonly PackageVerdict[]): Buffer {
  return layoutPdf({ language: "es", footer: "стр. {page} из {pages}", blocks: [
    { kind: "title", text: printable(packageTitle(value.kind)) },
    { kind: "facts", rows: facts(header, value).map(row => ({ label: printable(row.label), value: printable(row.value) })) },
    ...packageSections(value, verdicts).map(section => ({ kind: "section" as const, title: printable(section.title),
      rows: section.rows.map(row => ({ ...row.label ? { label: printable(row.label) } : {}, value: printable(row.value) })) })),
  ] });
}

/** The package's files by format: the document (DOCX, PDF) or all four in a ZIP. */
export function packageFile(header: PackageHeader, value: StoredPackage, verdicts: readonly PackageVerdict[], format: "docx" | "pdf" | "zip") {
  const name = (extension: string) => packageFileName(value.kind, value.contractId, value.version, extension);
  if (format === "docx") return { name: name("docx"), contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: documentDocx(value) };
  if (format === "pdf") return { name: name("pdf"), contentType: "application/pdf", bytes: documentPdf(value) };
  return { name: name("zip"), contentType: "application/zip", bytes: writeZip([
    { path: `document-${value.body.document.language}.docx`, bytes: documentDocx(value) },
    { path: `document-${value.body.document.language}.pdf`, bytes: documentPdf(value) },
    { path: "package-ru.docx", bytes: packageDocx(header, value, verdicts) },
    { path: "package-ru.pdf", bytes: packagePdf(header, value, verdicts) },
  ]) };
}
