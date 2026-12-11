// «Обзор», «Требует внимания»: what waits for the owner's decision — one row a source, only where there is something
// to do. The counts come from reads that exist; the card decides nothing itself.
type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export type AttentionId = "zenmoney" | "transfers" | "periods" | "dry" | "reviews" | "deadlines" | "radar";
export interface AttentionSource { id: AttentionId; data: Resource<number> }
export interface AttentionRow { id: AttentionId; title: string; detail: string; count: number | null; failed: boolean }

/** The card's own order: money first, then the periods, the contracts and the radar. */
export const attentionTexts: readonly [AttentionId, string, string][] = [
  ["zenmoney", "Вопросы ZenMoney", "Дубль, изменение или удаление операции, чей это счёт — нужен ответ"],
  ["transfers", "Переводы между своими счетами", "Предложены — подтвердить или отклонить"],
  ["periods", "Расхождения периодов", "Заморозки не сходятся с расчётом"],
  ["dry", "Строки сухого режима", "Что было бы отклонено в закрытых периодах"],
  ["reviews", "Оценки договоров", "Готовы и ещё не открыты"],
  ["deadlines", "Сроки комплектов", "Уведомления по договорам — к сроку"],
  ["radar", "Очередь радара", "Законы и возможности ждут решения"],
];

/** A source with something to do is a row; one that failed keeps its row without a count; one still loading waits. */
export function attentionRows(sources: readonly AttentionSource[]): { rows: AttentionRow[]; total: number; loading: boolean } {
  const rows = attentionTexts.flatMap(([id, title, detail]): AttentionRow[] => {
    const data = sources.find(source => source.id === id)?.data;
    if (!data || data.status === "loading") return [];
    if (data.status === "error") return [{ id, title, detail: `Не удалось прочитать: ${data.message}`, count: null, failed: true }];
    return data.value > 0 ? [{ id, title, detail, count: data.value, failed: false }] : [];
  });
  return { rows, total: rows.reduce((sum, row) => sum + (row.count ?? 0), 0), loading: sources.some(source => source.data.status === "loading") };
}

/** «1 задача», «3 задачи», «7 задач». */
export function tasksText(total: number) {
  const last = total % 10;
  const teen = total % 100 >= 11 && total % 100 <= 14;
  return `${total} ${!teen && last === 1 ? "задача" : !teen && last >= 2 && last <= 4 ? "задачи" : "задач"}`;
}
