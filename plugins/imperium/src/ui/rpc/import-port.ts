import { IMPORT_CHUNK_BYTES, MAX_EXPORT_BYTES, transferFail, transferOk, type ImportPage, type ImportPreview, type ImportReceipt, type RequestSnapshot, type TransferResult } from "../../core/domain/request-transfer.ts";
import { answered, type PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";
import type { LiveShotRead } from "../pipeline/port.ts";

export interface ImportPort {
  upload(file: File): Promise<TransferResult<{ token: string; preview: ImportPreview }>>;
  preview(token: string, offset?: number): Promise<TransferResult<ImportPreview>>;
  apply(token: string, sha256: string): Promise<TransferResult<ImportReceipt>>;
  list(after?: string): Promise<TransferResult<ImportPage>>;
  read(id: string): Promise<TransferResult<RequestSnapshot>>;
  liveShot?: LiveShotRead;
  remove(id: string): Promise<TransferResult<null>>;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

async function sendFile(rpc: PanelRpc, file: File) {
  if (file.size > MAX_EXPORT_BYTES) return transferFail("export_too_large", "Предел файла — 64 МиБ.");
  const begun = await answered<TransferResult<{ token: string }>>(rpc, "import.begin", { bytes: file.size });
  if (!begun.ok) return begun;
  const { token } = begun.value;
  for (let at = 0; at < file.size; at += IMPORT_CHUNK_BYTES) {
    const bytes = new Uint8Array(await file.slice(at, at + IMPORT_CHUNK_BYTES).arrayBuffer());
    const part = await answered<TransferResult<null>>(rpc, "import.chunk", { token, index: at / IMPORT_CHUNK_BYTES, content: base64(bytes) });
    if (!part.ok) return part;
  }
  return begun;
}

export function importPort(rpc: PanelRpc): ImportPort {
  const preview: ImportPort["preview"] = (token, offset) => answered(rpc, "import.preview", { token, offset });
  return {
    preview,
    async upload(file) {
      const sent = await sendFile(rpc, file);
      if (!sent.ok) return sent;
      const { token } = sent.value;
      const answer = await preview(token);
      return answer.ok ? transferOk({ token, preview: answer.value }) : answer;
    },
    apply: (token, sha256) => answered(rpc, "import.apply", { token, sha256 }),
    list: (after) => answered(rpc, "import.list", after === undefined ? {} : { after }),
    read: (id) => answered(rpc, "import.read", { id }),
    liveShot: (runId, shotId) => read(rpc, "view.live_shot", { runId, shotId, imported: true }),
    remove: (id) => answered(rpc, "import.delete", { id }),
  };
}
