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
  });
}

export function registerSubscriptionsRpc(bb: BbPluginApi, subscriptions: ReturnType<typeof openSubscriptions>, resolveActor: () => Actor) {
  registerSubscriptions(bb, subscriptions, resolveActor);
}
