import type { CommonKey } from "../../../core/i18n/keys/common.ts";

// Message syntax: {name} — parameter; {name|форма1|форма2|форма3} — plural form of the number parameter.
export const COMMON_RU: Record<CommonKey, string> = {
  "common.yes": "Да",
  "common.no": "Нет",
  "common.cancel": "Отмена",
  "common.save": "Сохранить",
  "common.close": "Закрыть",
  "common.copy": "Копировать",
  "common.retry": "Повторить",
  "common.loading": "Загрузка…",
  "common.empty": "Пусто",
  "common.unknown": "Неизвестно",
  "common.error": "Ошибка",
  "task.moved": "{count|Перемещена|Перемещено|Перемещено} {count} {count|задача|задачи|задач}",
};
