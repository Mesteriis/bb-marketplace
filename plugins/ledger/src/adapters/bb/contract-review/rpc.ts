// The owner's contractReview.* RPC; `bb` is already scoped to the registry right and the owner's session.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { contractReviewRpcSchemas } from "../../../core/contract-review/contract.ts";
import type { ReviewOwner } from "./owner.ts";
import { ReviewError } from "./runner.ts";

export function registerReviewRpc(bb: BbPluginApi, owner: ReviewOwner, authorize: () => unknown) {
  async function run<T>(action: () => T | Promise<T>) {
    authorize();
    try {
      return await action();
    } catch (error) {
      if (error instanceof ReviewError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(contractReviewRpcSchemas), {
    "contractReview.view": ({ contractId }) => run(() => owner.view(contractId)),
    "contractReview.version": ({ contractId, assessmentId }) => run(() => owner.version(contractId, assessmentId)),
    "contractReview.start": ({ contractId, again }) => run(() => owner.start(contractId, again)),
    "contractReview.retry": ({ contractId }) => run(() => owner.retry(contractId)),
    "contractReview.saveProfile": ({ contractId, profile }) => run(() => owner.saveProfile(contractId, profile)),
    "contractReview.decide": ({ contractId, assessmentId, itemId, state, ownerText }) => run(() => owner.decide(contractId, assessmentId, itemId, state, ownerText)),
    "contractReview.markSeen": ({ contractId, assessmentId }) => run(() => owner.markSeen(contractId, assessmentId)),
    "contractReview.export": ({ contractId, assessmentId, format }) => run(() => owner.exportProtocol(contractId, assessmentId, format)),
    "contractReview.exportMemo": ({ contractId, assessmentId, format }) => run(() => owner.exportMemo(contractId, assessmentId, format)),
    "contractReview.pending": () => run(() => owner.pending()),
    "contractReview.settings": () => run(() => owner.settings()),
    "contractReview.saveSettings": settings => run(() => owner.saveSettings(settings)),
  });
}
