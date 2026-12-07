// The owner's contractActions.* RPC; `bb` is already scoped to the registry right and the owner's session.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { contractActionRpcSchemas } from "../../../core/contract-review/package-run.ts";
import { ReviewError } from "../contract-review/runner.ts";
import type { ActionOwner } from "./owner.ts";

export function registerActionRpc(bb: BbPluginApi, owner: ActionOwner, authorize: () => unknown) {
  async function run<T>(action: () => T | Promise<T>) {
    authorize();
    try {
      return await action();
    } catch (error) {
      if (error instanceof ReviewError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(contractActionRpcSchemas), {
    "contractActions.view": ({ contractId }) => run(() => owner.view(contractId)),
    "contractActions.preview": ({ contractId, assessmentId, form }) => run(() => owner.preview(contractId, assessmentId, form)),
    "contractActions.start": ({ contractId, assessmentId, form }) => run(() => owner.start(contractId, assessmentId, form)),
    "contractActions.export": ({ contractId, packageId, format }) => run(() => owner.exportPackage(contractId, packageId, format)),
    "contractActions.pending": () => run(() => owner.pending()),
  });
}
