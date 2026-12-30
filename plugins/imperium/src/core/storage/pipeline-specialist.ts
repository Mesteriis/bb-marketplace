import { SPECIALIST_KIND, SPECIALIST_ROLE } from "../domain/pipeline-specialist.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface SpecialistPacket {
  readonly schema: 1;
  readonly cause: string;
  readonly step?: number;
  readonly runHead: string;
  readonly base: string;
  readonly head: string;
  readonly facts: string;
}

export interface SpecialistMark {
  readonly taskId: string;
  readonly round: number;
  readonly attemptId: string;
  readonly assignmentId: string;
  readonly previousAttempt: string;
  readonly previousAssignment: string;
  readonly previousProfile: string;
  readonly packet: SpecialistPacket;
  readonly hash: string;
}

const rootKey = (taskId: string): string => `specialist:${taskId}`;
const rootOf = (reader: SqlReader, taskId: string): string =>
  reader.get<{ root: string }>("SELECT coalesce(subject_task_id, task_id) AS root FROM pipeline_card WHERE task_id = ?", [taskId])?.root ?? taskId;

export function readSpecialist(reader: SqlReader, taskId: string): SpecialistMark | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [rootKey(rootOf(reader, taskId))]);
  return row === undefined ? undefined : JSON.parse(row.value) as SpecialistMark;
}

export function currentSpecialist(reader: SqlReader, taskId: string): SpecialistMark | undefined {
  const mark = readSpecialist(reader, taskId);
  if (mark?.taskId !== taskId) return undefined;
  return reader.get("SELECT 1 FROM task WHERE id = ? AND current_attempt_id = ? AND current_assignment_id = ?",
    [taskId, mark.attemptId, mark.assignmentId]) === undefined ? undefined : mark;
}

export function recordSpecialist(tx: Tx, input: Omit<SpecialistMark, "hash">, now: number): void {
  const safe = cleanerOf(tx)?.text(input) ?? input;
  const mark = { ...safe, hash: sha256Hex(canonicalJson(safe.packet)) };
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')",
    [rootKey(rootOf(tx, input.taskId)), canonicalJson(mark), now, now]);
}

/** Замена технической записи допустима только пока хост не создал тред. */
export function moveSpecialistAttempt(tx: Tx, mark: SpecialistMark, attemptId: string, now: number): void {
  tx.run("UPDATE meta SET value = ?, updated_at = ? WHERE key = ?",
    [canonicalJson({ ...mark, attemptId }), now, rootKey(rootOf(tx, mark.taskId))]);
}

interface ProfileProof { readonly id: string; readonly body_json: string }
const PROFILE = `SELECT r.id, r.body_json FROM agent_profile p
  JOIN agent_profile_revision r ON r.id = p.current_published_rev AND r.profile_id = p.id AND r.state = 'published'
  JOIN agent_profile_revision_source s ON s.revision_id = r.id
  WHERE p.archived = 0 AND p.kind = ? AND p.department = ? AND s.role_id = ?
    AND s.tools_json = '["result.report","task.transition"]' AND s.host_id = ? AND s.provider_id = ? AND s.model_id = ? AND p.id IS NOT ?`;

interface ProfileAuthority {
  readonly authority?: { readonly permissions?: readonly { readonly action: string }[] };
  readonly execution?: { readonly write_scope?: readonly string[]; readonly commands?: readonly string[] };
}

function readAuthority(body: string): ProfileAuthority | undefined {
  try {
    return JSON.parse(body) as ProfileAuthority | undefined;
  } catch {
    return undefined;
  }
}

function rightsOf(body: ProfileAuthority | undefined): string[] {
  return body?.authority?.permissions?.map(({ action }) => action).sort() ?? [];
}

export function specialistProfile(reader: SqlReader, host: string, provider: string, model: string, except: string | null = null): string | undefined {
  const expected = canonicalJson([...SPECIALIST_ROLE.permissions].sort());
  return reader.all<ProfileProof>(PROFILE + " ORDER BY p.rowid", [SPECIALIST_KIND, SPECIALIST_ROLE.department, SPECIALIST_ROLE.id, host, provider, model, except])
    .find((one) => canonicalJson(rightsOf(readAuthority(one.body_json))) === expected)?.id;
}

export function authorAllowsSpecialist(reader: SqlReader, profileId: string): boolean {
  const author = reader.get<{ body_json: string }>("SELECT body_json FROM agent_profile_revision WHERE id = ?", [profileId]);
  if (author === undefined) return false;
  const body = readAuthority(author.body_json);
  // Профиль специалиста открывает только обычную копию. Более узкий исходный профиль расширять нельзя.
  if (!body?.execution?.write_scope?.includes(".") || body.execution.commands?.length !== 0) return false;
  const rights = new Set(rightsOf(body));
  return SPECIALIST_ROLE.permissions.every((action) => rights.has(action));
}
