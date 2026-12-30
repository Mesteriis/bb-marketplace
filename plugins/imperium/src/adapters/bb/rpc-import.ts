import { z } from "zod";
import { importedId, transferFail, transferOk, type ImportRow } from "../../core/domain/request-transfer.ts";
import { applyImport, deleteImport, inspectImport, listImports, mayImport, missingImport, projectOfImport, readImport } from "../../core/storage/export/imported.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import { importUpload } from "./import-upload.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";
import { transferAccess, transferOwner } from "./panel-permissions.ts";
import { hashExport } from "./rpc-export.ts";

const Apply = z.strictObject({ token: z.uuid(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const Read = z.strictObject({ id: importedId });
const List = z.strictObject({ after: importedId.optional() });
const PAGE = 50;
const denied = () => transferFail("permission_denied", "Импорт доступен владельцу.");
const confirmation = () => transferFail("confirmation_required", "Действие требует подтверждения владельца в Империуме.");
const unavailable = () => transferFail("import_unavailable", "Импорт недоступен.");
const stale = () => transferFail("import_preview_changed", "Сначала проверьте предпросмотр этого файла.");

type Method = "import.begin" | "import.chunk" | "import.preview" | "import.apply" | "import.list" | "import.read" | "import.delete";

function deleting(context: TransportsContext): RpcMethod {
  const { uow } = context.storage;
  const access = transferAccess(context);
  return (input) => {
    const parsed = Read.safeParse(input);
    if (!parsed.success) return missingImport();
    const { id } = parsed.data;
    const saved = uow.run((tx) => {
      const projectId = projectOfImport(tx, id);
      if (projectId === undefined || !access(tx, projectId)) return missingImport();
      if (!transferOwner(context, tx)) return confirmation();
      return deleteImport(tx, id);
    }, { immediate: true });
    return saved.ok ? saved.value : unavailable();
  };
}

function loading(context: TransportsContext) {
  const { uow } = context.storage;
  const upload = importUpload(hashExport);
  const access = transferAccess(context);
  let shown: { readonly token: string; readonly rows: readonly ImportRow[] } | undefined;
  context.bb.onDispose(upload.clear);
  const clean = cleanerOf(uow);
  const preview: RpcMethod = ({ token, offset }) => {
    if (!clean) return unavailable();
    const ready = upload.prepare(token, clean);
    if (!ready.ok) return ready;
    const { entries, sha256 } = ready.value;
    const at = z.number().int().min(0).max(entries.length).optional().safeParse(offset);
    if (!at.success) return stale();
    const start = at.data ?? 0;
    const result = uow.read((rd) => entries.every((entry) => mayImport(rd, entry, access)) ? inspectImport(rd, entries) : undefined);
    if (!result) return missingImport();
    shown = { token: ready.value.token, rows: result.rows };
    return transferOk({ sha256, totals: result.totals, rows: result.rows.slice(start, start + PAGE),
      ...(start + PAGE < result.rows.length ? { next: start + PAGE } : {}) });
  };
  const apply: RpcMethod = (input) => {
    const parsed = Apply.safeParse(input);
    if (!clean || !parsed.success || shown?.token !== parsed.data.token) return stale();
    const ready = upload.prepare(parsed.data.token, clean);
    if (!ready.ok || ready.value.sha256 !== parsed.data.sha256) return stale();
    const { entries } = ready.value;
    const rows = shown.rows;
    const saved = uow.run((tx) => {
      if (!entries.every((entry) => mayImport(tx, entry, access))) return missingImport();
      const actor = transferOwner(context, tx);
      return actor ? applyImport(tx, entries, rows, context.clock.now(), actor) : confirmation();
    }, { immediate: true });
    if (saved.ok && saved.value.ok) upload.clear();
    return saved.ok ? saved.value : unavailable();
  };
  return { "import.begin": upload.begin, "import.chunk": upload.chunk, "import.preview": preview, "import.apply": apply };
}

export function importRpc(context: TransportsContext): Record<Method, RpcMethod> {
  const { uow } = context.storage;
  const access = transferAccess(context);
  const ownerOnly = (method: RpcMethod): RpcMethod => async (input, signal) => {
    if (context.boundary?.panelOwner(panelEvidence(context)) === undefined) return denied();
    if (context.stopping() || signal?.aborted) return unavailable();
    try {
      return await method(input, signal);
    } catch {
      return unavailable();
    }
  };
  const methods: Record<Method, RpcMethod> = {
    ...loading(context),
    "import.list": (input) => {
      const query = List.safeParse(input);
      return query.success ? transferOk(uow.read((rd) => listImports(rd, access, query.data.after))) : missingImport();
    },
    "import.read": (input) => {
      const query = Read.safeParse(input);
      if (!query.success) return missingImport();
      return uow.read((rd) => {
        const projectId = projectOfImport(rd, query.data.id);
        return projectId !== undefined && access(rd, projectId) ? readImport(rd, query.data.id) : missingImport();
      });
    },
    "import.delete": deleting(context),
  };
  return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, ownerOnly(method)])) as Record<Method, RpcMethod>;
}
