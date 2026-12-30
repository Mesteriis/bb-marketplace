// P5-09: участок кампаний — только связывание (ADR-0007 п.3). Порт переходов контракта связывается здесь: `application` не
// импортирует `planning`. Узел — `meta.node_id`, тот же, что у приложения.
import { nodeIdOf, type OperationsContext } from "../adapters/bb/imperium-start.ts";
import type { ContractTransitions } from "../core/application/ops/campaign.ts";
import { createCampaignCreation, registerCatalogOperations, type OperationRegistrar } from "../core/application/ops/register.ts";
import { acceptContract, draftContract } from "../core/planning/contract.ts";
import { addRequirement } from "../core/planning/requirements.ts";

export const contractTransitions: ContractTransitions = { draft: draftContract, addRequirement, accept: acceptContract };

export const composeCampaigns = (
  deps: { readonly registerOperation: OperationRegistrar["registerOperation"]; readonly nodeId: string },
  contract: ContractTransitions = contractTransitions,
) => registerCatalogOperations(deps, createCampaignCreation({ nodeId: deps.nodeId, contract }));

/** Участок корня. */
export const campaignsSection = {
  section: "campaigns",
  operations: ({ registerOperation, storage }: OperationsContext) => composeCampaigns({ registerOperation, nodeId: nodeIdOf(storage) }),
};
