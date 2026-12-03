// The owner's subscriptions RPC; `bb` is already scoped to the owner's archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { subscriptionRpcSchemas } from "../../../core/subscriptions/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { PersonalError } from "../personal/service.ts";
import { SubscriptionError, type Subscriptions } from "./service.ts";

export function registerSubscriptions(bb: BbPluginApi, subscriptions: Subscriptions, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      // «Применить к её операциям» labels through «Личные финансы»: its refusals reach the owner as they are.
      if (error instanceof SubscriptionError || error instanceof PersonalError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(subscriptionRpcSchemas), {
    "subscriptions.list": filter => run(() => subscriptions.list(filter)),
    "subscriptions.get": ({ id }) => run(() => subscriptions.get(id)),
    "subscriptions.create": input => run(actor => subscriptions.create(actor, input)),
    "subscriptions.update": input => run(actor => subscriptions.update(actor, input)),
    "subscriptions.merge": ({ id, other }) => run(actor => subscriptions.merge(actor, id, other)),
    "subscriptions.confirm": ({ id, confirmed }) => run(actor => subscriptions.confirm(actor, id, confirmed)),
    "subscriptions.hide": ({ id, hidden }) => run(actor => subscriptions.hide(actor, id, hidden)),
    "subscriptions.cancel": ({ id, date }) => run(actor => subscriptions.cancel(actor, id, date)),
    "subscriptions.unmerge": ({ id, part }) => run(actor => subscriptions.unmerge(actor, id, part)),
    "subscriptions.previewApply": ({ id, overwriteManual }) => run(() => subscriptions.previewApply(id, overwriteManual)),
    "subscriptions.applyToOperations": ({ id, confirmation, overwriteManual }) =>
      run(actor => subscriptions.applyToOperations(actor, id, confirmation, overwriteManual)),
    "subscriptions.forecast": ({ horizon }) => run(() => subscriptions.forecast(horizon)),
  });
}
