import type { InteractionAnswerResult } from "../../core/application/transports/card-interactions.ts";
import { commandIds, commandIdSpent } from "../command-id.ts";
import type { CommandSender } from "../owner/command-sender.ts";
import type { ProjectView, PipelinePort, PipelineCatalog, RunRow, Snapshot, Changes, Definition, WorkspaceGroups } from "../pipeline/port.ts";
import { answered, type PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";
import { roleAttemptReply } from "../../core/domain/role-observation.ts";

const projectsOf = (projectId?: string, projectIds?: readonly string[]) =>
  projectIds !== undefined ? { projectIds } : projectId ? { projectId } : {};

/** `named` — названия прочитанных заявок: окно вопроса владельцу называет ими то, что принимают. */
export function pipelinePort(
  rpc: PanelRpc, commands: CommandSender, named: (id: string, name: string) => void = () => undefined,
): PipelinePort & { signal(): void; restored(): void } {
  const ids = commandIds();
  const listeners = new Set<(reset?: boolean) => void>();
  const signal = () => listeners.forEach((fn) => fn());
  return {
    signal,
    deletion: {
      preview: query => read(rpc, "request.delete.preview", query),
      async apply(ids, fingerprint) {
        try { return await read(rpc, "request.delete.apply", { ids, fingerprint }); }
        finally { signal(); }
      },
    },
    restored: () => listeners.forEach((fn) => fn(true)),
    forecasts: (runIds, detailRunId) => read(rpc, "view.forecasts", detailRunId ? {runIds,detailRunId} : {runIds}),
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async changes(since) {
      const delta = await read<Changes>(rpc, "view.changes", { since });
      if (!Number.isSafeInteger(delta.seq) || !Array.isArray(delta.runs)) throw Error("invalid_changes");
      return delta;
    },
    cardInteractions: (runId, cardId, checking) =>
      read(rpc, "view.card_interactions", { runId, cardId, ...(checking === undefined ? {} : { checking }) }),
    reviewFindings: (runId, cardId) => read(rpc, "view.run", { runId, findingsFor: cardId }),
    async answerInteraction(answer) {
      try {
        return await answered<InteractionAnswerResult>(rpc, "pipeline.run.answer_interaction", answer);
      } finally {
        signal();
      }
    },
    groups: () => read<WorkspaceGroups>(rpc, "view.groups"),
    async roleAttempt(taskId, attemptId) {
      return roleAttemptReply.parse(await read<unknown>(rpc, "view.attempt_observation", { taskId, attemptId }));
    },
    async cards(projectId, projectIds) {
      const view = await read<ProjectView>(rpc, "view.cards", projectsOf(projectId, projectIds));
      if (!Array.isArray(view.cards) || !Array.isArray(view.ideas) || !Array.isArray(view.questions))
        throw Error("invalid_cards");
      return view;
    },
    async runs(projectId, projectIds) {
      const { runs } = await read<{ runs: RunRow[] }>(rpc, "view.runs", projectsOf(projectId, projectIds));
      for (const row of runs ?? []) named(row.runId, row.title);
      return runs;
    },
    commit: (runId, proofKey) => read(rpc, "view.run", {runId,proofKey}),
    liveShot: (runId, shotId) => read(rpc, "view.live_shot", { runId, shotId }),
    async run(runId) {
      const data = await read<Snapshot>(rpc, "view.run", { runId });
      if (
        data.run?.runId !== runId ||
        !Number.isSafeInteger(data.run.rev) ||
        !Array.isArray(data.stages) ||
        !Array.isArray(data.cards)
      )
        throw Error("invalid_run");
      named(runId, data.run.title);
      return { ...data, receivedAt: performance.now() };
    },
    async pipelines() {
      const data = await read<PipelineCatalog>(rpc, "view.pipelines");
      if (!Array.isArray(data.pipelines)) throw Error("invalid_pipelines");
      return { pipelines: data.pipelines, builtin: data.builtin ?? null, builtinGaps: data.builtinGaps ?? [] };
    },
    pipeline: (pipelineId, version, builtin) =>
      read<Definition>(rpc, "view.pipeline", builtin ? { pipelineId, builtin: true } : version === undefined ? { pipelineId } : { pipelineId, version }),
    async send(draft) {
      const sent = await commands.submit(
        { ...draft, commandId: ids.of(draft) },
        {
          current: () => draft.expectedRev, reload: signal,
          // После фразы уходит решение о показанной заявке: перед отправкой она перечитывается.
          ...(["pipeline.run.accept", "pipeline.run.choose"].includes(draft.name) ? {
            recheck: async () => (await read<Snapshot>(rpc, "view.run", { runId: draft.scope.campaign })).run.rev === draft.expectedRev ? "same" as const : "changed" as const,
          } : {}),
        },
      );
      if (sent.kind === "not_sent") return { ok: false, code: "not_sent" };
      const { result } = sent;
      if (commandIdSpent(result)) ids.drop(draft);
      if (result.status === "unknown")
        return { ok: false, code: result.error?.code === "outcome_unknown" ? "outcome_unknown" : "no_reply" };
      // `accepted_pending` — принято: возврат на стадию оставляет ядру остановку тредов отменённых карточек.
      if (result.status !== "ok" && result.status !== "accepted_pending") return { ok: false, code: result.error?.code ?? "unknown", params: result.error?.params };
      signal();
      const body = (result as { result?: { run_id?: string; pipeline_id?: string; hooks_skipped?: boolean; author?: string } })
        .result;
      return {
        ok: true,
        mergeAuthor: body?.hooks_skipped ? body.author : undefined,
        id: body?.run_id ?? body?.pipeline_id ?? result.entity_refs?.[0]?.id,
      };
    },
  };
}
