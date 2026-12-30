export const SPECIALIST_ROLE = {
  id: "imperium-assassinorum",
  name: "Официо Ассасинорум",
  department: "assassinorum",
  permissions: ["task.view", "workspace.write", "command.run", "result.report", "task.update", "review.request"],
} as const;
export const SPECIALIST_KIND = "assassin_specialist";
export const SPECIALIST_DUTIES = [
  "Воспроизведи сбой, локализуй причину, проверь наименьшую правку и назови оставшиеся сомнения.",
  "На эту работу дан один заход. Без воспроизведения не заявляй об исправлении. Критерии, область записи и бюджет не расширяй.",
] as const;

const FAILURE: Readonly<Record<string, string>> = {
  commands: "Команды проверки не прошли",
  quality: "Проверка качества не прошла",
  verdict: "Проверяющий вернул работу",
  merge_conflict: "Конфликт слияния",
  commit: "Не удалось зафиксировать работу",
  report: "Исполнитель сообщил об отказе",
  tester_scope: "Изменены прежние тесты или настройки проверки",
};

export const specialistCauseLabel = (cause: string): string => FAILURE[cause] ?? cause;
