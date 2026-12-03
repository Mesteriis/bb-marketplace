// The subscriptions wired to «Личные финансы» (labelled operations, categories, the owner's labels) and ZenMoney.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import type { AccountStore } from "../accounts/store.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import { registerSubscriptions } from "../subscriptions/rpc.ts";
import { createSubscriptions } from "../subscriptions/service.ts";
import { openSubscriptionStore } from "../subscriptions/store.ts";

export function openSubscriptions(db: ImportDatabase, deps: {
  personal: Personal; accounts: AccountStore; today(): string; waiting?(): ReadonlySet<string>;
}) {
  return createSubscriptions({
    db, store: openSubscriptionStore(db), today: deps.today,
    operations: () => deps.personal.all(),
    categories: () => deps.personal.categories().categories,
    accounts: () => deps.accounts.views(),
    label: (actor, input) => deps.personal.label(actor, input),
    waiting: deps.waiting,
    // Read when used: the registry may be unavailable while the accounts still work.
    clients: () => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get()
      ? db.prepare("SELECT id, json_extract(body, '$.name') AS name FROM ledger_registry_records WHERE kind='client' ORDER BY id").all()
        .map(row => ({ id: String(row.id), name: String(row.name ?? row.id) }))
      : [],
  });
}

export function registerSubscriptionsRpc(bb: BbPluginApi, subscriptions: ReturnType<typeof openSubscriptions>, resolveActor: () => Actor) {
  registerSubscriptions(bb, subscriptions, resolveActor);
}
