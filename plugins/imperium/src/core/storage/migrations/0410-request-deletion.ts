// Проверки сохраняют неизменность, пока не идёт транзакция удаления заявки. Цепочка событий защищена прежними триггерами.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const REQUEST_ERASURE_KEY = "request:erase-in-progress";

const ROWID_GUARDS = ["criterion_check", "criterion_command", "check_run", "check_result", "check_command_output", "check_run_basis"] as const;
const OWNED = ["task_estimate", ...ROWID_GUARDS] as const;

export const REQUEST_DELETION_MIGRATION: MigrationDef = {
  logical: "0410",
  version: 20,
  group: "additive",
  statements: [
    ...OWNED.flatMap(table => [
      `DROP TRIGGER ${table}_no_delete`,
      `CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
        WHEN NOT EXISTS (SELECT 1 FROM meta m, json_each(m.value, '$.${table}') permit
          WHERE m.key='${REQUEST_ERASURE_KEY}' AND permit.value=OLD.rowid)
        BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END`,
    ]),
    ...ROWID_GUARDS.map(table => `CREATE TRIGGER ${table}_no_replace_rowid BEFORE INSERT ON ${table}
      WHEN EXISTS (SELECT 1 FROM ${table} WHERE rowid=NEW.rowid)
      BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END`),
    schemaVersionStatement(20),
  ],
};
