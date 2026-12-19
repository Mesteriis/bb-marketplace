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
];

describe("область application", () => {
  it("ключи равны литералу", () => {
    expect([...APPLICATION_KEYS]).toEqual(LITERAL);
  });
  it("размер области — 29", () => {
    expect(APPLICATION_KEYS.length).toBe(29);
    expect(new Set(APPLICATION_KEYS).size).toBe(29);
  });
});
