import { allowCreatedProject } from "../team/team-limits.ts";
import { z } from "zod";
import { wishLimit, wishLines, type IntroductionFlags, type Inventory, type InventoryAnswer } from "../../domain/introduction.ts";
import { findCommand } from "../../storage/command-log.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { addOwnerWish, type ChatIdeaDeps } from "../chat-idea.ts";
import { parseEnvelope, type ChannelEvidence, type CommandEnvelope } from "../envelope.ts";
import { OperationError, operationError } from "../errors.ts";
import { bindIntroducedProject, verifyIntroducedProject, PROJECT_BIND_ERRORS } from "../projects/project-ops.ts";
import { bindSchema, projectIntent, type ProjectBinderDeps, type RepoFacts, type RepoFactsRequest } from "../projects/repo-facts.ts";
import { isIdeasBindingTarget, isIdeasProject } from "../projects/ideas.ts";
import { readAnchor } from "../projects/repo-identity.ts";
import { ownerProven, type OperationContext, type OperationOutcome } from "../registry.ts";
import { failed, type Result } from "../result.ts";
import { checkedId } from "../transports/actor-resolution.ts";
import { reject, rejectTemporary } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import { parsePayload } from "./shared.ts";

const id = z.string().refine((value) => checkedId(value) !== undefined);
const flags = { wishes: z.array(z.string()), map: z.boolean(), review: z.boolean(), scheme: z.boolean().optional() };
export const PROJECT_INTRODUCE_PAYLOAD = z.union([
  z.strictObject({ ...flags, project_id: id, binding_id: id.optional() }),
  z.strictObject({ ...flags, binding: bindSchema }),
]);
type Body = z.output<typeof PROJECT_INTRODUCE_PAYLOAD>;

export interface IntroductionStart {
  start(tx: Tx, input: IntroductionFlags & {
    readonly projectId: string;
    readonly bindingId?: string;
    readonly sourceKey?: string;
    readonly bbProjectId: string;
    readonly nodeId: string;
    readonly inventory: Inventory;
    readonly owner: string;
    readonly now: number;
    readonly newId: () => string;
  }): string;
}

export interface IntroductionReceipt {
  readonly wishRunIds: readonly string[];
  readonly introductionRunId: string | null;
}

type Answer = Result & Partial<IntroductionReceipt>;
export type IntroductionObservation = Extract<InventoryAnswer, { ok: false }> | {
  readonly ok: true; readonly value?: Inventory; readonly facts: RepoFacts; readonly sourceKey?: string;
};
type Connection = Omit<ProjectBinderDeps, "slot" | "source"> & {
  readonly observe: (request: RepoFactsRequest, full: boolean, cancelled: () => boolean) => Promise<IntroductionObservation>;
  readonly nodeId: string;
};
type Stored = { readonly intent: string; readonly observation: IntroductionObservation; readonly request: RepoFactsRequest };

const needsStart = ({ map, review }: IntroductionFlags) => map || review;
interface LocalBinding { readonly id: string; readonly bbProjectId: string }

