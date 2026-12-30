// Миграция 0342 (К1, T1575; диапазон P6B 0340–0379, README §2.4): конвейер, его версии, заявка и карточки. Только новые
// таблицы: кампания и задача не меняются. Записанная версия конвейера не правится: идущая заявка читает свою.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 13 (миграция 0407). Строки замка и `released-migrations` вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PIPELINE_SCHEMA_VERSION = 14;

const AUDIT = "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL";
const REV = "rev INTEGER NOT NULL DEFAULT 1";
/** Номер изменения для `view.changes`. */
const SEQ = "seq INTEGER NOT NULL DEFAULT 0";
/** Ожидание владельца; все три колонки заданы вместе. */
const WAIT = "wait_reason TEXT, wait_params_json TEXT, wait_since INTEGER";
const WAIT_TOGETHER = "CHECK ((wait_reason IS NULL) = (wait_params_json IS NULL) AND (wait_reason IS NULL) = (wait_since IS NULL))";

const refuse = (name: string, event: string, when = ""): string =>
  `CREATE TRIGGER pipeline_version_${name} BEFORE ${event} ON pipeline_version ${when}BEGIN SELECT RAISE(ABORT, 'pipeline_version is append-only'); END`;

export const PIPELINE_MIGRATION: MigrationDef = {
  logical: "0342",
  version: PIPELINE_SCHEMA_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE pipeline (id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('active','archived')), head_version INTEGER NOT NULL CHECK (head_version >= 1), ${SEQ}, ${REV}, ${AUDIT})`,
    `CREATE TABLE pipeline_version (pipeline_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 1), body_json TEXT NOT NULL, ${AUDIT}, PRIMARY KEY (pipeline_id, version))`,
    refuse("no_update", "UPDATE"),
    refuse("no_delete", "DELETE"),
    // `INSERT OR REPLACE` не вызывает триггер DELETE.
    refuse("no_replace", "INSERT", "WHEN EXISTS (SELECT 1 FROM pipeline_version WHERE pipeline_id = NEW.pipeline_id AND version = NEW.version) "),
    // Идти может только заявка с закреплённой версией; из бэклога её можно лишь отменить.
    `CREATE TABLE pipeline_run (campaign_id TEXT NOT NULL PRIMARY KEY, pipeline_id TEXT NOT NULL, version INTEGER, branch TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('backlog','running','paused','waiting_owner','stopped','done')), stage_key TEXT, limits_json TEXT, author_json TEXT, started_at INTEGER, ${SEQ}, ended_at INTEGER, result TEXT CHECK (result IS NULL OR result IN ('merged','branch_kept')), deadline_at INTEGER, paused_at INTEGER, confirmed_stage_key TEXT, ${WAIT}, ${REV}, ${AUDIT}, CHECK (state IN ('backlog','stopped') OR version IS NOT NULL), ${WAIT_TOGETHER})`,
    `CREATE TABLE pipeline_card (task_id TEXT NOT NULL PRIMARY KEY, campaign_id TEXT NOT NULL, stage_key TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('work','verify','conflict','summary')), plan_key TEXT, role TEXT, label TEXT, what TEXT, commands_json TEXT, subject_task_id TEXT, step INTEGER, round INTEGER NOT NULL CHECK (round >= 1), merge_json TEXT, no INTEGER, returns INTEGER NOT NULL DEFAULT 0 CHECK (returns >= 0), return_cause_json TEXT, asked_round INTEGER, ${WAIT}, reminded_round INTEGER, relaunched_round INTEGER, head_branch TEXT, head_commit TEXT, plan_json TEXT, plan_round INTEGER, verdict TEXT CHECK (verdict IS NULL OR verdict IN ('pass','fail')), verdict_text TEXT, verdict_at INTEGER, ${REV}, ${AUDIT}, ${WAIT_TOGETHER})`,
    // Повтор шага после перезагрузки не заводит вторую такую же карточку.
    "CREATE UNIQUE INDEX pipeline_card_once ON pipeline_card (campaign_id, stage_key, kind, IFNULL(plan_key, ''), IFNULL(subject_task_id, ''), IFNULL(step, -1), round)",
    "CREATE UNIQUE INDEX pipeline_card_no ON pipeline_card (campaign_id, no) WHERE no IS NOT NULL",
    // Запуск команд по шагу и кругу карточки; без исхода — ещё идёт.
    `CREATE TABLE pipeline_check (task_id TEXT NOT NULL, step INTEGER NOT NULL, round INTEGER NOT NULL CHECK (round >= 1), run_id TEXT, commit_sha TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, outcome TEXT CHECK (outcome IS NULL OR outcome IN ('pass','fail')), ${REV}, ${AUDIT}, PRIMARY KEY (task_id, step, round), CHECK ((outcome IS NULL) = (finished_at IS NULL)))`,
    schemaVersionStatement(PIPELINE_SCHEMA_VERSION),
  ],
};
