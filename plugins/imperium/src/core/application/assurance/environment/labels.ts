// Метка режима среды в записях подтверждения (P3B-06, ADR-0011 §0, §1а, D12, D14; permissions.md §5в): `approval`, `review.verify`,
// `acceptance.record`. Запись без метки среды — `invalid_record`. «С гарантией» (`owner_secret`) — только подтверждение владельца
// (A2) на экземпляре в режиме Г; приёмка агентом, даже `attested`, всегда `advisory`.
import { approvalLabel, type ApprovalLabel } from "../approval.ts";
import { ENV_MODES, type EnvMode } from "../../envelope.ts";

export const LABELED_RECORDS = ["approval", "review.verify", "acceptance.record"] as const;
export type LabeledRecord = (typeof LABELED_RECORDS)[number];

export type LabelCheck =
  | { readonly ok: true; readonly label: ApprovalLabel }
  | { readonly ok: false; readonly code: "invalid_record"; readonly kind: LabeledRecord };

const isEnvMode = (v: unknown): v is EnvMode => typeof v === "string" && (ENV_MODES as readonly string[]).includes(v);

/** Приёмка (`review.verify`, `acceptance.record`) получает гарантию только от A2; `approval` — само доказательство владельца. */
const guaranteeAllowed = (kind: LabeledRecord, assurance: unknown): boolean => kind === "approval" || assurance === "A2";

export function requireEnvLabel(kind: LabeledRecord, record: { readonly env_mode?: unknown; readonly assurance?: unknown }): LabelCheck {
  const mode = record.env_mode;
  if (!isEnvMode(mode)) return { ok: false, code: "invalid_record", kind };
  if (guaranteeAllowed(kind, record.assurance)) return { ok: true, label: approvalLabel(mode) };
  return { ok: true, label: { ...approvalLabel("P"), env_mode: mode } };
}
