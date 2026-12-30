import { z } from "zod";
import type { Result } from "./errors.ts";
import { stepMachine, type TransitionTable } from "./machine.ts";
import { EXECUTION_STATES, auditColumns, nullableText, ref, type ExecutionState } from "./vocab.ts";

/** Допустимые переходы `execution_state` — data-schema.md §0a.2. Конечные: stopped, finished, failed_*, superseded. */
export const ATTEMPT_TRANSITIONS: TransitionTable<ExecutionState> = {
  none: ["queued"],
  queued: ["dispatching", "stop_requested", "superseded"],
  dispatching: ["running", "unknown", "failed_infra", "stop_requested", "lost", "stopped", "superseded"],
  running: ["awaiting_input", "finished", "failed_agent", "failed_infra", "lost", "stop_requested", "unknown", "stopped", "superseded"],
  awaiting_input: ["running", "stop_requested", "lost", "unknown", "failed_agent", "failed_infra", "stopped", "superseded"],
  stop_requested: ["stopped", "lost", "unknown", "finished", "failed_agent", "failed_infra", "superseded"],
  lost: ["running", "awaiting_input", "finished", "failed_agent", "failed_infra", "stopped", "unknown", "superseded"],
  unknown: ["dispatching", "running", "awaiting_input", "finished", "failed_agent", "failed_infra", "lost", "stopped", "superseded"],
  stopped: [],
  finished: [],
  failed_agent: [],
  failed_infra: [],
  superseded: [],
};

export const TERMINAL_ATTEMPT_STATES = EXECUTION_STATES.filter(state => ATTEMPT_TRANSITIONS[state].length === 0);

export const transitionAttempt = (
  from: ExecutionState,
  to: ExecutionState,
): Result<{ from: ExecutionState; to: ExecutionState }> =>
  stepMachine("состояние исполнения", EXECUTION_STATES, ATTEMPT_TRANSITIONS, from, to);

export const ExecutionAttemptSchema = z
  .object({
    id: ref,
    task_id: ref,
    assignment_id: ref,
    attempt_no: z.number().int().positive(),
    node_id: ref,
    host_id: nullableText,
    thread_node_id: nullableText,
    thread_id: nullableText,
    provider_id: nullableText,
    model: nullableText,
    reasoning_level: nullableText,
    environment_json: nullableText,
    base_commit: nullableText,
    head_commit: nullableText,
    fence_epoch: z.number().int().nonnegative(),
    fence_attempt: z.number().int().nonnegative(),
    effective_config_id: nullableText,
    execution_state: z.enum(EXECUTION_STATES),
    late: z.boolean(),
    // Ссылка-заместитель (data-schema.md, «Соглашения», R03-05; C-DOM-1 1.1): ok | unavailable | replaced.
    ref_state: z.enum(["ok", "unavailable", "replaced"]),
    ref_note: nullableText,
    rev: z.number().int().positive(),
    ...auditColumns,
  })
  .strict()
  .superRefine((a, ctx) => {
    // Тред всегда хранится парой nodeId + threadId (ТЗ R25); NULL до bound.
    if (Boolean(a.thread_node_id) !== Boolean(a.thread_id)) {
      ctx.addIssue({ code: "custom", path: ["thread_id"], message: "Тред задаётся парой thread_node_id и thread_id." });
    }
  });
export type ExecutionAttempt = z.infer<typeof ExecutionAttemptSchema>;
