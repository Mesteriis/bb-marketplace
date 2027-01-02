import { z } from "zod";
import { PassportCommand } from "./project-passport.ts";

export const RULE_LIMIT = 15;
export const ruleText = z.string().trim().min(1).max(140).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
export const rule = z.strictObject({ id: z.string().min(1), text: ruleText, command: PassportCommand.optional() });
export type Rule = z.infer<typeof rule>;
export type ActiveRule = Rule & { readonly rev: number };

export interface RuleExample {
  readonly runId: string;
  readonly no: number;
  readonly place: string;
  readonly problem: string;
  readonly need: string;
}

export type RuleOffer = Rule & {
  readonly hash: string;
  readonly examples: readonly [RuleExample, RuleExample];
};

export interface ProjectRules {
  readonly rules: readonly ActiveRule[];
  readonly offers: readonly RuleOffer[];
}

export type RuleEdit =
  | { readonly action: "add"; readonly text: string; readonly command?: string | undefined }
  | { readonly action: "edit"; readonly id: string; readonly rev: number; readonly text: string; readonly command?: string | undefined }
  | { readonly action: "remove"; readonly id: string; readonly rev: number }
  | { readonly action: "accept" | "dismiss"; readonly id: string; readonly hash: string };
