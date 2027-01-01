// Восстанавливаем строки на том же подключении BB. Схему берём только из рабочей базы.
import { pipelineRunsPort } from "../../core/orchestration/pipeline/run-port.ts";
import type { BackupDeps } from "../../core/storage/backup/types.ts";
import { backupFail, backupOk, type BackupResult } from "../../core/storage/backup/types.ts";
import { verifyBackup } from "../../core/storage/backup/verify.ts";
import { verifyJournal } from "../../core/storage/journal.ts";
import { installPipelineMarks } from "../../core/storage/pipeline-marks.ts";
import type { SqlPort, SqlReader } from "../../core/storage/sql-port.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";

interface DbObject { readonly type: string; readonly name: string; readonly sql: string | null }
const nameOf = (text: string): string => `"${text.replaceAll('"', '""')}"`;

function objects(port: SqlReader, schema: "main" | "bk" | "temp"): DbObject[] {
  return port.all(`SELECT type, name, sql FROM ${schema}.sqlite_master ORDER BY type, name`);
}

const hasTable = (port: SqlReader, table: string) => port.get("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?", [table]) !== undefined;

function rowExists(port: SqlReader, table: string, clause: string): boolean {
  if (!hasTable(port, table)) return false;
  return port.get(`SELECT 1 FROM main.${nameOf(table)} WHERE ${clause} LIMIT 1`) !== undefined;
}

export function backupRestoreBlocked(port: SqlReader): boolean {
  const legacy = hasTable(port, "pipeline_run") ? " AND id NOT IN (SELECT campaign_id FROM main.pipeline_run)" : "";
  return rowExists(port, "pipeline_run", "state = 'running'") ||
    rowExists(port, "campaign", `state = 'active'${legacy}`) ||
    rowExists(port, "execution_attempt", "execution_state IN ('queued','dispatching','running','awaiting_input','stop_requested','unknown','lost')") ||
    rowExists(port, "outbox", "effect_class = 'mutating' AND state = 'inflight'");
}

function tablesInRestoreOrder(port: SqlReader, schema: readonly DbObject[]): string[] {
  const tables = schema.filter(({ type, name }) => type === "table" && name !== "_bb_migrations" && name !== "sqlite_sequence");
  const pending = new Map(tables.map(({ name }) => [name,
    port.all<{ table: string }>(`PRAGMA main.foreign_key_list(${nameOf(name)})`).map(fk => fk.table)]));
  const ordered: string[] = [];
  while (pending.size) {
    const ready = [...pending].filter(([, parents]) => parents.every(parent => !pending.has(parent)));
    if (ready.length === 0) return [...ordered, ...pending.keys()]; // Цикл обрабатывает отложенная проверка SQLite.
    for (const [table] of ready) {
      ordered.push(table);
      pending.delete(table);
    }
  }
  return ordered;
}

function replaceRows(port: SqlPort, schema: readonly DbObject[]): void {
  const triggers = schema.filter(({ type }) => type === "trigger");
  for (const { name } of triggers) port.run(`DROP TRIGGER main.${nameOf(name)}`);
  for (const { name, type } of objects(port, "temp")) {
    if (type !== "trigger") continue;
    if (!name.startsWith("mark_")) throw new Error("На подключении есть неизвестный временный триггер");
    port.run(`DROP TRIGGER temp.${nameOf(name)}`);
  }
  // Сначала убрать все старые строки: CASCADE от родителя не должен стирать уже восстановленных потомков.
  const tables = tablesInRestoreOrder(port, schema).map(nameOf);
  for (const table of [...tables].reverse()) port.run(`DELETE FROM main.${table}`);
  for (const table of tables) port.run(`INSERT INTO main.${table} SELECT * FROM bk.${table}`);
  if (schema.some(({ type, name }) => type === "table" && name === "sqlite_sequence")) {
    port.run("DELETE FROM main.sqlite_sequence");
    port.run("INSERT INTO main.sqlite_sequence SELECT * FROM bk.sqlite_sequence");
  }
  for (const { sql } of triggers) port.run(sql!);
  installPipelineMarks(port);
}

