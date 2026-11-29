import { expect, test, vi } from "vitest";
import type { SecretEnvelope } from "../../core/connection-profile.ts";
import { VAULT_PLUGIN_ID, VaultError, createVaultClient } from "./vault-client.ts";

const REF = "cmdr:v1:s3:5b568675-f842-4a96-83e0-78ae53d96024:0123456789abcdef0123456789abcdef";
const envelope: SecretEnvelope = { v: 1, target: "a".repeat(64), secret: { secretAccessKey: "s3cr3t-fixture" } };
const signal = new AbortController().signal;

type Call = { pluginId: string; method: string; input: { ref: string; secret?: string }; signal?: AbortSignal };
function fake(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  const callRpc = vi.fn(async (call: Call & { outputSchema: { parse(value: unknown): unknown } }) => {
    calls.push({ pluginId: call.pluginId, method: call.method, input: call.input, signal: call.signal });
    return call.outputSchema.parse(reply(call));
  });
  return { calls, client: createVaultClient({ callRpc } as never) };
}

test("put sends the whole envelope as one secret string under the plugin's Vault ref", async () => {
  const { calls, client } = fake(() => ({ stored: true }));
  await client.put(REF, envelope, signal);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ pluginId: "makosh-credential-vault", method: "experimental_put", input: { ref: REF }, signal });
  expect(VAULT_PLUGIN_ID).toBe("makosh-credential-vault");
  expect(JSON.parse(calls[0].input.secret!)).toEqual({ v: 1, target: "a".repeat(64), secret: { secretAccessKey: "s3cr3t-fixture" } });
});

test("get returns the parsed envelope", async () => {
  const { calls, client } = fake(() => ({ secret: JSON.stringify(envelope) }));
  await expect(client.get(REF, signal)).resolves.toEqual(envelope);
  expect(calls[0]).toMatchObject({ method: "experimental_get", input: { ref: REF } });
});

test("a missing record is credential_missing, not an error from the network", async () => {
  const { client } = fake(() => ({ secret: null }));
  await expect(client.get(REF, signal)).rejects.toMatchObject({ name: "VaultError", code: "auth_failed", reason: "credential_missing", retryable: false });
});

test.each([["not json"], ["{\"v\":2}"], [JSON.stringify({ v: 1, target: "x", secret: {} })]])("a damaged record %j is credential_missing", async (stored) => {
  const { client } = fake(() => ({ secret: stored }));
  await expect(client.get(REF, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
});

test("an unavailable Vault is credential_unavailable and retryable, and the cause text is dropped", async () => {
  const callRpc = vi.fn(async () => { throw new Error("Credential Vault: locked while handling s3cr3t-fixture"); });
  const client = createVaultClient({ callRpc } as never);
  for (const run of [() => client.put(REF, envelope, signal), () => client.get(REF, signal), () => client.remove(REF, signal)]) {
    const error = await run().then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(VaultError);
    expect(error).toMatchObject({ code: "auth_failed", reason: "credential_unavailable", retryable: true });
    expect(JSON.stringify([(error as Error).message, (error as Error).stack?.split("\n")[0], Reflect.get(error as object, "cause")])).not.toContain("s3cr3t-fixture");
  }
});

test("remove is idempotent: removed false is fine", async () => {
  const { calls, client } = fake(() => ({ removed: false }));
  await expect(client.remove(REF, signal)).resolves.toBeUndefined();
  expect(calls[0]).toMatchObject({ method: "experimental_remove", input: { ref: REF } });
});

test("a cancelled request stays a cancellation, not a Vault failure", async () => {
  const controller = new AbortController();
  controller.abort();
  const callRpc = vi.fn(async () => { throw new Error("aborted"); });
  const client = createVaultClient({ callRpc } as never);
  await expect(client.get(REF, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});
