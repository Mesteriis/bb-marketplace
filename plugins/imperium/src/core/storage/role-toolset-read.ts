import { projectLanguageSkill } from "../domain/role-toolset-defaults.ts";
import { readAttemptUsage } from "./pipeline-usage-read.ts";
import { readProjectMap } from "./project-map.ts";
import type { SqlReader } from "./sql-port.ts";

export function roleProjectSkill(reader: SqlReader, nodeId: string, bbProjectId: string): string | undefined {
  const binding = reader.get<{ project_id: string }>(`SELECT project_id FROM project_binding
    WHERE node_id=? AND bb_project_id=? AND state='active' AND ref_state='ok' LIMIT 1`, [nodeId, bbProjectId]);
  if (!binding) return undefined;
  return projectLanguageSkill(roleProjectPaths(reader, binding.project_id));
}

export function roleProjectPaths(reader: SqlReader, projectId: string): string[] {
  const map = readProjectMap(reader, projectId)?.map;
  return map ? [...map.parts.flatMap(part => part.paths), ...map.unread.map(row => row.path)] : [];
}

export function latestRoleAttempt(reader: SqlReader, roleId: string) {
  return reader.get<{ id: string; thread: string }>(`SELECT a.id,a.thread_id AS thread FROM execution_attempt a
    JOIN meta m ON m.key='attempt-role:' || a.id
    WHERE a.thread_id IS NOT NULL AND json_extract(m.value,'$.roleId')=?
    ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1`, [roleId]);
}

export function roleStartupTokens(reader: SqlReader, attempt: NonNullable<ReturnType<typeof latestRoleAttempt>>): number | undefined {
  const usage = readAttemptUsage(reader, attempt.id, attempt.thread)?.snapshot;
  if (!usage || usage.gaps.length || usage.turns.length >= 20) return undefined;
  const first = usage.turns[0]?.counts;
  if (!first || first.input === null || first.cacheRead === null || first.cacheWrite === null) return undefined;
  const total = first.input + first.cacheRead + first.cacheWrite;
  return Number.isSafeInteger(total) ? total : undefined;
}

export function latestRoleFallback(reader: SqlReader, roleId: string): string | undefined {
  return reader.get<{ reason: string }>(`SELECT json_extract(s.value,'$.reason') AS reason FROM execution_attempt a
    JOIN meta r ON r.key='attempt-role:' || a.id
    JOIN meta s ON s.key='attempt-toolset:' || a.id
    WHERE a.thread_id IS NOT NULL AND json_extract(r.value,'$.roleId')=?
      AND json_extract(s.value,'$.state')='full' AND json_type(s.value,'$.reason')='text'
    ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1`, [roleId])?.reason;
}
