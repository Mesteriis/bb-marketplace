import { describe, expect, it } from "vitest";
import { FED_ERROR_CODES, FED_ERRORS, fedError } from "./errors.ts";

describe("закрытый список ошибок протокола (protocol.md §12)", () => {
  it("коды — ровно список §12 в порядке документа", () => {
    expect(FED_ERROR_CODES).toEqual([
      "UnsupportedProtocol", "UnsupportedKind", "OutOfScope", "NotAdmitted", "Revoked", "Quarantined", "StaleEpoch", "StaleFence",
      "BadSignature", "WrongRecipient", "Replay", "DispatchConflict", "ModelUnavailable", "SkillMissing", "McpUnavailable",
      "ProjectUnavailable", "CapacityExceeded", "ArtifactCorrupt", "ArtifactTooLarge", "GitObjectsUnavailable", "BufferFull",
      "LeaseExpired", "OfflineLimit", "PeerInternal",
    ]);
  });

  it("retryable задан литерально для каждого кода", () => {
    const retryable = FED_ERROR_CODES.filter((c) => FED_ERRORS[c].retryable);
    expect(retryable).toEqual([
      "StaleEpoch", "ModelUnavailable", "McpUnavailable", "CapacityExceeded", "ArtifactCorrupt", "GitObjectsUnavailable", "BufferFull", "LeaseExpired", "PeerInternal",
    ]);
  });

  it("у каждого кода ключ вида federation.error.<snake> из области i18n federation", () => {
    expect(FED_ERRORS.BadSignature.i18nKey).toBe("federation.error.bad_signature");
    expect(FED_ERRORS.GitObjectsUnavailable.i18nKey).toBe("federation.error.git_objects_unavailable");
    for (const code of FED_ERROR_CODES) expect(FED_ERRORS[code].i18nKey).toMatch(/^federation\.error\.[a-z_]+$/);
  });

  it("fedError не несёт внутренней причины", () => {
    expect(fedError("Replay")).toEqual({ code: "Replay", i18nKey: "federation.error.replay", retryable: false });
  });
});
