// Уровни уверенности в субъекте (ADR-0011 §2.2, §1а; permissions.md §5, §5а). Чистые функции: уровень задаёт транспорт, не клиент.
import { canAttestProvider } from "../../domain/executor-providers.ts";
import type { ActorVia, Assurance, EnvMode } from "../envelope.ts";
import { A0_ACTIONS, ACCEPTANCE_ACTIONS, actionClass, type PermissionAction } from "./../permissions/vocab.ts";

/** Верхний уровень, который допускает канал; разрешение владельца проверяет граница субъекта. */
export const providerAssurance = (provider: string): "A1attested" | "A1claimed" =>
  canAttestProvider(provider) ? "A1attested" : "A1claimed";

export interface TransportInput {
  readonly via: ActorVia;
  readonly provider?: string;
}

/**
 * Уровень субъекта по транспорту. CLI, UI без доказательства и федерация без сертификата — A0: A2 выдаёт только
 * `verifyOwnerProof`, A3 — ingress федерации (ADR-0008). `BB_THREAD_ID` из окружения на уровень не влияет.
 */
export function transportAssurance(input: TransportInput): Assurance {
  switch (input.via) {
    case "tool":
      return input.provider === undefined ? "A1claimed" : providerAssurance(input.provider);
    case "scheduler":
      return "internal";
    default:
      return "A0";
  }
}

export type RequiredAssurance = "A0" | "A1claimed" | "A1attested" | "A2";

/** Минимальный уровень действия: те же правила, что проверяет `assuranceDenial`, но в виде значения для UI и тестов. */
export function requiredAssurance(action: PermissionAction): RequiredAssurance {
  if (A0_ACTIONS.has(action)) return "A0";
  if (action === "result.report") return "A1claimed";
  const cls = actionClass(action);
  if (cls === "recovery") return "A0";
  if (cls === "admin" || (cls === "govern" && !ACCEPTANCE_ACTIONS.has(action))) return "A2";
  return "A1attested";
}

export type OwnerAssuranceLevel = "advisory" | "owner_secret";

/** Уровень подтверждения владельца: режим П — `advisory` (не гарантировано), режим Г — `owner_secret` (D12, D14). */
export const approvalLevel = (envMode: EnvMode): OwnerAssuranceLevel => (envMode === "G" ? "owner_secret" : "advisory");

/**
 * Подтверждение владельца (D1204): что спрашивают при приёмке — ничего, фразу владельца либо отпечаток (пароль Mac). Где
 * хранится и когда спрашивают — `confirmation.ts`.
 */
export type OwnerConfirm = "none" | "phrase" | "touchid";
