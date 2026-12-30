// Миграция 0301 (P6A-01, владелец диапазона 0300–0339 — P6A; README §2.4): правила таблицы `agent_profile_revision` на
// уровне базы. Только триггеры: колонки, таблицы и строки выпущенной 0001 не меняются, поэтому группа `additive`
// (решение T1135). Черновик живёт в той же таблице со `state='draft'` и вычисленным `content_hash`.
//  - `state` — один из четырёх; `content_hash` — 64 знака hex (вставка и изменение); длина считается по байтам:
//    `length` текста обрывается на NUL.
//  - Строка `published` и `archived` неизменяема и не удаляется; разрешён только переход `published → archived`
//    (вместе с `updated_at`).
//  - `INSERT/UPDATE OR REPLACE` не вызывает триггер DELETE (рекурсивные триггеры выключены), поэтому замещение такой
//    строки по `id`, `(profile_id, rev_no)` или `rowid` отвергается до замены (как `event_no_replace` в 0001).
// `version` — ПОРЯДКОВЫЙ номер выпуска: текущий максимум (3) + 1. Регистрацию в индексе и migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const AGENT_PROFILE_REVISION_VERSION = 4;

const INVALID_NEW =
  "NEW.state NOT IN ('draft','validated','published','archived') OR typeof(NEW.content_hash) <> 'text' OR length(CAST(NEW.content_hash AS BLOB)) <> 64 OR NEW.content_hash GLOB '*[^0-9a-f]*'";
const SEALED = "state IN ('published','archived')";
const TAKES_PLACE = "(id = NEW.id OR (profile_id = NEW.profile_id AND rev_no = NEW.rev_no) OR rowid = NEW.rowid)";
const UNCHANGED = ["rowid", "id", "profile_id", "rev_no", "content_hash", "supersedes_rev", "body_json", "created_at", "created_by"]
  .map((column) => `NEW.${column} IS OLD.${column}`)
  .join(" AND ");

/** Имя без префикса, операция, условие отказа и сообщение. */
const RULES: readonly (readonly [string, "INSERT" | "UPDATE" | "DELETE", string, string])[] = [
  ["valid_insert", "INSERT", INVALID_NEW, "invalid profile revision state or content_hash"],
  ["valid_update", "UPDATE", INVALID_NEW, "invalid profile revision state or content_hash"],
  ["sealed_update", "UPDATE", `OLD.${SEALED} AND NOT (OLD.state = 'published' AND NEW.state = 'archived' AND ${UNCHANGED})`, "published profile revision is immutable"],
  ["sealed_delete", "DELETE", `OLD.${SEALED}`, "published profile revision is immutable"],
  ["sealed_replace", "INSERT", `EXISTS (SELECT 1 FROM agent_profile_revision WHERE ${SEALED} AND ${TAKES_PLACE})`, "published profile revision is immutable"],
  ["sealed_takeover", "UPDATE", `EXISTS (SELECT 1 FROM agent_profile_revision WHERE ${SEALED} AND rowid <> OLD.rowid AND ${TAKES_PLACE})`, "published profile revision is immutable"],
];
const triggerName = (rule: string): string => `agent_profile_revision_${rule}`;

/** Имена всех триггеров миграции: тесты порчи снимают их перед тем, как повредить строку в обход правил базы. */
export const AGENT_PROFILE_REVISION_TRIGGERS: readonly string[] = RULES.map(([rule]) => triggerName(rule));

export const AGENT_PROFILE_REVISION_MIGRATION: MigrationDef = {
  logical: "0301",
  version: AGENT_PROFILE_REVISION_VERSION,
  group: "additive",
  statements: [
    ...RULES.map(
      ([rule, event, when, message]) =>
        `CREATE TRIGGER ${triggerName(rule)} BEFORE ${event} ON agent_profile_revision WHEN ${when} BEGIN SELECT RAISE(ABORT, '${message}'); END`,
    ),
    schemaVersionStatement(AGENT_PROFILE_REVISION_VERSION),
  ],
};
