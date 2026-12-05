// The owner's radar.* RPC; `bb` is already scoped to the archive right and the owner's session.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { radarRpcSchemas } from "../../../core/radar/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { IrpfError } from "../irpf/service.ts";
import type { RadarOwner } from "./owner.ts";
import { RadarError, type RadarRunner } from "./runner.ts";

export function registerRadarRpc(bb: BbPluginApi, owner: RadarOwner, runner: RadarRunner, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof RadarError || error instanceof IrpfError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(radarRpcSchemas), {
    "radar.findings": () => run(() => owner.findings()),
    "radar.finding": ({ id }) => run(() => owner.finding(id)),
    "radar.decide": ({ id, decision, until }) => run(actor => owner.decide(actor, id, decision, until)),
    "radar.previewRule": ({ id, rule }) => run(() => owner.previewRule(id, rule)),
    "radar.saveRule": ({ id, rule }) => run(actor => owner.saveRule(actor, id, rule)),
    "radar.runs": () => run(() => owner.runs()),
    "radar.runNow": () => run(() => runner.start("manual")),
    "radar.saveSettings": settings => run(actor => owner.saveSettings(actor, settings)),
  });
}
