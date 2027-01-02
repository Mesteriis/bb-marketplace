import type { EvidenceLevel } from "./live.ts";

export const REQUIREMENT_ID = /^R[1-9][0-9]*$/;

export interface RequirementsRevision {
  readonly taskId: string;
  readonly round: number;
  readonly head: string;
  readonly path: string;
  readonly fileHash: string;
}

export interface RequirementItem {
  readonly id: string;
  readonly title: string;
  readonly level?: EvidenceLevel;
  readonly check: string | null;
  readonly expected: string | null;
  readonly notes: readonly string[];
  readonly missing: readonly ("check" | "expected")[];
}

export type RequirementsFault = {
  readonly ok: false;
  readonly code: "missing_requirements" | "empty_requirements" | "duplicate_requirement" | "untitled_requirement" | "invalid_level" | "product_choice_invalid" | "product_choice_unapplied";
  readonly ids?: readonly string[];
  readonly detail?: string;
};

export type RequirementsParse = { readonly ok: true; readonly items: readonly RequirementItem[]; readonly assumptions?: readonly string[] } | RequirementsFault;

/** Неизменные поля принадлежности созданной работы к принятому плану. */
export interface PlanWorkOrigin {
  readonly planTaskId: string;
  readonly planRound: number;
  readonly planHead: string;
  readonly fanoutKey: string;
  readonly planKey: string;
}

export function matchesPlanOrigin(origin: PlanWorkOrigin | undefined, plan: Omit<PlanWorkOrigin, "planKey">, key: string | null): boolean {
  return !!origin && origin.planTaskId === plan.planTaskId && origin.planRound === plan.planRound && origin.planHead === plan.planHead
    && origin.fanoutKey === plan.fanoutKey && origin.planKey === key;
}
