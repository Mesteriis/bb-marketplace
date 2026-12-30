import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { encodeExport } from "../../core/storage/export/format.ts";
import { exportTarget, transferFail, transferOk } from "../../core/domain/request-transfer.ts";
import { readExport, exportChoices, exportAvailable } from "../../core/orchestration/pipeline/export-read.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { fillExportHashes } from "./export-files.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";
import { transferAccess, transferOwner } from "./panel-permissions.ts";

export const hashExport = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const unavailable = () => transferFail("export_unavailable", "Экспорт недоступен.");
const denied = () => transferFail("permission_denied", "Экспорт доступен владельцу.");
const notFound = () => transferFail("not_found", "Заявка или проект не найдены.");

export function exportRpc(context: TransportsContext): Record<"export.list" | "export.make", RpcMethod> {
  const owner = () => context.boundary?.panelOwner(panelEvidence(context)) !== undefined;
  const access = transferAccess(context, true);
  const { uow } = context.storage;
  const list: RpcMethod = () => {
    if (!owner()) return denied();
    if (context.stopping()) return unavailable();
    const result = exportChoices(uow, access);
    return result ? transferOk(result) : unavailable();
  };
  const make: RpcMethod = async (input, signal) => {
    if (!owner()) return denied();
    const target = exportTarget.safeParse(input);
    if (!target.success) return transferFail("invalid_payload", "Выберите заявку или проект.");
    const cancelled = () => signal?.aborted === true || context.stopping();
    if (cancelled()) return unavailable();
    if (!exportAvailable(uow, target.data, access)) return notFound();
    if (!uow.read((rd) => transferOwner(context, rd))) {
      return transferFail("confirmation_required", "Экспорт требует подтверждения владельца в Империуме.");
    }
    const clean = cleanerOf(uow);
    if (!clean) return unavailable();
    return readExport(uow, target.data, access, setImmediate, cancelled, async ({ requests, skipped, ...attachment }) => {
      await fillExportHashes(context, requests, signal);
      if (cancelled()) return unavailable();
      const result = await encodeExport(target.data, requests, skipped, clean, hashExport, setImmediate, attachment);
      if (!result.ok) return result;
      const { scope, ...file } = result.value;
      return transferOk({ name: `imperium-${scope.id}.json`, ...file });
    });
  };
  return { "export.list": list, "export.make": make };
}
