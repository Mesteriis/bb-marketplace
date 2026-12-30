// Метка среды подтверждения владельца (ADR-0011 §0, D12, D14): в `approval`, журнале и UI. Режим П — «не гарантировано».
import type { EnvMode } from "../envelope.ts";
import { approvalLevel, type OwnerAssuranceLevel } from "./levels.ts";

/** Ключи области `application` с текстом метки уровня. */
export const ASSURANCE_CAVEAT_KEYS = ["assurance.level.advisory", "assurance.level.owner_secret"] as const;
export type AssuranceCaveatKey = (typeof ASSURANCE_CAVEAT_KEYS)[number];

export interface ApprovalLabel {
  readonly env_mode: EnvMode;
  readonly level: OwnerAssuranceLevel;
  readonly label_key: AssuranceCaveatKey;
  /** «С гарантией» — только режим Г; в режиме П подтверждение не защищает от агента с правами владельца ОС. */
  readonly guaranteed: boolean;
}

export function approvalLabel(envMode: EnvMode): ApprovalLabel {
  const level = approvalLevel(envMode);
  return { env_mode: envMode, level, label_key: level === "advisory" ? "assurance.level.advisory" : "assurance.level.owner_secret", guaranteed: level === "owner_secret" };
}

