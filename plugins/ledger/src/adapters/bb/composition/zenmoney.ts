// The ZenMoney sync wired to the owner's accounts, the personal categories and Credential Vault.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AccountView } from "../../../core/accounts/model.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { categoryList } from "../../../core/personal/categories.ts";
import type { ImportDatabase } from "../import.ts";
import { openPersonalStore } from "../personal/store.ts";
import { openZenmoneyLedger } from "../zenmoney/apply.ts";
import { createZenmoneyConnection } from "../zenmoney/connection.ts";
import { callbackPath, registerZenmoney } from "../zenmoney/rpc.ts";
import { createZenmoneyService } from "../zenmoney/service.ts";
import { openZenmoneyStore } from "../zenmoney/store.ts";
import { zenmoneyTransport } from "../zenmoney/transport.ts";
import { vaultZenmoney } from "../zenmoney/vault.ts";

/** The store and the ledger transfer, opened before the bank import hooks and the transfers need them. */
export function openZenmoney(db: ImportDatabase) {
  const store = openZenmoneyStore(db);
  return { store, ledger: openZenmoneyLedger(db, store) };
}

/** `BB_SERVER_URL` when BB passes it to plugins (to be confirmed on the live BB), else BB's default local address. */
export function zenmoneyRedirectUri(pluginId: string, base = process.env.BB_SERVER_URL) {
  const origin = (base && /^https?:\/\/[^/]+$/u.test(base.replace(/\/$/u, "")) ? base.replace(/\/$/u, "") : "http://127.0.0.1:38886");
  return `${origin}/api/v1/plugins/${pluginId}/http${callbackPath}`;
}

/** `bb` is scoped to the owner's archive right; the return route and the schedule need no session. */
export function registerZenmoneyScreen(bb: BbPluginApi, deps: {
  db: ImportDatabase; opened: ReturnType<typeof openZenmoney>; accounts(): AccountView[]; stored(): void; resolveActor: () => Actor; session: () => string | undefined; sessionAlive(token: string): boolean;
  /** The sync's confirmation of transfers ZenMoney knows (small slice 16). */
  confirmTransfers?(): number | Promise<number>;
  /** Ledger accounts for ZenMoney accounts bound nowhere (the owner's word of 11.12.2026). */
  autoAccounts?: Parameters<typeof createZenmoneyService>[0]["autoAccounts"];
}) {
  const { store, ledger } = deps.opened;
  const personal = openPersonalStore(deps.db);
  const transport = zenmoneyTransport();
  const warn = (message: string) => bb.log.warn(message);
  const connection = createZenmoneyConnection({ store, vault: vaultZenmoney(bb.sdk.plugins), transport,
    redirectUri: zenmoneyRedirectUri(bb.pluginId), sessionAlive: deps.sessionAlive, warn });
  const service = createZenmoneyService({ db: deps.db, store, ledger, connection, transport, accounts: deps.accounts,
    categories: () => categoryList(personal.categories()), stored: deps.stored, confirmTransfers: deps.confirmTransfers, warn,
    autoAccounts: deps.autoAccounts });
  registerZenmoney(bb, { service, connection, store, resolveActor: deps.resolveActor, session: deps.session });
  return service;
}
