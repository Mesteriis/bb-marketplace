// P3B-01 (T075): область i18n `application`. Литерал ключей и размера переписан вручную, не импортом из агрегатора.
import { describe, expect, it } from "vitest";
import { APPLICATION_KEYS } from "./application.ts";

const LITERAL = [
  "status.ok", "status.pending", "status.outcome_unknown",
  "error.invalid_envelope", "error.unknown_operation", "error.permission_denied", "error.rev_conflict",
  "error.adapter_rejected", "error.invalid_argument", "error.constraint_violation", "error.safe_mode",
  "error.transaction_aborted", "error.internal_error", "error.command_id_reused", "error.operation_failed", "error.rev_unchecked",
  "permission.reason.unknown_action", "permission.reason.unknown_action_for_subject", "permission.reason.assurance_too_low",
  "permission.reason.claimed_closed_set", "permission.reason.explicit_deny", "permission.reason.not_granted", "permission.reason.expired",
  "permission.reason.separation_violation", "permission.reason.env_mode_required", "permission.reason.pause_owned_by_owner",
  "permission.reason.snapshot_unavailable", "permission.reason.approval_required", "permission.reason.guard_invalid",
  // P3B-03
  "error.stored_outcome_malformed",
  "error.owner_not_verified",
  "error.recovery_code_invalid",
  "error.recovery_not_pending",
  "error.recovery_pending",
  "error.recovery_pending_malformed",
  "error.recovery_too_early",
  "error.ceremony_required",
  "error.kdf_params_invalid",
  "error.public_key_invalid",
  "owner.reason.unconfigured",
  "owner.reason.no_active_credential",
  "owner.reason.owner_locked",
  "owner.reason.proof_malformed",
  "owner.reason.credential_revoked",
  "owner.reason.proof_expired",
  "owner.reason.proof_ttl_too_long",
  "owner.reason.session_not_allowed",
  "owner.reason.payload_mismatch",
  "owner.reason.proof_replayed",
  "owner.reason.delegation_invalid",
  "owner.reason.bad_signature",
  "owner.reason.storage_unavailable",
  "owner.reason.transport_not_allowed",
  "owner.reason.already_configured",
  "owner.reason.passphrase_too_weak",
  "owner.reason.kdf_params_invalid",
  "owner.reason.public_key_invalid",
  "error.recovery_hash_invalid",
  "owner.reason.recovery_hash_invalid",
  "owner.reason.unlock_code_invalid",
  "owner.reason.unlock_locked",
  "assurance.level.advisory",
  "assurance.level.owner_secret",
];

describe("область application", () => {
  it("ключи равны литералу", () => {
    expect([...APPLICATION_KEYS]).toEqual(LITERAL);
  });
  it("размер области — 63", () => {
    expect(APPLICATION_KEYS.length).toBe(63);
    expect(new Set(APPLICATION_KEYS).size).toBe(63);
  });
});
