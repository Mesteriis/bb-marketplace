// The owner's «IRPF» RPC; `bb` is already scoped to the archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { irpfRpcSchemas } from "../../../core/irpf/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { IrpfError, type Irpf } from "./service.ts";
import { IrpfFormatError } from "./store.ts";

export function registerIrpf(bb: BbPluginApi, irpf: Irpf, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof IrpfError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      if (error instanceof IrpfFormatError) throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
      if (error instanceof z.ZodError) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.issues.map(issue => issue.message).join(" ") });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(irpfRpcSchemas), {
    "irpf.deductions": ({ year }) => run(() => irpf.deductions(year)),
    "irpf.previewAsset": input => run(() => irpf.previewAsset(input)),
    "irpf.saveAsset": input => run(actor => irpf.saveAsset(actor, input)),
    "irpf.removeAsset": ({ id }) => run(actor => irpf.removeAsset(actor, id)),
    "irpf.annual": ({ year }) => run(actor => irpf.annual(actor, year)),
    "irpf.settings": ({ year }) => run(() => irpf.settings(year)),
    "irpf.saveSettings": input => run(actor => irpf.saveSettings(actor, input)),
    "irpf.residence": () => run(() => irpf.residence()),
    "irpf.saveResidence": input => run(actor => irpf.saveResidence(actor, input)),
    "irpf.rules": () => run(() => irpf.rules()),
    "irpf.previewRule": input => run(() => irpf.previewRule(input)),
    "irpf.saveRule": input => run(actor => irpf.saveRule(actor, input)),
    "irpf.removeRule": ({ id }) => run(actor => irpf.removeRule(actor, id)),
    "irpf.family": () => run(() => irpf.family()),
    "irpf.saveFamily": input => run(actor => irpf.saveFamily(actor, input)),
    "irpf.saveFiling": ({ year, filing }) => run(actor => irpf.saveFiling(actor, year, filing)),
    "irpf.previewReopen": ({ year }) => run(actor => irpf.previewReopen(actor, year)),
    "irpf.reopenYear": ({ year, confirmation }) => run(actor => irpf.reopenYear(actor, year, confirmation)),
  });
}
