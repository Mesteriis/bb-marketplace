import { z } from "zod";
import { roleToolsetOf } from "../domain/role-versions.ts";
import type { RoleToolset } from "../domain/role-toolset.ts";
import { readAttemptRoleVersion, readRoleVersion } from "./role-versions.ts";
import type { SqlReader } from "./sql-port.ts";
import type { UnitOfWork } from "./unit-of-work.ts";

const prefix = "attempt-toolset:";
const Observation = z.strictObject({
  state: z.enum(["selected", "full"]), missing: z.array(z.string()), reason: z.string().optional(),
});
export type AttemptToolsetObservation = z.output<typeof Observation>;

export function readAttemptToolsetObservation(reader: SqlReader, attemptId: string): AttemptToolsetObservation | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [prefix + attemptId]);
  if (!row) return undefined;
  try { return Observation.safeParse(JSON.parse(row.value)).data; }
  catch { return undefined; }
}

export function pinnedToolset(reader: SqlReader, attemptId: string): { selected: RoleToolset; legacyBuiltins: boolean; legacyBridge: boolean; languageFallback?: true } {
  const pin = readAttemptRoleVersion(reader, attemptId);
  const stored = pin && readRoleVersion(reader, pin.roleId, pin.version);
  const version = stored?.hash === pin?.roleHash ? stored : undefined;
  const snapshot = version && roleToolsetOf(version);
  const resources = pin?.selected ?? snapshot;
  const languageFallback = version?.toolsetOrigin === "default" && (version.typicalRoleId ?? version.roleId) === "imperium-developer"
    && reader.get(`SELECT 1 FROM execution_attempt a JOIN task t ON t.id=a.task_id
      JOIN project_map m ON m.project_id=t.project_id WHERE a.id=?`, [attemptId]) === undefined;
  return {
    selected: { skills: resources?.skills ?? [], servers: resources?.servers ?? [], strict: version?.strict ?? false,
      builtins: snapshot?.builtins ?? [], bridge: snapshot?.bridge ?? [] },
    legacyBuiltins: version?.builtins === undefined, legacyBridge: version?.bridge === undefined,
    ...(languageFallback ? { languageFallback: true as const } : {}),
  };
}

export function saveAttemptToolsetObservation(uow: UnitOfWork, attemptId: string, value: AttemptToolsetObservation, now: number): void {
  uow.run(tx => tx.run(
    "INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline') ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
    [prefix + attemptId, JSON.stringify(value), now, now],
  ));
}
