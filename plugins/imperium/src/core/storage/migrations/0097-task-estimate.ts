// Миграция 0097 (P3B-07; диапазон 0097–0099, README §2.4): версии оценки задачи (data-schema «Прогноз времени», ADR-0015 §2.1).
// Только новая таблица и триггеры, поэтому группа `additive`. Колонки аудита — последними (data-schema, «Соглашения»).
// Таблица только пополняется: изменение, удаление и замещение строки отвергаются базой (`INSERT OR REPLACE` триггер удаления
// не вызывает, поэтому замещение запрещено отдельным триггером, как `event_no_replace` в 0001).
// `version` — ПОРЯДКОВЫЙ номер выпуска: текущий максимум (4) + 1. Регистрацию в индексе и migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const TASK_ESTIMATE_VERSION = 5;

const sealed = (name: string, event: "INSERT" | "UPDATE" | "DELETE", when?: string): string =>
  `CREATE TRIGGER task_estimate_${name} BEFORE ${event} ON task_estimate${when === undefined ? "" : ` WHEN ${when}`} BEGIN SELECT RAISE(ABORT, 'task_estimate is append-only'); END`;

export const TASK_ESTIMATE_MIGRATION: MigrationDef = {
  logical: "0097",
  version: TASK_ESTIMATE_VERSION,
  group: "additive",
  statements: [
    "CREATE TABLE task_estimate (task_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK (rev >= 1), min_s INTEGER NOT NULL, likely_s INTEGER NOT NULL, max_s INTEGER NOT NULL, given_by_kind TEXT NOT NULL CHECK (given_by_kind IN ('owner','executor')), given_by_actor TEXT NOT NULL, given_at INTEGER NOT NULL, received_at INTEGER NOT NULL, plan_rev INTEGER NOT NULL, attempt_id TEXT NULL, work_type TEXT NULL, stages_json TEXT NOT NULL, hard_bounds INTEGER NOT NULL CHECK (hard_bounds IN (0,1)), note TEXT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL, PRIMARY KEY (task_id, rev), CHECK (min_s >= 1 AND min_s <= likely_s AND likely_s <= max_s AND max_s <= 31536000))",
    sealed("no_update", "UPDATE"),
    sealed("no_delete", "DELETE"),
    sealed("no_replace", "INSERT", "EXISTS (SELECT 1 FROM task_estimate WHERE (task_id = NEW.task_id AND rev = NEW.rev) OR rowid = NEW.rowid)"),
    schemaVersionStatement(TASK_ESTIMATE_VERSION),
  ],
};
