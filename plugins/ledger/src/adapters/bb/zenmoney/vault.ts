// ZenMoney secrets in Credential Vault, in the namespace BB derives from this plugin's id: the application's consumer
// key and secret, and the owner's tokens. Ledger's database, journal, logs, backups and RPC answers never hold them.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const vaultPlugin = "makosh-credential-vault";
const VAULT_TIMEOUT_MS = 5_000;
const appRef = "ledger-zenmoney:v1:app";
const tokenRef = "ledger-zenmoney:v1:token";

export class ZenmoneyVaultUnavailable extends Error {
  constructor() {
    super("Хранилище ключей Credential Vault недоступно.");
    this.name = "ZenmoneyVaultUnavailable";
  }
}

const app = z.strictObject({ key: z.string().min(1).max(256), secret: z.string().min(1).max(512) });
const token = z.strictObject({ access: z.string().min(1).max(4096), refresh: z.string().min(1).max(4096).nullable(),
  expiresAt: z.int().nullable() });
export type ZenmoneyApp = z.output<typeof app>;
export type ZenmoneyToken = z.output<typeof token>;

export type ZenmoneyVault = {
  app(): Promise<ZenmoneyApp | null>;
  putApp(value: ZenmoneyApp): Promise<void>;
  token(): Promise<ZenmoneyToken | null>;
  putToken(value: ZenmoneyToken): Promise<void>;
  removeToken(): Promise<void>;
};

export function vaultZenmoney(plugins: BbPluginApi["sdk"]["plugins"]): ZenmoneyVault {
  async function call<T>(method: string, input: Record<string, string>, outputSchema: z.ZodType<T>) {
    try {
      return await plugins.callRpc({ pluginId: vaultPlugin, method, input, outputSchema, signal: AbortSignal.timeout(VAULT_TIMEOUT_MS) });
    } catch {
      throw new ZenmoneyVaultUnavailable();
    }
  }
  async function read<T>(ref: string, schema: z.ZodType<T>) {
    const { secret } = await call("experimental_get", { ref }, z.object({ secret: z.string().nullable() }));
    if (secret === null) return null;
    try {
      return schema.parse(JSON.parse(secret));
    } catch {
      return null;
    }
  }
  const write = async (ref: string, value: unknown) => {
    await call("experimental_put", { ref, secret: JSON.stringify(value) }, z.object({ stored: z.literal(true) }));
  };
  return {
    app: () => read(appRef, app),
    putApp: value => write(appRef, app.parse(value)),
    token: () => read(tokenRef, token),
    putToken: value => write(tokenRef, token.parse(value)),
    async removeToken() {
      await call("experimental_remove", { ref: tokenRef }, z.object({ removed: z.boolean() }));
    },
  };
}
