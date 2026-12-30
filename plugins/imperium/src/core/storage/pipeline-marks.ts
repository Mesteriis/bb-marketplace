// К8 (T1575, contract.md «Живое обновление»): номер изменения заявки ставит сама база на любую запись того, что видно в
// окне, — забыть его в команде, инструменте, такте или сверке треда нельзя. Триггеры временные: это поведение соединения,
// а не схема данных, они ставятся при каждом запуске из нынешнего кода и миграции не требуют.
import type { SqlPort } from "./sql-port.ts";

/** Номера конвейеров и заявок общие и растут: тот же счёт, что у их хранилища. */
const NEXT = "(SELECT COALESCE(MAX(seq), 0) + 1 FROM (SELECT seq FROM pipeline UNION ALL SELECT seq FROM pipeline_run))";

const ofTask = (task: string): string => `SELECT campaign_id FROM pipeline_card WHERE task_id = ${task}`;

/** Ссылки журнала на задачи карточек; испорченный список ссылок запись журнала не должна ронять. */
const OF_EVENT = `SELECT c.campaign_id FROM json_each(CASE WHEN json_valid(NEW.entity_refs_json) THEN NEW.entity_refs_json ELSE '[]' END) ref
  JOIN pipeline_card c ON c.task_id = json_extract(ref.value, '$.id') WHERE json_extract(ref.value, '$.type') = 'task'`;

/** Что меняет вид заявки: таблица, операции и запрос заявок, которых касается строка. */
const WATCHED: readonly (readonly [table: string, operations: readonly string[], runs: string])[] = [
  ["task", ["INSERT", "UPDATE"], ofTask("NEW.id")],
  ["execution_attempt", ["INSERT", "UPDATE"], ofTask("NEW.task_id")],
  ["remote_dispatch", ["INSERT", "UPDATE"], "SELECT c.campaign_id FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id WHERE a.id = NEW.attempt_id"],
  ["acceptance", ["INSERT", "UPDATE"], ofTask("NEW.task_id")],
  ["task_dependency", ["INSERT", "UPDATE"], ofTask("NEW.task_id")],
  ["task_dependency", ["DELETE"], ofTask("OLD.task_id")],
  ["event", ["INSERT"], OF_EVENT],
  ["campaign", ["UPDATE"], "NEW.id"],
  ["pipeline_card", ["INSERT", "UPDATE"], "NEW.campaign_id"],
  ["pipeline_card", ["DELETE"], "OLD.campaign_id"],
  ["pipeline_check", ["INSERT", "UPDATE"], ofTask("NEW.task_id")],
];

const trigger = (name: string, event: string, body: string): readonly string[] => [
  `DROP TRIGGER IF EXISTS temp.${name}`,
  `CREATE TEMP TRIGGER ${name} AFTER ${event} BEGIN ${body}; END`,
];

/**
 * Названия, видимые в заявке и конвейере, живут в чужих таблицах. Переименование редкое: заявки проекта помечаются
 * точно, а роль — все заявки и конвейеры, без разбора версий.
 */
const RENAMED: readonly string[] = [
  ...trigger("mark_project_name", "UPDATE OF name ON project WHEN NEW.name IS NOT OLD.name",
    `UPDATE pipeline_run SET seq = ${NEXT} WHERE campaign_id IN (SELECT id FROM campaign WHERE project_id = NEW.id)`),
  ...trigger("mark_role_name", "UPDATE OF name ON agent_role WHEN NEW.name IS NOT OLD.name",
    `UPDATE pipeline_run SET seq = ${NEXT}; UPDATE pipeline SET seq = ${NEXT}`),
];

const STATEMENTS: readonly string[] = [
  ...WATCHED.flatMap(([table, operations, runs]) => operations.flatMap((operation) => trigger(
    `mark_${table}_${operation.toLowerCase()}`, `${operation} ON ${table}`,
    `UPDATE pipeline_run SET seq = ${NEXT} WHERE campaign_id IN (${runs.startsWith("SELECT") ? runs : `SELECT ${runs}`})`,
  ))),
  // Прямая запись заявки либо конвейера, не назвавшая номер: хранилище называет его само, и тогда триггер молчит.
  ...trigger("mark_pipeline_run_update", "UPDATE ON pipeline_run WHEN NEW.seq = OLD.seq", `UPDATE pipeline_run SET seq = ${NEXT} WHERE campaign_id = NEW.campaign_id`),
  ...trigger("mark_pipeline_update", "UPDATE ON pipeline WHEN NEW.seq = OLD.seq", `UPDATE pipeline SET seq = ${NEXT} WHERE id = NEW.id`),
  ...RENAMED,
];

/** До миграции конвейеров (безопасный режим на прежней схеме) помечать нечего. */
export function installPipelineMarks(port: Pick<SqlPort, "get" | "run">): void {
  if (port.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'pipeline_run'") === undefined) return;
  for (const statement of STATEMENTS) port.run(statement);
}
