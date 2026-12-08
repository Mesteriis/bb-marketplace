// The words the zone shows above the composer, in one place. The owner reads Russian.
/** How long "Убрано · Вернуть" stays on screen. */
export const UNDO_MS = 5000;

export const ZONE_TEXT = {
  message: "Сообщение",
  waiting: "Ждут ответа",
  remove: "Убрать вопрос",
  removeItem: "Убрать",
  removed: "Убрано",
  undo: "Вернуть",
  notInDraft: "Ответ не попал в сообщение — выбрать снова",
  openPanel: "Открыть в правой панели",
  list: "Список",
  dismissed: "Отклонено",
  noteWithdrawn: "Агент отозвал этот вопрос",
  noteChanged: "Агент изменил этот вопрос",
  hideNote: "Скрыть заметку",
  feedEmpty: "Нет неотвеченных вопросов.",
  feedTitle: "Ждут ответа",
  answerInChat: "ответ в карточке в чате",
  backToFeed: "К ленте",
  groups: { question: "Вопросы", task: "Задачи", design: "Дизайн", answered: "Отвечено" },
} as const;
