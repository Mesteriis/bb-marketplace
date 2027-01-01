import type { PluginCliContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { parseCliCall } from "../../core/application/transports/cli-schemas.ts";
import type { TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import { operationError } from "../../core/application/errors.ts";
import { readRunRecord } from "../../core/application/view/pipeline-facts.ts";
import type { ThreadsPort } from "../../core/ports/index.ts";
import { saveIdea } from "./idea-tool.ts";
import type { PublicTransportsContext } from "./imperium-start.ts";
import { oversized, refused } from "./panel.ts";
import { readAllowed } from "./panel-permissions.ts";
import { createCliReads, type ReadSources } from "./rpc-auxiliary.ts";
import type { Prepared } from "./rpc.ts";

const Thread = z.object({ id: z.string(), projectId: z.string().min(1), originPluginId: z.string().nullable().optional(),
  archivedAt: z.number().nullish(), deletedAt: z.number().nullish() });
const fail = (code: string) => ({ ok: false, code }) as const;

/** Из контекста берётся только ссылка на тред. Его проект читается у BB и сверяется с привязкой. */
async function threadProject(context: PublicTransportsContext, threadId: string | undefined, signal: AbortSignal) {
  if (threadId === undefined) return { ok: true, project: undefined, bbProject: "", mayChangeMode: true } as const;
  if (!checkedId(threadId)) return fail("thread_unverified");
  const found = Thread.safeParse(await context.bb.sdk.threads.get({ threadId, signal }).catch(() => undefined));
  if (!found.success || found.data.id !== threadId || found.data.archivedAt != null || found.data.deletedAt != null) return fail("thread_unverified");
  const bbProject = found.data.projectId;
  const bindings = context.storage.uow.read(reader => reader.all<{ project_id: string }>(
    "SELECT DISTINCT project_id FROM project_binding WHERE node_id = ? AND bb_project_id = ? AND state = 'active' LIMIT 2",
    [context.nodeId, bbProject],
  ));
  const origin = found.data.originPluginId;
  // Происхождение сообщает BB, в том числе пока у карточки ещё записывается привязка попытки.
  const mayChangeMode = origin !== undefined && origin !== "imperium";
  return bindings.length === 1 ? { ok: true, project: bindings[0]!.project_id, bbProject, mayChangeMode } as const : fail("thread_project_unlinked");
}

export type CliOperation = "runs" | "run" | "forecast" | "questions" | "diagnostics" | "backups" | "idea" | "pause";
export interface CliInput {
  readonly id?: string | undefined;
  readonly finishStarted?: boolean;
  readonly project?: string | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
}

export async function cliOperations(context: PublicTransportsContext, threads: ThreadsPort, sources: ReadSources, ids: TransportIds, caller: PluginCliContext, preparePause: Prepared) {
  const signal = caller.signal ?? new AbortController().signal;
  const stopped = () => signal.aborted || context.stopping();
  if (stopped()) return fail("cancelled");
  const home = await threadProject(context, caller.threadId, signal);
  if (!home.ok) return home;
  const { project: scopedProject, bbProject, mayChangeMode } = home;
  const issued = context.boundary!.evidence("cli", { env: { BB_THREAD_ID: caller.threadId } });
  if (!issued.ok) return fail("thread_unverified");
  const { evidence } = issued;
  const read = createCliReads(context, sources, evidence, scopedProject);

  function pause(id: string, finishStarted: boolean) {
    const target = context.storage.uow.read(reader => {
      const current = readRunRecord(reader, id);
      if (!current || (scopedProject !== undefined && scopedProject !== current.project_id)) return undefined;
      return readAllowed(context, evidence, reader, "pipeline.run.pause", ["campaign.pause"], { campaign: id, project: current.project_id }) ? current : undefined;
    });
    if (!target) return refused(operationError("campaign_not_found"));
    if ((finishStarted || target.finish_started) && !mayChangeMode) return fail("owner_required");
    const parsed = parseCliCall("pipeline.run.pause", { scope: { campaign: id, project: target.project_id },
      payload: finishStarted ? { finish_started: true } : {}, expected_rev: target.rev }, ids);
    return parsed.ok ? preparePause(parsed.envelope, evidence, stopped) : refused(parsed.error);
  }

  async function forecast(id: string) {
    // У чужой и отсутствующей заявки один ответ, в том числе через расчёт прогноза.
    const allowed = context.storage.uow.read(reader => {
      const target = readRunRecord(reader, id);
      return target && (scopedProject === undefined || scopedProject === target.project_id)
        && readAllowed(context, evidence, reader, "view.forecasts", ["task.view"], { project: target.project_id });
    });
    return allowed ? read.forecast({ runIds: [id], detailRunId: id }, signal) : fail("not_found");
  }

  const actions: Record<CliOperation, (input: CliInput) => unknown> = {
    runs: ({ project }) => read.runs(project === undefined ? {} : { projectId: project }, signal),
    run: ({ id }) => read.run({ runId: id }, signal),
    forecast: ({ id }) => forecast(id!),
    questions: ({ project }) => project === undefined ? fail("project_required") : read.questions({ projectId: project }, signal),
    diagnostics: () => scopedProject === undefined ? read.diagnostics({}, signal) : fail("node_read_unavailable"),
    backups: () => scopedProject === undefined ? read.backups({}, signal) : fail("node_read_unavailable"),
    pause: ({ id, finishStarted }) => pause(id!, finishStarted === true),
    idea: ({ project, title, text }) => project === undefined ? fail("project_required") : saveIdea(context, threads, ids.newCommandId, { title, text, project },
      { threadId: caller.threadId, projectId: bbProject, signal },
      (reader, id) => (scopedProject === undefined || scopedProject === id) && readAllowed(context, evidence, reader, "idea.add", ["campaign.view", "comment.add"], { project: id })),
  };

  return {
    ok: true as const,
    call(name: CliOperation, input: CliInput): unknown {
      if (stopped()) return fail("cancelled");
      if (oversized(input) || (input.id !== undefined && !checkedId(input.id))) return fail("invalid_payload");
      if (scopedProject !== undefined && input.project !== undefined && scopedProject !== input.project) return fail("not_found");
      return actions[name]({ ...input, project: input.project ?? scopedProject });
    },
  };
}
