import { z } from "zod";
import { transferIdentifier } from "../../core/domain/transfer-fields.ts";
import { projectOfImport, readImportedLiveShot } from "../../core/storage/export/imported.ts";
import { readLiveShot } from "../../core/storage/live-store.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { validLiveShot } from "./live-evidence.ts";
import { permitted } from "./panel-permissions.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";

const READ = z.strictObject({ runId: transferIdentifier, shotId: transferIdentifier, imported: z.boolean().optional() });
const notFound = { ok: false, code: "not_found" } as const;

function projectOf(reader: SqlReader, runId: string, imported: boolean | undefined) {
  return imported ? projectOfImport(reader, runId) :
    reader.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [runId])?.project_id;
}

export function liveShotRpc(context: TransportsContext): RpcMethod {
  return (input, signal) => {
    if (context.stopping() || signal?.aborted || context.boundary?.panelOwner(panelEvidence(context)) === undefined) return notFound;
    const query = READ.safeParse(input);
    if (!query.success) return notFound;
    const { runId, shotId, imported } = query.data;
    return context.storage.uow.read(reader => {
      const project = projectOf(reader, runId, imported);
      if (project === undefined || !permitted(context, reader, "view.live_shot", ["campaign.view", "history.view"],
        { ...(project === null ? {} : { project }), ...(imported ? {} : { campaign: runId }) })) return notFound;
      const shot = imported ? readImportedLiveShot(reader, runId, shotId) : readLiveShot(reader, runId, shotId);
      return shot !== undefined && validLiveShot(shot) ? { ok: true, value: shot } : notFound;
    });
  };
}
