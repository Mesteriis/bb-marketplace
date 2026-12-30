import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

const clockValue = "(SELECT number FROM code_graph_clock WHERE id=1)";

/** Маркер уборки переживает удаление строки проекта, чтобы успеть удалить папку. */
function invalidate(project: "OLD.id" | "OLD.project_id"): string {
  return `DELETE FROM code_graph_job WHERE project_id=${project} AND source_gone=1 AND needs_forget=0;
    UPDATE code_graph_clock SET number=number+1 WHERE id=1
    AND (EXISTS (SELECT 1 FROM code_graph WHERE project_id=${project})
      OR EXISTS (SELECT 1 FROM code_graph_job WHERE project_id=${project}));
    INSERT INTO code_graph_job (project_id, queued_at, pending, needs_forget, event_no)
    SELECT ${project}, 0, 0, 1, ${clockValue}
    WHERE EXISTS (SELECT 1 FROM code_graph WHERE project_id=${project})
       OR EXISTS (SELECT 1 FROM code_graph_job WHERE project_id=${project})
    ON CONFLICT(project_id) DO UPDATE SET pending=0, needs_forget=1, target_commit=NULL, binding_id=NULL, source_key=NULL, force=0,
      build_after=0, build_retries=0, cleanup_after=0, cleanup_retries=0, event_no=excluded.event_no,
      source_gone=0, source_check_after=0;
    DELETE FROM code_graph WHERE project_id=${project};`;
}

/** Привязка могла появиться, пока resolve ещё читает источник задания без закреплённой привязки. */
function touchUnbound(project: "OLD.project_id" | "NEW.project_id", moved = false): string {
  const waiting = `project_id=${project} AND binding_id IS NULL AND (pending=1 OR needs_forget=1)
    ${moved ? "AND OLD.project_id IS NOT NEW.project_id" : ""}`;
  return `UPDATE code_graph_clock SET number=number+1 WHERE id=1 AND EXISTS (SELECT 1 FROM code_graph_job WHERE ${waiting});
    UPDATE code_graph_job SET event_no=${clockValue},build_after=0,build_retries=0,cleanup_after=0,cleanup_retries=0 WHERE ${waiting};`;
}

export const CODE_GRAPH_MIGRATION: MigrationDef = {
  logical: "0412",
  version: 22,
  group: "additive",
  statements: [
    `CREATE TABLE code_graph_clock (
      id INTEGER PRIMARY KEY CHECK (id=1),
      number INTEGER NOT NULL CHECK (number BETWEEN 0 AND 9007199254740991)
    )`,
    "INSERT INTO code_graph_clock (id,number) VALUES (1,0)",
    `CREATE TABLE code_graph (
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      builder TEXT NOT NULL,
      commit_sha TEXT,
      success_at INTEGER,
      updated_at INTEGER NOT NULL,
      payload_json TEXT CHECK (payload_json IS NULL OR json_valid(payload_json)),
      error_code TEXT,
      error_detail TEXT,
      revision INTEGER NOT NULL CHECK (revision>0),
      PRIMARY KEY (project_id,builder)
    )`,
    `CREATE TABLE code_graph_job (
      project_id TEXT NOT NULL PRIMARY KEY,
      target_commit TEXT,
      queued_at INTEGER NOT NULL,
      pending INTEGER NOT NULL DEFAULT 1 CHECK (pending IN (0,1)),
      lease TEXT,
      binding_id TEXT,
      source_key TEXT,
      needs_forget INTEGER NOT NULL DEFAULT 0 CHECK (needs_forget IN (0,1)),
      build_after INTEGER NOT NULL DEFAULT 0,
      build_retries INTEGER NOT NULL DEFAULT 0,
      cleanup_after INTEGER NOT NULL DEFAULT 0,
      cleanup_retries INTEGER NOT NULL DEFAULT 0,
      force INTEGER NOT NULL DEFAULT 0 CHECK (force IN (0,1)),
      event_no INTEGER NOT NULL CHECK (event_no>0),
      host_id TEXT,
      source_gone INTEGER NOT NULL DEFAULT 0 CHECK (source_gone IN (0,1)),
      source_check_after INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE code_graph_cleanup (
      project_id TEXT NOT NULL,
      host_id TEXT NOT NULL,
      event_no INTEGER NOT NULL,
      next_at INTEGER NOT NULL DEFAULT 0,
      retries INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id,host_id)
    )`,
    `CREATE TRIGGER code_graph_project_delete BEFORE DELETE ON project BEGIN ${invalidate("OLD.id")} END`,
    `CREATE TRIGGER code_graph_binding_update AFTER UPDATE OF state,source_ref,ref_state,project_id ON project_binding
      WHEN (OLD.state IS NOT NEW.state OR OLD.source_ref IS NOT NEW.source_ref
        OR OLD.ref_state IS NOT NEW.ref_state OR OLD.project_id IS NOT NEW.project_id)
        AND EXISTS (SELECT 1 FROM code_graph_job WHERE project_id=OLD.project_id AND binding_id=OLD.id)
      BEGIN ${invalidate("OLD.project_id")} END`,
    `CREATE TRIGGER code_graph_binding_delete AFTER DELETE ON project_binding
      WHEN EXISTS (SELECT 1 FROM code_graph_job WHERE project_id=OLD.project_id AND binding_id=OLD.id)
      BEGIN ${invalidate("OLD.project_id")} END`,
    `CREATE TRIGGER code_graph_binding_add AFTER INSERT ON project_binding
      WHEN NEW.state='active' BEGIN ${touchUnbound("NEW.project_id")} END`,
    `CREATE TRIGGER code_graph_unclaimed_binding_update AFTER UPDATE OF state,source_ref,ref_state,project_id ON project_binding
      WHEN (OLD.state='active' OR NEW.state='active') AND (OLD.state IS NOT NEW.state OR OLD.source_ref IS NOT NEW.source_ref
        OR OLD.ref_state IS NOT NEW.ref_state OR OLD.project_id IS NOT NEW.project_id)
      BEGIN ${touchUnbound("OLD.project_id")}
        ${touchUnbound("NEW.project_id", true)} END`,
    `CREATE TRIGGER code_graph_unclaimed_binding_delete AFTER DELETE ON project_binding
      WHEN OLD.state='active' BEGIN ${touchUnbound("OLD.project_id")} END`,
    schemaVersionStatement(22),
  ],
};
