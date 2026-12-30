import { z } from "zod";
import { resourceName, roleSelection, type RoleSelection } from "./role-resources.ts";
import { roleTexts } from "./role-versions.ts";

export const TRIAL_TIMEOUT_MS = 300_000;
export const TRIAL_RECONCILE_MS = 600_000;
export const TRIAL_EXERCISE = "В примере ожидается 4, получено 5. Назови расхождение и одну проверку по своей роли. Начни с ПРОБА, затем укажи оба числа. До 600 знаков. Только текст, без файлов, инструментов, сети и вопросов";

export const trialForm = z.strictObject({
  roleId: resourceName, hostId: resourceName, nodeId: resourceName,
  profile: z.strictObject({ id: resourceName, rev: z.int().positive() }).optional(),
  model: z.strictObject({ providerId: resourceName, modelId: resourceName }),
  roleText: roleTexts.optional(), selected: roleSelection.optional(),
  tools: z.array(z.enum(["result.report", "task.transition", "review.verify"])).max(3)
    .refine((tools) => new Set(tools).size === tools.length),
});
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const trialStart = trialForm.extend({ expectedHash: hash });
export const trialCancel = z.strictObject({ cancelTrialId: resourceName });
export const trialCommand = z.union([trialStart, trialCancel]);

export type TrialForm = z.infer<typeof trialForm>;
export type TrialRequest = z.infer<typeof trialCommand>;

const state = z.enum(["checking", "running", "stopping", "answered", "passed", "failed", "cancelled", "timeout"]);
export const profileTrial = z.strictObject({
  id: resourceName, commandId: resourceName, hash, promptHash: hash, projectId: resourceName,
  roleId: resourceName.optional(),
  hostId: resourceName, nodeId: resourceName, providerId: resourceName, modelId: resourceName,
  startedAt: z.number(), deadline: z.number(), state, threadId: resourceName.optional(),
  firstAbsentAt: z.number().optional(),
  endReason: z.enum(["failed", "cancelled", "timeout"]).optional(),
  stopAsked: z.literal(true).optional(),
  response: z.string().optional(), finishedAt: z.number().optional(),
  usage: z.strictObject({ input: z.number().nonnegative(), output: z.number().nonnegative() }).optional(),
});
export type ProfileTrial = z.infer<typeof profileTrial>;
export type TrialUsage = NonNullable<ProfileTrial["usage"]>;

export const trialViewInput = z.strictObject({ trialId: resourceName });
export const trialActiveInput = z.strictObject({ active: z.literal(true) });

export const trialOptionsInput = z.strictObject({ roleId: resourceName, profileId: resourceName.optional() });
export interface TrialPair {
  readonly hostId: string;
  readonly model: TrialForm["model"];
  readonly tools: readonly string[];
}
export interface TrialOptions {
  readonly nodeId: string;
  readonly hosts: readonly string[];
  readonly hostNames?: Readonly<Record<string, string>>;
  readonly profileHost?: string;
  readonly candidates: readonly TrialPair[];
}
export type TrialStatus = Pick<ProfileTrial, "state" | "startedAt" | "finishedAt" | "threadId" | "projectId" | "hash" | "response" | "usage">;
export type ActiveTrial = Pick<ProfileTrial, "id" | "roleId" | "state">;
export interface TrialWarnings {
  readonly skills: readonly string[];
  readonly servers: RoleSelection["servers"];
}
