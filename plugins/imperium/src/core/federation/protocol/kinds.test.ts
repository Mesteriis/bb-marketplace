import { describe, expect, it } from "vitest";
import { isKnownKind, KNOWN_KINDS, requiredScope } from "./kinds.ts";

describe("kind протокола (protocol.md §2)", () => {
  it("список известных kind — литерал таблицы §2 (+ health.degraded из §4)", () => {
    expect(KNOWN_KINDS).toEqual([
      "join.request", "join.decision", "hello", "hello.ack", "capabilities.snapshot", "preflight.request", "preflight.result",
      "assignment.offer", "assignment.accept", "assignment.reject", "dispatch.registered", "dispatch.bound", "dispatch.unknown",
      "attempt.event", "attempt.result", "attempt.stop", "attempt.stop.ack", "attempt.message", "attempt.view.request",
      "attempt.view.response", "drain", "drain.ack", "revoke", "revoke.ack", "key.rotate", "epoch.advance", "epoch.confirm",
      "reconcile.report", "usage.report", "health.degraded",
    ]);
  });

  it("artifact.* и git.* — семейства; неизвестное — нет", () => {
    expect(isKnownKind("artifact.chunk")).toBe(true);
    expect(isKnownKind("git.bundle.put")).toBe(true);
    expect(isKnownKind("artifact.")).toBe(false);
    expect(isKnownKind("artifacts.x")).toBe(false);
    expect(isKnownKind("assignment.offer.v2")).toBe(false);
    expect(isKnownKind("")).toBe(false);
  });

  it("scope: рукопожатие без scope, остальное — по первому сегменту", () => {
    expect(requiredScope("join.request")).toBeNull();
    expect(requiredScope("hello")).toBeNull();
    expect(requiredScope("hello.ack")).toBeNull();
    expect(requiredScope("assignment.offer")).toBe("assignment");
    expect(requiredScope("attempt.stop.ack")).toBe("attempt");
    expect(requiredScope("git.bundle.put")).toBe("git");
  });
});
