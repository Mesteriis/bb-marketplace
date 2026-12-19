import { z } from "zod";
import type { Result } from "./errors.ts";
import { stepMachine, type TransitionTable } from "./machine.ts";
import { validateTaskAvailability } from "./invariants.ts";
import { BLOCK_REASONS, TASK_AVAILABILITY, TASK_PHASES, auditColumns, nullableText, ref, type TaskPhase } from "./vocab.ts";

/** Допустимые переходы `task.phase` — data-schema.md §0a.1. */
export const TASK_TRANSITIONS: TransitionTable<TaskPhase> = {
  inbox: ["analysis", "cancelled", "archived"],
  analysis: ["ready", "inbox", "cancelled", "archived"],
  ready: ["work", "analysis", "cancelled", "archived"],
  work: ["review", "ready", "analysis", "cancelled"],
  review: ["accepted", "work", "analysis", "cancelled"],
  accepted: ["archived"],
  archived: [],
  cancelled: [],
};

export const transitionTask = (from: TaskPhase, to: TaskPhase): Result<{ from: TaskPhase; to: TaskPhase }> =>
  stepMachine("фаза задачи", TASK_PHASES, TASK_TRANSITIONS, from, to);

export const TaskSchema = z
  .object({
    id: ref,
    campaign_id: ref,
    project_id: ref,
    parent_id: nullableText,
    title: ref,
    phase: z.enum(TASK_PHASES),
    availability: z.enum(TASK_AVAILABILITY),
    block_reason: z.enum(BLOCK_REASONS).nullable().optional(),
    current_assignment_id: nullableText,
    current_attempt_id: nullableText,
    priority: z.number().int(),
    plan_rev: z.number().int().nonnegative(),
    rev: z.number().int().positive(),
    ...auditColumns,
  })
  .strict()
  .superRefine((t, ctx) => {
    const r = validateTaskAvailability(t.availability, t.block_reason);
    if (!r.ok) ctx.addIssue({ code: "custom", path: ["block_reason"], message: r.error.message });
  });
export type Task = z.infer<typeof TaskSchema>;

export const TaskDependencySchema = z.object({
  task_id: ref,
  depends_on_task_id: ref,
  kind: ref,
  ...auditColumns,
}).strict();
export type TaskDependency = z.infer<typeof TaskDependencySchema>;
