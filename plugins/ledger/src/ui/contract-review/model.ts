// Words of the «Юридическая оценка» tab: the run's state as the owner reads it, and what the tab shows for it.
import type { ContractReviewView, RunStatus } from "../../core/contract-review/contract.ts";

export const disclaimer = "Оценка модели, не юридическое заключение. Решения принимает владелец; значимые договоры показывайте юристу.";
/** What leaves Ledger, said before the first run, in the settings and in the spec — one phrase (decision of review 3). */
export const modelSees = "Модель видит текст договора целиком: названия сторон, адреса, телефоны, номера документов. Ledger заменяет метками только банковские счета IBAN и адреса электронной почты.";
/** The same when the owner turned the hiding off. */
export const modelSeesAll = "Скрытие IBAN и почты выключено: модель видит текст договора целиком, включая банковские счета IBAN и адреса электронной почты.";
/** The settings' switch while its draft differs from what is saved: the plate of the tab says the saved state. */
export const afterSaving = (hides: boolean) => `После сохранения настроек: ${hides ? modelSees : modelSeesAll}`;
export const limitations = "Ограничения: сканы без текстового слоя не читаются; PDF в две колонки не проверен; договор длиннее 120\u00a0000 знаков не оценивается; IBAN с опечаткой (неверные контрольные цифры или длина) не распознаётся и не скрывается.";

export const statusLabels: Record<RunStatus, string> = {
  queued: "В очереди", assessing: "Идёт оценка", reviewing: "Проверяется", done: "Готово", failed: "Не удалось", expired: "Не удалось",
  no_text: "В файле нет текста", too_long: "Текст не поместился", model_unavailable: "Модель недоступна", not_configured: "Не настроено",
  unsupported: "Формат не поддерживается", not_accepted: "Не принята",
};

export type StatusLine = { label: string; tone: "info" | "warning" | "error"; text: string; working: boolean };

/** The state line of the tab: what is going on and what the owner can do about it. */
export function statusLine(view: ContractReviewView): StatusLine | null {
  const run = view.current;
  if (!run) return view.file ? { label: "Не оценивался", tone: "info", working: false, text: "Файл договора ещё не оценивался." }
    : { label: "Нет файла", tone: "info", working: false, text: "Приложите подписанный файл договора (PDF с текстом или DOCX) к версии: оценка поставится в очередь сама." };
  const label = statusLabels[run.status];
  switch (run.status) {
    case "queued": return { label, tone: "info", working: true, text: view.queuePosition && view.queuePosition > 1
      ? `Оценка ждёт очереди: перед ней ${view.queuePosition - 1}.` : "Оценка начнётся, как только освободится очередь." };
    case "assessing": return { label, tone: "info", working: true, text: "Модель читает договор. Это может занять несколько минут." };
    case "reviewing": return { label, tone: "info", working: true, text: "Оценка готова и передана независимому проверяющему." };
    case "done": return { label, tone: "info", working: false, text: run.reviewMissing ? "Готово, но проверка не состоялась: вердиктов проверяющего нет." : "Оценка и проверка готовы." };
    case "no_text": return { label, tone: "warning", working: false, text: "В файле нет текста: загрузите распознанную копию (PDF с текстовым слоем или DOCX)." };
    case "too_long": return { label, tone: "warning", working: false, text: run.notes.at(-1) ?? "Текст договора больше предела оценки." };
    case "model_unavailable": return { label, tone: "warning", working: false, text: run.notes.at(-1) ?? "Модель оценки недоступна." };
    case "not_configured": return { label, tone: "warning", working: false, text: "Выберите проект BB для тредов оценки в настройках оценки договоров (или радара)." };
    case "unsupported": return { label, tone: "warning", working: false, text: "Оценка читает PDF с текстовым слоем и DOCX." };
    case "not_accepted": {
      const why = run.notAcceptedReason === "empty" ? "модель прислала пустой ответ — ни одного условия, риска и пункта протокола"
        : "проверка цитат отклонила все её пункты";
      return { label, tone: "warning", working: false, text: view.assessment ? `Новая оценка не принята: ${why}. Показана прежняя версия.` : `Оценка не принята: ${why}.` };
    }
    default: return { label, tone: "error", working: false, text: run.notes.at(-1) ?? "Оценка не удалась." };
  }
}

/** Paragraphs of the plain-language summary. */
export const paragraphs = (text: string) => text.split(/\n\s*\n/u).map(part => part.trim()).filter(Boolean);
