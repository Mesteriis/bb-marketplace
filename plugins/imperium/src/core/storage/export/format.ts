import { requestTextBytes } from "./live.ts";
import { MAX_PROJECT_MAP_BYTES, projectMapShape } from "../../domain/introduction-map.ts";
import { cleanExportStrings, portableText } from "./clean.ts";
import type { Cleaner } from "../sanitizer.ts";
import { canonicalJson } from "../hash-chain.ts";
import { size } from "../../domain/utf8-size.ts";
import { EXPORT_FORMAT, MAX_EXPORT_BYTES, MAX_REQUEST_BYTES, requestSnapshot, transferFail, transferOk, type ExportSkip, type ExportTarget, type ProjectMapAttachment, type ProjectMapOmission, type RequestSnapshot, type TransferResult } from "../../domain/request-transfer.ts";

function cleanRequest(clean: Cleaner, snapshot: RequestSnapshot) {
  try {
    const safe = cleanExportStrings(clean, snapshot);
    return requestSnapshot.safeParse(safe).data;
  } catch {
    return undefined;
  }
}

function skippedRequest(clean: Cleaner, { id, title }: RequestSnapshot["request"]): ExportSkip {
  const cleanedId = cleanExportStrings(clean, { id }).id;
  let label = cleanedId;
  try { label = portableText(clean, title); } catch { /* Заголовок непроверяемой записи не показываем. */ }
  return { id: cleanedId, title: label, reason: "Не удалось очистить данные заявки." };
}

export async function encodeExport(
  scope: ExportTarget, requests: readonly RequestSnapshot[], skips: readonly ExportSkip[],
  clean: Cleaner, hash: (text: string) => string, pause: () => Promise<void>, attachment: ProjectMapAttachment = {},
): Promise<TransferResult<{ content: string; scope: ExportTarget; skipped: readonly ExportSkip[]; projectMapOmitted?: ProjectMapOmission }>> {
  const values: string[] = [];
  const skipped = [...skips];
  const header = cleanExportStrings(clean, { format: EXPORT_FORMAT, scope });
  let total = 0;
  let slice = Date.now();
  for (const one of requests) {
    const safe = cleanRequest(clean, one);
    if (!safe) skipped.push(skippedRequest(clean, one.request));
    else {
      const encoded = canonicalJson(safe);
      const bytes = size(encoded);
      if ((safe.liveShots === undefined ? bytes : requestTextBytes(safe)) > MAX_REQUEST_BYTES) skipped.push({ id: safe.request.id, title: safe.request.title, reason: "Размер заявки превышает 8 МиБ." });
      else { values.push(encoded); total += bytes; }
    }
    if (total > MAX_EXPORT_BYTES) return tooLarge();
    if (Date.now() - slice >= 20) { await pause(); slice = Date.now(); }
  }
  // Верхние ключи идут по алфавиту. Карта имеет свой предел и не входит в размер заявки.
  const start = `{"format":"${header.format}"`;
  const requestsAndScope = `,"requests":[${values.join(",")}],"scope":${canonicalJson(header.scope)}`;
  const safeSkips = cleanExportStrings(clean, skipped);
  const tail = `,"skipped":${canonicalJson(safeSkips)}}`;
  let omission = attachment.projectMapOmitted;
  let mapField = "";
  if (attachment.projectMap !== undefined) {
    try {
      const safe = cleanExportStrings(clean, attachment.projectMap);
      const encoded = canonicalJson(safe);
      if (size(canonicalJson(safe.map)) > MAX_PROJECT_MAP_BYTES) omission = "too_large";
      else if (!projectMapShape.safeParse(safe.map).success) omission = "unavailable";
      else mapField = `,"projectMap":${encoded}`;
    } catch { omission = "unavailable"; }
  }
  const bytes = size(start) + size(requestsAndScope) + size(tail) + 76;
  if (bytes + size(mapField) > MAX_EXPORT_BYTES && mapField !== "") {
    mapField = "";
    omission = "too_large";
  }
  if (omission !== undefined) mapField = `,"projectMapOmitted":"${omission}"`;
  if (bytes > MAX_EXPORT_BYTES) return tooLarge();
  if (bytes + size(mapField) > MAX_EXPORT_BYTES) mapField = "";
  const main = start + mapField + requestsAndScope;
  return transferOk({ content: `${main},"sha256":"${hash(main + tail)}"${tail}`, scope: header.scope, skipped: safeSkips,
    ...(omission === undefined ? {} : { projectMapOmitted: omission }) });
}

export const tooLarge = () => transferFail("export_too_large", "Предел файла — 64 МиБ, одной заявки — 8 МиБ.");
