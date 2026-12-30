import { activeRequestBinding, introductionBindingId } from "../../core/storage/pipeline-introduction.ts";
// К8 (T1575): чтение автора из репозитория проекта перед отдачей заявки в работу. Прочитанное живёт ровно на время своей
// команды; не прочитано — операция отвечает временным отказом, а не пишет «нет автора» навсегда.
import { z } from "zod";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import type { Result } from "../../core/application/result.ts";
import type { RepoRefusal } from "../../core/application/projects/repo-refusals.ts";
import type { RunAuthor } from "../../core/ports/pipeline-runs.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { createRequestBranch } from "./request-branch.ts";
import type { Prepared } from "./rpc.ts";

/** Что чтению нужно от тела команды: всё остальное разбирает операция. */
const Launch = z.object({
  command_id: z.string(),
  name: z.string(),
  scope: z.object({ project: z.string().optional(), campaign: z.string().optional() }),
  payload: z.object({ start: z.boolean().optional() }),
});

type Execute = (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean) => Result | Promise<Result>;

const launches = (command: z.output<typeof Launch>): boolean =>
  command.name === "pipeline.run.start" || (command.name === "pipeline.run.create" && command.payload.start === true);

type ObservedAuthor = { value: RunAuthor } | RepoRefusal;

async function authorOf(context: TransportsContext, { project, campaign }: z.output<typeof Launch>["scope"], preparedProject?: string): Promise<ObservedAuthor | undefined> {
  const { storage, nodeId, bb } = context;
  const projectId = project ?? (campaign === undefined ? undefined : storage.uow.read((reader) => reader.get<{ project_id: string }>("SELECT project_id FROM campaign WHERE id = ?", [campaign])?.project_id));
  if (projectId === undefined && preparedProject === undefined) return undefined;
  const machine = await projectMachine(bb, id => storage.uow.read(reader => {
    if (campaign !== undefined && introductionBindingId(reader, campaign) !== undefined) {
      return activeRequestBinding(reader, campaign, id, nodeId)?.bb_project_id;
    }
    return preparedProject ?? reader.get<{ id: string }>(
      "SELECT bb_project_id AS id FROM project_binding WHERE project_id = ? AND node_id = ? AND state = 'active'", [id, nodeId],
    )?.id;
  }))(projectId ?? "");
  if (machine === undefined || "refused" in machine) return machine;
  // Ключ заявки для чтения настроек git не важен: у новой заявки его ещё нет.
  const read = await createRequestBranch(bb).author({ hostId: machine.hostId, repository: machine.repository, request: "author" });
  return read.ok ? { value: read.value } : read.error.repoRefusal;
}

export function createPipelineAuthor() {
  const read = new Map<string, ObservedAuthor>();
  return {
    observed: (commandId: string) => read.get(commandId),
    prepare: (context: TransportsContext, next: Execute, projectOf?: (commandId: string) => string | undefined): Prepared => async (envelope, evidence, cancelled) => {
      const command = Launch.safeParse(envelope);
      if (!command.success || !launches(command.data)) return next(envelope, evidence, cancelled);
      const author = await authorOf(context, command.data.scope, projectOf?.(command.data.command_id));
      if (author !== undefined) read.set(command.data.command_id, author);
      try {
        return await next(envelope, evidence, cancelled);
      } finally {
        read.delete(command.data.command_id);
      }
    },
  };
}
