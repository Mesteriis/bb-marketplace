import { expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { buildPlan } from "../../core/planner.ts";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { problemOf } from "../../ui/model.ts";
import { publicError } from "./rpc-handlers.ts";

it("plan rename on a provider without rename: the pair unsupported/capability_rename reaches the owner RPC and the UI text", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(parsePosix("/a.txt"), new Uint8Array([1]), "1");
  provider.dropCapability("rename");
  let failure: unknown;
  try {
    await buildPlan({
      kind: "rename", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/a.txt") }],
      targetDir: null, newName: { t: "b.txt" }, conflictPolicy: "ask", verify: "size",
    }, {
      provider: () => provider, now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => "00000000-0000-4000-8000-000000000028",
      limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
    }, new AbortController().signal);
  } catch (error) {
    failure = error;
  }
  const refusal = publicError(failure);
  expect(refusal.code).toBe("invalid");
  expect(JSON.parse(refusal.message)).toEqual({
    code: "unsupported", message: "The endpoint does not support rename", retryable: false, reason: "capability_rename",
  });
  // The UI reads the same wire error the way the host sends it.
  const hostError = Object.assign(new Error(refusal.message), { code: "invalid" });
  expect(problemOf(hostError)).toEqual({ code: "unsupported", message: "Эта точка доступа не умеет переименовывать" });
});

it("tls_rejected travels as connection_failed with its reason, not retryable", () => {
  const refusal = publicError(new CommanderError("connection_failed", "Certificate rejected", false, "tls_rejected"));
  expect(JSON.parse(refusal.message)).toEqual({ code: "connection_failed", message: "Certificate rejected", retryable: false, reason: "tls_rejected" });
  const hostError = Object.assign(new Error(refusal.message), { code: refusal.code });
  expect(problemOf(hostError).message).toBe("Сертификат сервера отклонён: отпечаток не совпал с закреплённым");
});
