// The host's port of «Юридическая оценка» for the contract card: the owner's contractReview.* RPC, each answer read with
// its own schema; the quick actions (contractActions.*) ride along.
import { contractReviewRpcSchemas as schemas } from "../../../core/contract-review/contract.ts";
import { contractActionRpcSchemas as actions } from "../../../core/contract-review/package-run.ts";
import type { ContractReviewPort } from "../../../ui/contract-review/index.tsx";

type Call = (method: string, input: object, signal?: AbortSignal) => Promise<unknown>;

export function contractReviewPort(call: Call): ContractReviewPort {
  return {
    async view(contractId, signal) {
      return schemas["contractReview.view"].output.parse(await call("contractReview.view", { contractId }, signal));
    },
    async version(contractId, assessmentId) {
      return schemas["contractReview.version"].output.parse(await call("contractReview.version", { contractId, assessmentId }));
    },
    async start(contractId, again) {
      schemas["contractReview.start"].output.parse(await call("contractReview.start", { contractId, again }));
    },
    async retry(contractId) {
      schemas["contractReview.retry"].output.parse(await call("contractReview.retry", { contractId }));
    },
    async saveProfile(contractId, profile) {
      schemas["contractReview.saveProfile"].output.parse(await call("contractReview.saveProfile", { contractId, profile }));
    },
    async decide(contractId, assessmentId, itemId, state, ownerText) {
      schemas["contractReview.decide"].output.parse(await call("contractReview.decide", { contractId, assessmentId, itemId, state, ownerText }));
    },
    async markSeen(contractId, assessmentId) {
      schemas["contractReview.markSeen"].output.parse(await call("contractReview.markSeen", { contractId, assessmentId }));
    },
    async exportProtocol(contractId, assessmentId, format) {
      return schemas["contractReview.export"].output.parse(await call("contractReview.export", { contractId, assessmentId, format }));
    },
    async exportMemo(contractId, assessmentId, format) {
      return schemas["contractReview.exportMemo"].output.parse(await call("contractReview.exportMemo", { contractId, assessmentId, format }));
    },
    async settings() {
      return schemas["contractReview.settings"].output.parse(await call("contractReview.settings", {}));
    },
    async saveSettings(settings) {
      schemas["contractReview.saveSettings"].output.parse(await call("contractReview.saveSettings", settings));
    },
    actions: {
      async view(contractId, signal) {
        return actions["contractActions.view"].output.parse(await call("contractActions.view", { contractId }, signal));
      },
      async preview(contractId, assessmentId, form) {
        return actions["contractActions.preview"].output.parse(await call("contractActions.preview", { contractId, assessmentId, form }));
      },
      async start(contractId, assessmentId, form) {
        return actions["contractActions.start"].output.parse(await call("contractActions.start", { contractId, assessmentId, form }));
      },
      async exportPackage(contractId, packageId, format) {
        return actions["contractActions.export"].output.parse(await call("contractActions.export", { contractId, packageId, format }));
      },
    },
  };
}
