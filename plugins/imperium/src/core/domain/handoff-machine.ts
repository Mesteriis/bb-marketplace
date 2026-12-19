import { z } from "zod";
import type { Result } from "./errors.ts";
import { stepMachine, type TransitionTable } from "./machine.ts";
import { HANDOFF_STATES, auditColumns, nullableText, ref, type HandoffState } from "./vocab.ts";

export const HANDOFF_TRANSITIONS: TransitionTable<HandoffState> = {
  awaiting_acceptance: ["accepted", "unavailable", "failed"],
  accepted: [],
  unavailable: ["awaiting_acceptance", "failed"],
  failed: [],
};

export const transitionHandoff = (
  from: HandoffState,
  to: HandoffState,
): Result<{ from: HandoffState; to: HandoffState }> =>
  stepMachine("состояние передачи", HANDOFF_STATES, HANDOFF_TRANSITIONS, from, to);

export const HandoffSchema = z.object({
  id: ref,
  task_id: ref,
  from_assignment_id: ref,
  to_assignment_id: nullableText,
  reason: ref,
  task_rev: z.number().int().positive(),
  result_ref: nullableText,
  context_bundle_id: nullableText,
  expected_outputs_json: ref,
  acceptance_conditions_json: ref,
  state: z.enum(HANDOFF_STATES),
  rev: z.number().int().positive(),
  ...auditColumns,
}).strict();
export type Handoff = z.infer<typeof HandoffSchema>;
