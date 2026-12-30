import { activeRequestBinding, introductionBindingId } from "../../core/storage/pipeline-introduction.ts";
import type { RequestSnapshot } from "../../core/domain/request-transfer.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { createHostReader } from "./host-read.ts";
import { projectSource } from "./pipeline-files.ts";
import { MAX_RESULT_FILES, qualityHostContract } from "./quality-host.ts";

const readHost = createHostReader({ defaultTimeoutMs: 5_000 });
type File = RequestSnapshot["files"][number];

async function digestBatch(context: TransportsContext, projectId: string, files: readonly File[], signal: AbortSignal | undefined) {
  const found = await projectSource(context.bb.sdk, projectId, signal).catch(() => undefined);
  if (!found) return;
  const reply = await readHost({ signal }, (inner) => context.bb.hosts.experimental_client({ contract: qualityHostContract })
    .call("verifyResultFiles", { repository: found.path, files: files.map(({ path, commit }) => ({ path, commit })) },
      { hostId: found.hostId, signal: inner, timeoutMs: 5_000 })).catch(() => undefined);
  const parsed = qualityHostContract.verifyResultFiles.output.safeParse(reply?.ok ? reply.value : undefined);
  return parsed.data?.ok ? parsed.data.files : undefined;
}

function bindingOf(context: TransportsContext, projectId: string | null, campaignId: string) {
  if (projectId === null) return undefined;
  return context.storage.uow.read(reader => introductionBindingId(reader, campaignId) !== undefined
    ? activeRequestBinding(reader, campaignId, projectId, context.nodeId)?.bb_project_id
    : reader.get<{ id: string }>(
      "SELECT bb_project_id AS id FROM project_binding WHERE project_id=? AND node_id=? AND state='active' ORDER BY id LIMIT 1",
      [projectId, context.nodeId],
    )?.id);
}

/** По зафиксированному коммиту, с ограниченным чтением штатного адаптера. Недоступный хеш остаётся null. */
export async function fillExportHashes(context: TransportsContext, requests: readonly RequestSnapshot[], signal?: AbortSignal): Promise<void> {
  const missing = new Map<string, File[]>();
  for (const request of requests) {
    const project = bindingOf(context, request.project?.id ?? null, request.request.id);
    if (!project) continue;
    const files = request.files.filter(({ sha256, path }) => sha256 === null && !path.includes("[путь удалён]"));
    if (files.length > 0) missing.set(project, [...(missing.get(project) ?? []), ...files]);
  }
  for (const [project, files] of missing) {
    for (let first = 0; first < files.length; first += MAX_RESULT_FILES) {
      if (context.stopping() || signal?.aborted) return;
      const batch = files.slice(first, first + MAX_RESULT_FILES);
      const results = await digestBatch(context, project, batch, signal);
      results?.forEach((value, i) => {
        if (batch[i] && "sha256" in value) batch[i].sha256 = value.sha256;
      });
    }
  }
}
