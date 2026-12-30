import { z } from "zod";
import { admit, type AdmissionRule } from "../../core/application/admission.ts";
import { operationError } from "../../core/application/errors.ts";
import { MAX_TEXT, RUN_CREATE_PAYLOAD } from "../../core/application/ops/pipeline-run.ts";
import { ideasPipelines } from "../../core/application/projects/ideas.ts";
import { readAnchor } from "../../core/application/projects/repo-identity.ts";
import { refusalParams, type RepoFacts, type RepoFactsSource } from "../../core/application/projects/repo-facts.ts";
import { createIdeasProject, IdeasUnavailable } from "./ideas-project.ts";
import { RepositoryPathTaken } from "./empty-repository.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { refused, unknownOutcome } from "./panel.ts";
import type { Prepared } from "./rpc.ts";

const CREATE = "pipeline.run.create";
const command = z.object({
  name: z.literal(CREATE), command_id: z.string(), scope: z.strictObject({}), payload: RUN_CREATE_PAYLOAD,
});
const rule: AdmissionRule = {
  name: CREATE, action: "campaign.create",
  goal: ({ envelope, facts, tx }) => {
    const { text } = RUN_CREATE_PAYLOAD.parse(envelope.payload);
    if (facts?.ownerProof === undefined || envelope.expected_rev !== undefined || [...text].length > MAX_TEXT)
      throw new Error("ideas_not_admitted");
    const node = tx.get<{ admission: string }>("SELECT admission FROM cluster_node WHERE node_id = (SELECT value FROM meta WHERE key = 'node_id')");
    if (node !== undefined && node.admission !== "admitted") throw new Error("node_not_bindable");
  },
};

function allowed(context: TransportsContext, raw: unknown, evidence: Parameters<Prepared>[1]): boolean {
  const { storage, permissions, boundary, ownerProof, clock } = context;
  return context.status().outcome === "ready" && context.status().mode === "normal" && context.reconciled() && boundary !== undefined
    && admit({ read: (fn) => storage.uow.read(fn), boundary, ownerProof, guard: permissions.forExecute, now: clock.now }, rule, raw, evidence);
}

function activePipeline(context: TransportsContext, id: string): boolean {
  return context.storage.uow.read((reader) => ideasPipelines(reader).includes(id));
}

function failure(error: unknown) {
  if (error instanceof RepositoryPathTaken) return refused(operationError("ideas_path_taken", { path: error.message }));
  const step = error instanceof IdeasUnavailable ? error.step : "binding";
  return refused(operationError("ideas_unavailable", { step }, { retryable: true }));
}

function baseOf(context: TransportsContext, bbProjectId: string): string | undefined {
  return context.storage.uow.read((reader) => {
    const pair = reader.get<{ project_id: string }>(
      "SELECT project_id FROM project_binding WHERE node_id = ? AND bb_project_id = ?", [context.nodeId, bbProjectId],
    );
    return pair === undefined ? undefined : readAnchor(reader, pair.project_id)?.base;
  });
}

async function readFacts(context: TransportsContext, source: RepoFactsSource, { id, path, hostId }: { id: string; path: string; hostId: string }) {
  const anchorCommit = baseOf(context, id);
  const observed = await source.collect({ nodeId: context.nodeId, bbProjectId: id, expectedSource: { path, hostId }, ...(anchorCommit === undefined ? {} : { anchorCommit }) });
  if (observed !== undefined && !("refused" in observed)) return observed;
  return refused(operationError("repo_facts_unavailable", observed === undefined ? {} : refusalParams(observed), { retryable: true }));
}

export function createIdeasCreation() {
  const facts = new Map<string, RepoFacts>();
  return {
    observed: (commandId: string) => facts.get(commandId),
    connect(context: TransportsContext, source: RepoFactsSource) {
      const project = createIdeasProject({
        sdk: context.bb.sdk, uow: context.storage.uow, nodeId: context.nodeId,
        now: context.clock.now, settings: context.ideasDirectory ?? (async () => ""),
      });
      // Подготовка и запись идут по очереди: вторая идея видит уже зарегистрированный проект и привязку.
      let tail = Promise.resolve();
      const before = (next: Prepared): Prepared => (raw, evidence, cancelled) => {
        const parsed = command.safeParse(raw);
        if (!parsed.success || !activePipeline(context, parsed.data.payload.pipeline_id)) return next(raw, evidence, cancelled);
        const run = async () => {
          if (cancelled()) return unknownOutcome();
          if (!allowed(context, raw, evidence)) return context.application.execute(raw, evidence);
          const prepared = await project.prepare().catch(failure);
          if ("status" in prepared) return prepared;
          const observed = await readFacts(context, source, prepared);
          if ("status" in observed) return observed;
          if (cancelled()) return unknownOutcome();
          if (!activePipeline(context, parsed.data.payload.pipeline_id)) return context.application.execute(raw, evidence);
          facts.set(parsed.data.command_id, observed);
          try {
            return await next(raw, evidence, cancelled);
          } finally {
            facts.delete(parsed.data.command_id);
          }
        };
        const result = tail.then(run);
        tail = result.then(() => undefined, () => undefined);
        return result;
      };
      return { before, path: project.path };
    },
  };
}

export const ideasCreation = createIdeasCreation();
