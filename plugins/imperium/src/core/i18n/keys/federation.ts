// i18n area `federation` (owner: P3.1). Keys only; Russian strings live in src/ui/i18n/ru/federation.ts.
// Registered by the integrator (one line each in keys.ts and ru.ts, plus the area name in i18n.test.ts, README §2.3).
export const FEDERATION_KEYS = [
  "federation.error.unsupported_protocol",
  "federation.error.unsupported_kind",
  "federation.error.out_of_scope",
  "federation.error.not_admitted",
  "federation.error.revoked",
  "federation.error.quarantined",
  "federation.error.stale_epoch",
  "federation.error.stale_fence",
  "federation.error.bad_signature",
  "federation.error.wrong_recipient",
  "federation.error.replay",
  "federation.error.dispatch_conflict",
  "federation.error.model_unavailable",
  "federation.error.skill_missing",
  "federation.error.mcp_unavailable",
  "federation.error.project_unavailable",
  "federation.error.capacity_exceeded",
  "federation.error.artifact_corrupt",
  "federation.error.artifact_too_large",
  "federation.error.git_objects_unavailable",
  "federation.error.buffer_full",
  "federation.error.lease_expired",
  "federation.error.offline_limit",
  "federation.error.peer_internal",
] as const;

export type FederationKey = (typeof FEDERATION_KEYS)[number];
