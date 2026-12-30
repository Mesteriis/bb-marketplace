import { z } from "zod";

export const INTERACTION_CHECK_LIMIT = 8;
export const CardInteractionView = z.strictObject({
  runId: z.string().min(1), cardId: z.string().min(1),
  checking: z.array(z.string().min(1)).max(INTERACTION_CHECK_LIMIT).optional(),
});
const UserAnswer = z.strictObject({
  kind: z.literal("user_answer"),
  answers: z.record(z.string(), z.strictObject({ selected: z.array(z.string()), free_text: z.string().max(4000).optional() })),
});
const ApprovalAnswer = z.strictObject({ kind: z.literal("approval"), decision: z.enum(["allow_once", "deny"]) });
export const CardInteractionAnswer = z.strictObject({
  scope: z.strictObject({ campaign: z.string().min(1) }),
  expected_rev: z.number().int().nonnegative(),
  payload: z.strictObject({
    card_id: z.string().min(1),
    interaction_id: z.string().min(1),
    response: z.union([UserAnswer, ApprovalAnswer]),
  }),
});

export type InteractionAnswer = z.output<typeof CardInteractionAnswer>;
export type InteractionResponse = InteractionAnswer["payload"]["response"];

export type InteractionAnswerResult =
  | { ok: true; already_answered: boolean }
  | { ok: false; code: string };

export interface ExecutorQuestion {
  id: string;
  prompt: string;
  required: boolean;
  allowFreeText: boolean;
  multiSelect: boolean;
  options?: { label: string; value: string; description?: string | undefined }[] | undefined;
}

export type CardInteraction =
  | { id: string; kind: "user_question"; questions: ExecutorQuestion[] }
  | { id: string; kind: "approval"; subject: string; details: string[]; decisions: ("allow_once" | "deny")[] }
  | { id: string; kind: "form"; title: string }
  | { id: string; kind: "expired" | "resolving" | "answered" };
