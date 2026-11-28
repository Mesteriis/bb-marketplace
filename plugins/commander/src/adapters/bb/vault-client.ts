import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { SecretEnvelope } from "../../core/connection-profile.ts";

export const VAULT_PLUGIN_ID = "makosh-credential-vault";

/**
 * Credential Vault failed. The message is fixed text: nothing from the underlying error, which could carry the
 * secret, is kept (ADR 0003 §1). `credential_unavailable` and `credential_missing` become the reasons of
 * `auth_failed` once S25 adds those pairs to errors.ts; until then the RPC layer answers `auth_failed` without a
 * reason (a strict shape refuses an unknown reason) and this class carries the difference.
 */
export class VaultError extends Error {
  readonly code: "credential_unavailable" | "credential_missing";
  readonly retryable: boolean;
  constructor(code: "credential_unavailable" | "credential_missing") {
    super(code === "credential_unavailable" ? "Credential Vault is unavailable" : "The saved secret is missing");
    this.name = "VaultError";
    this.code = code;
    this.retryable = code === "credential_unavailable";
  }
}

/** The port the profile code uses; the only place that knows Vault's method names. */
export interface VaultClient {
  put(ref: string, envelope: SecretEnvelope, signal: AbortSignal): Promise<void>;
  /** Throws `credential_missing` when there is no usable record, `credential_unavailable` when Vault cannot answer. */
  get(ref: string, signal: AbortSignal): Promise<SecretEnvelope>;
  /** Idempotent: removing an absent ref succeeds. */
  remove(ref: string, signal: AbortSignal): Promise<void>;
}

const stored = z.object({ stored: z.literal(true) });
const got = z.object({ secret: z.string().nullable() });
const removed = z.object({ removed: z.boolean() });

export function createVaultClient(plugins: Pick<BbPluginApi["sdk"]["plugins"], "callRpc">): VaultClient {
  async function call<S extends z.ZodType>(method: string, input: { ref: string; secret?: string }, outputSchema: S, signal: AbortSignal): Promise<z.output<S>> {
    try {
      return await plugins.callRpc({ pluginId: VAULT_PLUGIN_ID, method, input, outputSchema, signal }) as z.output<S>;
    } catch {
      // A cancelled request is a cancellation, not a Vault failure.
      signal.throwIfAborted();
      throw new VaultError("credential_unavailable");
    }
  }
  return {
    async put(ref, envelope, signal) {
      await call("experimental_put", { ref, secret: JSON.stringify(SecretEnvelope.parse(envelope)) }, stored, signal);
    },
    async get(ref, signal) {
      const { secret } = await call("experimental_get", { ref }, got, signal);
      if (secret === null) throw new VaultError("credential_missing");
      try {
        return SecretEnvelope.parse(JSON.parse(secret));
      } catch {
        throw new VaultError("credential_missing");
      }
    },
    async remove(ref, signal) {
      await call("experimental_remove", { ref }, removed, signal);
    },
  };
}
