import { z } from "zod";
import { SCHEME_PIPELINE, SCHEME_TITLE } from "../../domain/project-scheme.ts";
import type { PipelineRunsPort, RunStamp } from "../../ports/pipeline-runs.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { openCampaign } from "../../storage/open-campaign.ts";
import { composingScheme } from "../../storage/project-scheme.ts";
import { readProjectMap } from "../../storage/project-map.ts";
import { activeRequestBinding } from "../../storage/pipeline-introduction.ts";
import { ownerProven, type OperationContext, type OperationOutcome } from "../registry.ts";
import { acceptInitialCampaignContract, type ContractTransitions } from "./campaign.ts";
import { reject } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import { parsePayload } from "./shared.ts";

type Deps = {
  readonly nodeId: string;
  readonly contract: ContractTransitions;
  readonly runs: Pick<PipelineRunsPort<Tx>, "pipelineState" | "create" | "run">;
  readonly start: (tx: Tx, campaignId: string, by: RunStamp) => boolean;
  readonly profiles: (ctx: OperationContext, runId: string) => { readonly role: string; readonly model: { readonly model_id: string } } | null;
};

const goal = "Составить архитектурную схему по частям карты проекта.";

function projectOf(ctx: OperationContext): string {
  if (!ownerProven(ctx) || ctx.actor.kind !== "user" || ctx.actor.via !== "ui") reject("owner_required");
  parsePayload(z.strictObject({}), ctx);
  if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
  const scope = ctx.envelope.scope;
  const id = scope.project ?? reject("scope_required");
  if (Object.keys(scope).length !== 1) reject("scope_mismatch");
  return id;
}

function target(ctx: OperationContext, deps: Deps): { id: string; name: string } {
  const id = projectOf(ctx);
  const project = ctx.tx.get<{ name: string }>("SELECT name FROM project WHERE id=?", [id]) ?? reject("project_not_found");
  if (readProjectMap(ctx.tx, id) === undefined) reject("scheme_map_required");
  if (activeRequestBinding(ctx.tx, "", id, deps.nodeId) === undefined) reject("project_not_bound");
  if (composingScheme(ctx.tx, id)) reject("scheme_already_running");
  if (deps.runs.pipelineState(ctx.tx, SCHEME_PIPELINE) !== "active") reject("pipeline_not_found");
  return { id, name: project.name };
}

function compose(ctx: OperationContext, deps: Deps): OperationOutcome {
  const project = target(ctx, deps);
  const id = ctx.newId();
  const title = [...`${SCHEME_TITLE}: ${project.name}`].slice(0, 200).join("");
  const stamp = { now: ctx.now, actor: ctx.actor.id };
  openCampaign(ctx.tx, { id, project: project.id, title, goal, now: ctx.now, by: ctx.actor.id });
  acceptInitialCampaignContract(ctx, deps, id, {
    basis: "Владелец запросил схему проекта",
    contract: { purpose: goal, scenarios: [SCHEME_TITLE], configurations: [], delivery: "Схема в карте проекта.",
      authority: "Владелец проекта.", exclusions: ["Правки исходников проекта."], acceptance: ["Все части карты распределены по блокам."] },
    requirement: { code: "R-1", text: goal },
  });
  deps.runs.create(ctx.tx, { campaign_id: id, pipeline_id: SCHEME_PIPELINE, branch: `imperium/${id}` }, stamp);
  if (!deps.start(ctx.tx, id, stamp)) reject("pipeline_not_found");
  const missing = deps.profiles(ctx, id);
  if (missing !== null) reject("profile_unavailable", { role: missing.role, model: missing.model.model_id });
  const rev = deps.runs.run(ctx.tx, id)!.rev;
  return { entityRefs: [{ type: "pipeline_run", id, rev }], newRev: rev, payload: { run_id: id } };
}

export const projectSchemeCompose = (deps: Deps): OperationDef => ({
  name: "project.scheme.compose", handler: ctx => compose(ctx, deps),
  errors: ["scope_required", "scope_mismatch", "invalid_payload", "owner_required", "project_not_found", "project_not_bound",
    "scheme_map_required", "scheme_already_running", "pipeline_not_found", "profile_unavailable", "catalog_unavailable",
    "executor_not_attested", "host_unknown", "host_required", "role_not_found", "rights_outside_template", "profile_not_found",
    "profile_archived", "revision_not_draft", "revision_mismatch", "model_unavailable", "validation_failed", "grant_expand_required",
    "grant_mismatch", "draft_exists", "immutable_revision", "requirement_conflict", "history_invalid"],
});