function replace(port: SqlPort, now: number): void {
  const schema = objects(port, "main");
  if (JSON.stringify(schema) !== JSON.stringify(objects(port, "bk"))) throw new Error("Разные схемы БД");
  if (schema.some(({ name }) => name === "_bb_migrations")) {
    const main = port.all("SELECT * FROM main._bb_migrations ORDER BY id");
    const copy = port.all("SELECT * FROM bk._bb_migrations ORDER BY id");
    if (JSON.stringify(main) !== JSON.stringify(copy)) throw new Error("Разный журнал миграций");
  }
  const gen = port.get<{ value: string }>("SELECT value FROM main.meta WHERE key = 'persist_gen'")?.value;
  replaceRows(port, schema);
  // Зеркало хоста — верхняя граница поколения. Обычная выдача после возврата не получит старого номера.
  if (gen !== undefined) port.run("UPDATE main.meta SET value = ? WHERE key = 'persist_gen' AND CAST(value AS INTEGER) < CAST(? AS INTEGER)", [gen, gen]);
  port.run("DELETE FROM main.meta WHERE key = 'backup_verified_for_version'");
  if (port.all("PRAGMA main.foreign_key_check").length) throw new Error("Нарушена ссылочная целостность");
  const uow = createUnitOfWork(port, () => null);
  if (!verifyJournal(uow, { full: true }).ok) throw new Error("Повреждена цепочка журнала");
  const held = uow.run((tx) => {
    if (hasTable(tx, "outbox")) {
      tx.run("UPDATE outbox SET state = 'cancelled', last_error = 'backup_restored', next_at = NULL, completed_at = ?, updated_at = ? WHERE state IN ('pending','inflight','unknown')", [now, now]);
    }
    if (hasTable(tx, "pipeline_run")) {
      for (const { id } of tx.all<{ id: string }>("SELECT campaign_id AS id FROM pipeline_run WHERE state = 'running'")) {
        pipelineRunsPort.pause(tx, id, { now, actor: "backup" });
      }
    }
  });
  if (!held.ok) throw new Error("Работа из копии не приостановлена");
}

export interface RestoredBackup { readonly warning?: string }

function apply(deps: BackupDeps, path: string, fingerprint: string): RestoredBackup {
  const { port, files, backup } = deps;
  const info = files.inspect(path);
  if (files.sha256(path, info.identity) !== fingerprint) throw new Error("Копия изменилась");
  backup.attach(path);
  let committed = false;
  try {
    port.transaction(() => {
      if (backupRestoreBlocked(port)) throw new Error("Началась работа");
      port.run("PRAGMA defer_foreign_keys = ON");
      replace(port, deps.now());
      if (files.sha256(path, info.identity) !== fingerprint) throw new Error("Копия изменилась");
    }, { immediate: true });
    committed = true;
  } finally {
    try {
      backup.detach();
    } catch (error) {
      if (!committed) throw error;
    }
  }
  // Если отключение копии не прошло, SQLite всё ещё показывает её среди подключённых баз.
  const attached = port.all<{ name: string }>("PRAGMA database_list").some(({ name }) => name === "bk");
  return attached ? { warning: "Копия восстановлена. Перезапустите плагин, чтобы отключить файл копии от SQLite." } : {};
}

export function restoreBackup(deps: BackupDeps, path: string, file: string, sha256: string, saveCurrent: () => BackupResult<unknown>): BackupResult<RestoredBackup> {
  if (deps.safeMode() !== null) return backupFail("restore_failed", "В безопасном режиме используйте восстановление вместе с совместимой версией плагина.");
  if (backupRestoreBlocked(deps.port)) return backupFail("restore_active", "Сначала остановите работающие заявки и дождитесь завершения их попыток.");
  const verified = verifyBackup(deps, { file: path, recorded: { file, sha256 } });
  if (!verified.ok) return verified;
  const current = saveCurrent();
  if (!current.ok) return current;
  try {
    return backupOk(apply(deps, verified.value.file, sha256));
  } catch {
    return backupFail("restore_failed", "Не удалось восстановить копию: проверьте совместимость схемы и целостность журнала. Копия состояния до восстановления сохранена.");
  }
}
