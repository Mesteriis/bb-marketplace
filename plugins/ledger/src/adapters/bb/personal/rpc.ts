// The owner's personal operations RPC; `bb` is already scoped to the owner's archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { personalRpcSchemas } from "../../../core/personal/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { PersonalError, type Personal } from "./service.ts";

export function registerPersonal(bb: BbPluginApi, personal: Personal, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof PersonalError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(personalRpcSchemas), {
    "personal.operations": filter => run(() => personal.operations(filter)),
    "personal.label": input => run(actor => personal.label(actor, input)),
    "personal.categories": () => run(() => personal.categories()),
    "personal.createCategory": input => run(actor => personal.createCategory(actor, input)),
    "personal.renameCategory": ({ id, name }) => run(actor => personal.renameCategory(actor, id, name)),
    "personal.hideCategory": ({ id, hidden }) => run(actor => personal.hideCategory(actor, id, hidden)),
    "personal.rules": () => run(() => personal.rules()),
    "personal.createRule": input => run(actor => personal.createRule(actor, input)),
    "personal.updateRule": input => run(actor => personal.updateRule(actor, input)),
    "personal.reorderRules": ({ order }) => run(actor => personal.reorderRules(actor, order)),
    "personal.ruleImpact": input => run(() => personal.ruleImpact(input as Parameters<Personal["ruleImpact"]>[0])),
    "personal.deleteRule": ({ id }) => run(actor => personal.deleteRule(actor, id)),
    "personal.previewRule": ({ id }) => run(() => personal.previewRule(id)),
    "personal.applyRule": ({ id, confirmation }) => run(actor => personal.applyRule(actor, id, confirmation)),
    "personal.summary": ({ month }) => run(() => personal.summary(month)),
  });
}