function bound(reader: SqlReader, projectId: string, nodeId: string, bindingId?: string): LocalBinding | undefined {
  if (isIdeasProject(reader, projectId)) return undefined;
  const matches = reader.all<LocalBinding>(
    `SELECT b.id, b.bb_project_id AS bbProjectId FROM project_binding b
       WHERE b.project_id = ? AND b.node_id = ? AND b.state = 'active' AND b.ref_state = 'ok'
         AND (? IS NULL OR b.id = ?)
       LIMIT 2`,
    [projectId, nodeId, bindingId ?? null, bindingId ?? null],
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function requestOf(reader: SqlReader, body: Body, nodeId: string): RepoFactsRequest | undefined {
  if ("binding" in body) {
    if (body.binding.node_id !== nodeId || isIdeasBindingTarget(reader, nodeId, body.binding.bb_project_id, body.binding.project_id)) return undefined;
    const project = body.binding.project_id;
    const anchorCommit = project === undefined ? undefined : readAnchor(reader, project)?.base;
    if (project !== undefined && anchorCommit === undefined) return undefined;
    return { nodeId, bbProjectId: body.binding.bb_project_id, ...(anchorCommit === undefined ? {} : { anchorCommit }) };
  }
  const pair = bound(reader, body.project_id, nodeId, body.binding_id);
  if (pair === undefined) return undefined;
  const anchorCommit = readAnchor(reader, body.project_id)?.base;
  return { nodeId, bbProjectId: pair.bbProjectId, ...(anchorCommit === undefined ? {} : { anchorCommit }) };
}

function matchesScope(envelope: CommandEnvelope, body: Body): boolean {
  const project = "binding" in body ? body.binding.project_id : body.project_id;
  const size = Object.keys(envelope.scope).length;
  return project === undefined ? size === 0 : size === 1 && envelope.scope.project === project;
}

function handle(ctx: OperationContext, deps: Omit<ChatIdeaDeps, "newId">, start: IntroductionStart | undefined, stored: Stored | undefined): OperationOutcome {
  if (!ownerProven(ctx) || ctx.actor.kind !== "user" || ctx.actor.via !== "ui") {
    throw new OperationError(operationError("permission_denied", { reason: "approval_required" }));
  }
  const body = parsePayload(PROJECT_INTRODUCE_PAYLOAD, ctx);
  if (!matchesScope(ctx.envelope, body)) reject("scope_mismatch");
  if (body.scheme && !body.map) reject("invalid_payload", { field: "scheme" });
  if (("binding" in body) !== (ctx.envelope.expected_rev !== undefined)) reject("invalid_payload", { field: "expected_rev" });
  const lines = wishLines(body.wishes);
  const limit = wishLimit(lines);
  if (limit !== undefined) reject(limit.code, limit.params);
  if ("binding" in body && isIdeasBindingTarget(ctx.tx, deps.nodeId, body.binding.bb_project_id, body.binding.project_id)) {
    reject("project_not_found");
  }
  if ("project_id" in body && isIdeasProject(ctx.tx, body.project_id)) reject("project_not_bound");
  const launch = needsStart(body);
  if (launch && start === undefined) rejectTemporary("introduction_unavailable");
  const request = requestOf(ctx.tx, body, deps.nodeId);
  if (request === undefined) {
    if ("binding" in body) {
      if (body.binding.node_id !== deps.nodeId) reject("node_not_bindable");
      if (ctx.tx.get("SELECT id FROM project WHERE id = ?", [body.binding.project_id ?? ""]) === undefined) reject("project_not_found");
      reject("project_anchor_invalid");
    }
    reject("project_not_bound");
  }
  if (stored === undefined || stored.intent !== projectIntent(ctx.envelope)) rejectTemporary("git_unavailable");
  if (request.bbProjectId !== stored.request.bbProjectId || request.anchorCommit !== stored.request.anchorCommit) rejectTemporary("repo_facts_stale");
  const seen = stored.observation;
  if (!seen.ok) rejectTemporary(seen.code);

  if ((seen.value !== undefined && seen.facts.headCommit !== seen.value.commit) || seen.facts.nodeId !== request.nodeId || seen.facts.bbProjectId !== request.bbProjectId) {
    rejectTemporary("repo_facts_stale");
  }
  let projectId: string;
  let bindingId: string;
  let binding: OperationOutcome | undefined;
  if ("binding" in body) {
    binding = bindIntroducedProject(ctx, deps.nodeId, body.binding, seen.facts);
    projectId = binding.entityRefs[0]!.id;
    bindingId = binding.entityRefs[1]!.id;
  } else {
    projectId = body.project_id;
    bindingId = bound(ctx.tx, projectId, deps.nodeId, body.binding_id)?.id ?? reject("project_not_bound");
    verifyIntroducedProject(ctx, deps.nodeId, projectId, seen.facts);
  }

  // Добавление и повторное чтение начинает сам владелец: этим же нажатием он разрешает агентам работать в проекте.
  allowCreatedProject(ctx.tx, request.bbProjectId, { now: ctx.now, actorId: ctx.actor.id });

  const wishRunIds = lines.filter(Boolean).map((text) => addOwnerWish(ctx.tx, { ...deps, newId: ctx.newId }, {
    projectId, text, now: ctx.now, owner: ctx.actor.id,
  }));
  const introductionRunId = launch ? start!.start(ctx.tx, {
    projectId, bindingId, bbProjectId: request.bbProjectId, nodeId: deps.nodeId, map: body.map, review: body.review,
    ...(seen.sourceKey === undefined ? {} : { sourceKey: seen.sourceKey }),
    ...(body.scheme ? { scheme: true } : {}),
    inventory: seen.value ?? rejectTemporary("git_unavailable"), owner: ctx.actor.id, now: ctx.now, newId: ctx.newId,
  }) : null;
  const runIds = introductionRunId === null ? wishRunIds : [...wishRunIds, introductionRunId];
  const refs = runIds.map((id) => ({
    type: "pipeline_run", id, rev: ctx.tx.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id = ?", [id])!.rev,
  }));
  return {
    ...binding, entityRefs: [...(binding?.entityRefs ?? []), ...refs], payload: { wishRunIds, introductionRunId },
  };
}

/** Снимок передаётся только синхронному execute с тем же конвертом и очищается после вызова. */
export function createProjectIntroduction(start?: IntroductionStart) {
  let stored: Stored | undefined;
  return {
    operation(deps: Omit<ChatIdeaDeps, "newId">): OperationDef {
      return {
        name: "project.introduce",
        handler: (ctx) => handle(ctx, deps, start, stored),
        errors: [...PROJECT_BIND_ERRORS, "project_not_bound", "introduction_unavailable", "git_unavailable", "no_commits", "too_many_files",
          "text_too_large", "pipeline_not_found", "owner_required", "draft_exists", "immutable_revision", "requirement_conflict", "history_invalid"],
      };
    },
    connect(deps: Connection) {
      return async (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean = () => false): Promise<Answer> => {
        const aborted = () => failed("rejected", operationError("git_unavailable", {}, { retryable: true }));
        if (cancelled()) return aborted();
        if (!deps.boundary.owns(evidence) || evidence.channel !== "rpc") return deps.application.execute(raw, evidence);
        const parsed = parseEnvelope(raw, { kind: "user", id: "unset", via: "ui", assurance: "A0" });
        if (!parsed.ok || parsed.value.name !== "project.introduce") return deps.application.execute(raw, evidence);
        const envelope: CommandEnvelope = parsed.value;
        const body = PROJECT_INTRODUCE_PAYLOAD.safeParse(envelope.payload);
        if (!body.success) return deps.application.execute(raw, evidence);
        const receipt = (): Answer => {
          const result = deps.application.execute(raw, evidence);
          if (result.status !== "ok") return result;
          const refs = result.entity_refs.filter(({ type }) => type === "pipeline_run").map(({ id }) => id);
          const introductionRunId = needsStart(body.data) ? refs.pop() ?? null : null;
          return { ...result, wishRunIds: refs, introductionRunId };
        };
        const launch = needsStart(body.data);
        if (!matchesScope(envelope, body.data) || ("binding" in body.data) !== (envelope.expected_rev !== undefined)
          || wishLimit(wishLines(body.data.wishes)) !== undefined || (launch && start === undefined)) return receipt();
        const request = deps.uow.read((reader) => findCommand(reader, envelope.command_id) === undefined
          ? requestOf(reader, body.data, deps.nodeId) : undefined);
        if (request === undefined) return receipt();
        if (cancelled()) return aborted();
        const observation = await deps.observe(request, launch, cancelled).catch(() => ({ ok: false as const, code: "git_unavailable" as const }));
        if (cancelled()) return aborted();
        stored = { intent: projectIntent(envelope), observation, request };
        try {
          return receipt();
        } finally {
          stored = undefined;
        }
      };
    },
  };
}
