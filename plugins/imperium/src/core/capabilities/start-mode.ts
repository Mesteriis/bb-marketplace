// P3D-01e (решения T427, T257): режим запуска по фактам зонда. Чистая функция: базы и хоста не читает.
import type { BlockedKey } from "../i18n/keys/blocked.ts";
import type { CapabilityRow } from "../ports/capability-row.ts";
import { surfaceVerdict } from "./surface-verdict.ts";

export interface StartFacts {
  readonly storageReady: boolean;
  readonly probe: { readonly status: "ok" | "failed" | "timeout" | "pending" };
  readonly rows: readonly Pick<CapabilityRow, "surface" | "available" | "detail">[];
}

export interface StartMode {
  readonly mode: "normal" | "read_only" | "safe";
  readonly blockKey: BlockedKey | null;
}

const UNKNOWN: StartMode = { mode: "safe", blockKey: "blocked.capability_unknown" };

/** Пока сверка этого запуска не прошла, доказанного «норма» режим не показывает (D893): зонд уже ответил, а выдача закрыта. */
export const modeBeforeReconcile = (probed: StartMode, reconciled: boolean): StartMode => (probed.mode === "normal" && !reconciled ? UNKNOWN : probed);

/** Порядок правил значим: хранилище, отказ зонда, доказанное отсутствие чтения тредов, недоказанное, норма. */
export function startModeOf(facts: StartFacts): StartMode {
  if (!facts.storageReady) return { mode: "safe", blockKey: "blocked.storage_missing" };
  if (facts.probe.status !== "ok") return UNKNOWN;
  const threads = surfaceVerdict(facts.rows.find((r) => r.surface === "B2") ?? null);
  if (threads === "absent") return { mode: "read_only", blockKey: "blocked.threads_read_missing" };
  return threads === "proven" ? { mode: "normal", blockKey: null } : UNKNOWN;
}
