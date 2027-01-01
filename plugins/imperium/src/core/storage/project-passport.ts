import { passportCheck, passportRun, type PassportRunInput, type ProjectPassport } from "../domain/project-passport.ts";
import { sha256Hex } from "./hash-chain.ts";
import type { WholeCheckReport } from "./pipeline-whole-check.ts";
import { readJson } from "./pipeline-requirement-plan.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export function readPassport(reader: SqlReader, projectId: string): ProjectPassport {
  const row = reader.get<{ check_json: string | null; run_json: string | null; check_off: number }>(
    "SELECT check_json,run_json,check_off FROM project_passport WHERE project_id=?", [projectId],
  );
  return {
    check: passportCheck.safeParse(readJson(row?.check_json ?? undefined)).data ?? null,
    run: passportRun.safeParse(readJson(row?.run_json ?? undefined)).data ?? null,
    checkOff: row?.check_off === 1,
  };
}

export function savePassport(tx: Tx, projectId: string, patch: Partial<ProjectPassport>, by: string, now: number): void {
  cleanerOf(tx)?.guard(patch);
  const { check, run, checkOff } = { ...readPassport(tx, projectId), ...patch };
  tx.run(`INSERT INTO project_passport(project_id,check_json,run_json,check_off,updated_at,updated_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET check_json=excluded.check_json,run_json=excluded.run_json,
      check_off=excluded.check_off,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
  [projectId, check === null ? null : JSON.stringify(check), run === null ? null : JSON.stringify(run), Number(checkOff), now, by]);
}

const ownerKey = (command: string): string => `owner:${sha256Hex(command)}`;

export function projectSetting({ check, checkOff }: ProjectPassport): string {
  return checkOff ? "off" : check?.by === "owner" ? ownerKey(check.command) : "auto";
}

export function shownProjectSetting(proof: WholeCheckReport | undefined): string {
  if (proof?.projectSetting !== undefined) return proof.projectSetting;
  const check = proof?.projectCheck;
  return check?.source === "Владелец" ? ownerKey(check.command) : "auto";
}

export const currentProjectSetting = (reader: SqlReader, project: string): string => projectSetting(readPassport(reader, project));

/** Пустая автоопись другой ветки и явный сброс команды владельцем имеют разный смысл. */
export function projectCheckClearedByOwner(reader: SqlReader, projectId: string): boolean {
  return reader.get("SELECT 1 FROM project_passport WHERE project_id=? AND check_json IS NULL AND updated_by <> 'pipeline'", [projectId]) !== undefined;
}

export function readPassportRevision(reader: SqlReader, projectId: string) {
  return reader.get<{ updated_at: number; updated_by: string; run_json: string | null }>(
    "SELECT updated_at,updated_by,run_json FROM project_passport WHERE project_id=?", [projectId]);
}

export function rememberReadyRun(tx: Tx, projectId: string, seen: ReturnType<typeof readPassportRevision>, run: PassportRunInput, now: number): boolean {
  const current = readPassportRevision(tx, projectId);
  if (current?.updated_at !== seen?.updated_at || current?.updated_by !== seen?.updated_by || current?.run_json !== seen?.run_json) return false;
  if (readPassport(tx, projectId).run?.by === "owner" || !tx.get("SELECT 1 FROM project WHERE id=?", [projectId])) return false;
  savePassport(tx, projectId, { run: { ...run, by: "agent" } }, "pipeline", now);
  return true;
}
