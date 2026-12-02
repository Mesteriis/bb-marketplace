import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { OfflineRefusal, outbound } from "./outbound.ts";

const vaultPlugin = "makosh-credential-vault";
/** A locked Vault waiting for Keychain approval must not hold a screen: give up and report it unavailable. */
const VAULT_TIMEOUT_MS = 5_000;

export class KeyStoreUnavailable extends Error {
  constructor() {
    super("Хранилище ключей Credential Vault недоступно.");
    this.name = "KeyStoreUnavailable";
  }
}

export type JiraKeyStore = {
  get(connectionId: string, signal?: AbortSignal): Promise<string | null>;
  put(connectionId: string, key: string, signal?: AbortSignal): Promise<void>;
  remove(connectionId: string, signal?: AbortSignal): Promise<void>;
};

/**
 * Jira API keys live in Credential Vault, one entry per connection, in the
 * namespace BB derives from this plugin's ID. Ledger's database, backups and
 * RPC responses never hold them. Vault errors are reported without detail.
 */
export function vaultJiraKeys(plugins: BbPluginApi["sdk"]["plugins"]): JiraKeyStore {
  const ref = (connectionId: string) => `ledger-jira:v1:${connectionId}`;
  async function call<T>(method: string, input: Record<string, string>, outputSchema: z.ZodType<T>, signal?: AbortSignal) {
    try {
      const deadline = AbortSignal.timeout(VAULT_TIMEOUT_MS);
      return await outbound(() => plugins.callRpc({ pluginId: vaultPlugin, method, input, outputSchema,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline }));
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof OfflineRefusal) throw error;
      throw new KeyStoreUnavailable();
    }
  }
  return {
    async get(connectionId, signal) {
      const { secret } = await call("experimental_get", { ref: ref(connectionId) },
        z.object({ secret: z.string().nullable() }), signal);
      return secret;
    },
    async put(connectionId, key, signal) {
      await call("experimental_put", { ref: ref(connectionId), secret: key }, z.object({ stored: z.literal(true) }), signal);
    },
    async remove(connectionId, signal) {
      await call("experimental_remove", { ref: ref(connectionId) }, z.object({ removed: z.boolean() }), signal);
    },
  };
}
