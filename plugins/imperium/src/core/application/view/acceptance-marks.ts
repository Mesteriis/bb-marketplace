// Приёмка «без автоматической проверки» (D1184) видна по самой записи: принята, а запуска, на котором она стоит, нет. У
// задачи с обязательным критерием такая запись не пишется, поэтому отдельной колонки и миграции не нужно.

export const uncheckedSql = (acceptance: string): string =>
  `(${acceptance}.result = 'pass' AND NOT EXISTS (SELECT 1 FROM check_run_basis b WHERE b.subject_kind = 'acceptance' AND b.subject_id = ${acceptance}.id))`;
