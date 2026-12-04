// The savings goals RPC; `bb` is already scoped to the owner's archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { goalsRpcSchemas } from "../../../core/goals/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { GoalError, type Goals } from "./service.ts";

export function registerGoals(bb: BbPluginApi, goals: Goals, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof GoalError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(goalsRpcSchemas), {
    "goals.list": ({ includeArchived }) => run(() => goals.list(includeArchived ?? false)),
    "goals.save": input => run(actor => goals.save(actor, input)),
    "goals.archive": ({ id, archived }) => run(actor => goals.archive(actor, id, archived)),
    "goals.allocate": input => run(actor => goals.allocate(actor, input)),
    "goals.history": ({ id }) => run(() => goals.history(id)),
  });
}
