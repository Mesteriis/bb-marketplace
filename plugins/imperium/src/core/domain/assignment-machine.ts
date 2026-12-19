import { z } from "zod";
import type { Result } from "./errors.ts";
import { stepMachine, type TransitionTable } from "./machine.ts";
import { ASSIGNMENT_STATES, auditColumns, nullableText, ref, type AssignmentState } from "./vocab.ts";

export const ASSIGNMENT_TRANSITIONS: TransitionTable<AssignmentState> = {
  offered: ["accepted", "withdrawn", "superseded"],
  accepted: ["active", "withdrawn", "superseded"],
  active: ["completed", "withdrawn", "superseded"],
  completed: [],
  withdrawn: [],
  superseded: [],
};

export const transitionAssignment = (
  from: AssignmentState,
  to: AssignmentState,
): Result<{ from: AssignmentState; to: AssignmentState }> =>
  stepMachine("состояние назначения", ASSIGNMENT_STATES, ASSIGNMENT_TRANSITIONS, from, to);

export const AssignmentSchema = z.object({
  id: ref,
  task_id: ref,
  profile_revision_id: ref,
  assignee_node_id: ref,
  assignee_host_id: nullableText,
  context_bundle_id: nullableText,
  authority_json: ref,
  offline_policy_json: nullableText,
  budget_json: nullableText,
  state: z.enum(ASSIGNMENT_STATES),
  retry_on_absence: z.boolean(),
  side_effecting: z.boolean(),
  epoch: z.number().int().nonnegative(),
  rev: z.number().int().positive(),
  ...auditColumns,
}).strict();
export type Assignment = z.infer<typeof AssignmentSchema>;
