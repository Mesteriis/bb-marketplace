// The owner's package as sections (the screen and the files read the same): the note that nothing is sent, the deadlines'
// notes, the document and its translation, the references, the checklist, the consequences, the final invoice's draft
// and the reviewer's verdicts.
import { reviewVerdictLabels } from "./contract.ts";
import type { PackageVerdict, StoredPackage } from "./package-run.ts";

export type PackageSection = { title: string; rows: { label?: string; value: string }[] };

export const shownDay = (day: string | null) => day ? day.split("-").reverse().join(".") : "не рассчитан";
export const packageNote = "Черновики для вас: Ledger ничего не отправляет и не подписывает. Оценка модели, не юридическое заключение — сверьте с договором.";
const itemTitles: Record<PackageVerdict["itemId"], string> = { document: "Документ", checklist: "Чек-лист", consequences: "Последствия" };

/** The owner's package, section by section (the order of the screen). */
export function packageSections(value: StoredPackage, verdicts: readonly PackageVerdict[]): PackageSection[] {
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
      value: `${row.who}; ${row.where}; ${row.form}; ${row.until ? `до ${shownDay(row.until)}` : "без срока"}${row.late ? " — позже последнего дня отправки!" : ""}` })) },
    { title: "Последствия", rows: body.consequences.length ? body.consequences.map(row => ({ ...row.clause ? { label: `Пункт ${row.clause}` } : {}, value: row.what }))
      : [{ value: "Не названы." }] },
    ...value.invoiceDraft ? [{ title: "Итоговый счёт", rows: [{ value: value.invoiceDraft.note }] }] : [],
    { title: "Проверяющий", rows: (["document", "checklist", "consequences"] as const).map(itemId => {
      const verdict = verdictOf(itemId);
      return { label: itemTitles[itemId], value: verdict ? `${reviewVerdictLabels[verdict.verdict]} — ${verdict.note}` : "вердикта нет" };
    }) },
  ];
}

