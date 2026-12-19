// Закрытый список ошибок протокола (protocol.md §12): код, ключ русского сообщения, сообщение, `retryable`.
// Внутренняя причина (стек, значения ключей) в ошибку не попадает. Ключи — область i18n `federation` (src/core/i18n/keys/federation.ts),
// русские тексты — src/ui/i18n/ru/federation.ts (README §2.3).
import type { FederationKey } from "../../i18n/keys/federation.ts";

export const FED_ERROR_CODES = [
  "UnsupportedProtocol", "UnsupportedKind", "OutOfScope", "NotAdmitted", "Revoked", "Quarantined", "StaleEpoch", "StaleFence",
  "BadSignature", "WrongRecipient", "Replay", "DispatchConflict", "ModelUnavailable", "SkillMissing", "McpUnavailable",
  "ProjectUnavailable", "CapacityExceeded", "ArtifactCorrupt", "ArtifactTooLarge", "GitObjectsUnavailable", "BufferFull",
  "LeaseExpired", "OfflineLimit", "PeerInternal",
] as const;

export type FedErrorCode = (typeof FED_ERROR_CODES)[number];

export interface FedErrorInfo {
  readonly i18nKey: FederationKey;
  readonly retryable: boolean;
}

export interface FedError extends FedErrorInfo {
  readonly code: FedErrorCode;
}

const e = (key: string, retryable: boolean): FedErrorInfo => ({ i18nKey: `federation.error.${key}` as FederationKey, retryable });

export const FED_ERRORS: Readonly<Record<FedErrorCode, FedErrorInfo>> = {
  UnsupportedProtocol: e("unsupported_protocol", false),
  UnsupportedKind: e("unsupported_kind", false),
  OutOfScope: e("out_of_scope", false),
  NotAdmitted: e("not_admitted", false),
  Revoked: e("revoked", false),
  Quarantined: e("quarantined", false),
  StaleEpoch: e("stale_epoch", true),
  StaleFence: e("stale_fence", false),
  BadSignature: e("bad_signature", false),
  WrongRecipient: e("wrong_recipient", false),
  Replay: e("replay", false),
  DispatchConflict: e("dispatch_conflict", false),
  ModelUnavailable: e("model_unavailable", true),
  SkillMissing: e("skill_missing", false),
  McpUnavailable: e("mcp_unavailable", true),
  ProjectUnavailable: e("project_unavailable", false),
  CapacityExceeded: e("capacity_exceeded", true),
  ArtifactCorrupt: e("artifact_corrupt", true),
  ArtifactTooLarge: e("artifact_too_large", false),
  GitObjectsUnavailable: e("git_objects_unavailable", true),
  BufferFull: e("buffer_full", true),
  LeaseExpired: e("lease_expired", true),
  OfflineLimit: e("offline_limit", false),
  PeerInternal: e("peer_internal", true),
};

/** `retryable` задан для кода (§12); переопределение — только для случая, где повтор заведомо бесполезен (конверт больше лимита). */
export function fedError(code: FedErrorCode, override: { readonly retryable?: boolean } = {}): FedError {
  const info = FED_ERRORS[code];
  return { code, ...info, retryable: override.retryable ?? info.retryable };
}
