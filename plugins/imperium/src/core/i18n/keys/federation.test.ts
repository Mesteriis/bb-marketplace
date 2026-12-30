// P31-02: область i18n `federation` (коды protocol.md §12). Литерал ключей и размера переписан вручную, не импортом из агрегатора.
import { describe, expect, it } from "vitest";
import { FEDERATION_KEYS } from "./federation.ts";

const LITERAL = [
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
];

describe("область federation", () => {
  it("ключи равны литералу", () => {
    expect([...FEDERATION_KEYS]).toEqual(LITERAL);
  });
  it("размер области — 24, повторов нет", () => {
    expect(FEDERATION_KEYS.length).toBe(24);
    expect(new Set(FEDERATION_KEYS).size).toBe(24);
  });
});
