import { z } from "zod";
import { LIVE_ASSIGNMENT_STATES } from "../../domain/vocab.ts";
import { OCCUPIED_ATTEMPT_STATES } from "../../ports/launch.ts";
import { readProfile, type ProfileRow } from "../../storage/profiles.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import { requiredPipelineProfile, type RunUsingPair } from "./pipeline-profiles.ts";
import { requireRev } from "./roster.ts";
import { nonEmpty, parsePayload } from "./shared.ts";

const Archive = z.strictObject({ profile_id: nonEmpty, archived: z.boolean() });
const assignmentStates = LIVE_ASSIGNMENT_STATES.map(() => "?").join(", ");
const attemptStates = OCCUPIED_ATTEMPT_STATES.map(() => "?").join(", ");

function requireIdle(ctx: OperationContext, profile: ProfileRow, runUsingPair: RunUsingPair): void {
  const attempt = ctx.tx.get(
    `SELECT 1 FROM execution_attempt a JOIN assignment s ON s.id = a.assignment_id
      JOIN agent_profile_revision r ON r.id = s.profile_revision_id
      WHERE r.profile_id = ? AND a.execution_state IN (${attemptStates}) LIMIT 1`,
    [profile.id, ...OCCUPIED_ATTEMPT_STATES],
  );
  if (attempt !== undefined) reject("profile_busy");
  // Закрытая задача хранит прежнее назначение в истории даже после отмены.
  const assignment = ctx.tx.get(
    `SELECT 1 FROM assignment s JOIN agent_profile_revision r ON r.id = s.profile_revision_id
      JOIN task t ON t.id = s.task_id
      WHERE r.profile_id = ? AND s.state IN (${assignmentStates})
        AND t.phase NOT IN ('accepted', 'cancelled', 'archived') LIMIT 1`,
    [profile.id, ...LIVE_ASSIGNMENT_STATES],
  );
  if (assignment !== undefined) reject("profile_assigned");
  const required = requiredPipelineProfile(ctx.tx, profile, runUsingPair);
  if (required?.campaign !== undefined) reject("profile_run_required", { campaign: required.campaign });
  if (required !== undefined) reject("profile_pipeline_required");
}

export const profileArchive = (runUsingPair: RunUsingPair): OperationHandler => (ctx) => {
  const { profile_id: id, archived } = parsePayload(Archive, ctx);
  requireRev(ctx, "required");
  const profile = readProfile(ctx.tx, id) ?? reject("profile_not_found");
  ctx.checkRev(profile.rev);
  const changed = profile.archived !== archived;
  if (changed) {
    if (archived) requireIdle(ctx, profile, runUsingPair);
    ctx.tx.updateByRev({
      table: "agent_profile", key: { column: "id", value: id }, rev: profile.rev,
      set: { archived: Number(archived), updated_at: ctx.now },
    });
  }
  const rev = profile.rev + Number(changed);
  return { entityRefs: [{ type: "agent_profile", id, rev }], newRev: rev, payload: { profile_id: id, archived } };
};
