// Отказ права по решению guard: один вид ответа у первичной проверки (`execute.ts`) и у права по факту (`ops/register.ts`).
import { OperationError, operationError } from "./errors.ts";
import type { ErrorParams } from "./result.ts";

const UNSTABLE_GUARD_REASONS: ReadonlySet<string> = new Set(["snapshot_unavailable", "env_mode_required", "guard_invalid", "basis_conflict"]);

/** Отказ guard: причина — в `params.reason`; нестабильные причины (состояние прав не загружено) — временный отказ (T235 R-02). */
export function denial(decision: unknown): OperationError {
  const denied = decision as { code?: unknown; params?: ErrorParams } | null | undefined;
  const code = typeof denied?.code === "string" ? denied.code : "guard_invalid";
  return new OperationError(operationError("permission_denied", { ...(denied?.params ?? {}), reason: code }, { retryable: UNSTABLE_GUARD_REASONS.has(code) }));
}
