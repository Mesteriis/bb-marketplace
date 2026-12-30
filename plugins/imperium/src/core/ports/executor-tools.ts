// Имена инструментов исполнителя, под которыми их видит агент: точек в имени инструмента хост не принимает. Источник один —
// регистрация и выдача (P3C-06) и тексты поручений (P3D-10) берут имена отсюда.
export const EXECUTOR_TOOLS = {
  "result.report": "imperium_result_report",
  "task.transition": "imperium_task_transition",
  // К5 (T1575): только треду, чьему назначению поручена проверка.
  "review.verify": "imperium_review_verify",
} as const;
