// The owner's radar.* RPC of the opportunities and the questionnaire; `bb` is already scoped to the archive right and
// the owner's session.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { opportunityRpcSchemas } from "../../../core/radar/opportunity-contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { OpportunityOwner } from "./opportunity-owner.ts";
import type { OpportunityRunner } from "./opportunity-runner.ts";
import { RadarError } from "./run-core.ts";

export function registerOpportunityRpc(bb: BbPluginApi, owner: OpportunityOwner, runner: OpportunityRunner, resolveActor: () => Actor,
  /** A write of the owner: the main chat's summary follows it. */
  changed: () => void) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof RadarError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(opportunityRpcSchemas), {
    "radar.opportunities": () => run(() => owner.lists()),
    "radar.opportunity": ({ id }) => run(() => owner.one(id)),
    "radar.decideOpportunity": ({ id, decision, until, reason, note, scope, filedOn }) => run(async actor => {
      const result = await owner.decide(actor, id, decision, until, reason, note, scope, filedOn);
      if (result.changed) changed();
      return result;
    }),
    "radar.checkDocument": ({ id, index, done }) => run(actor => owner.checkDocument(actor, id, index, done)),
    "radar.questionnaire": () => run(() => owner.questionnaire()),
    "radar.saveQuestionnaire": value => run(actor => owner.saveQuestionnaire(actor, value)),
    "radar.runOpportunities": () => run(() => runner.start("manual")),
  });
}
