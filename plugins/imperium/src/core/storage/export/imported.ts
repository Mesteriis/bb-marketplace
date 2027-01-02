import { canonicalJson } from "../hash-chain.ts";
import { readJson } from "../json-read.ts";
import { withoutProjectMap } from "./validate.ts";
import { requestSnapshot, transferFail, transferOk, type ExportChoice, type ImportRow, type ImportStatus } from "../../domain/request-transfer.ts";
import type { SqlReader } from "../sql-port.ts";
import type { Tx } from "../unit-of-work.ts";

const PREFIX = "imported-request:";
const PAGE = 50;
const prefixOf = (id: string) => PREFIX + id + ":";
const upper = (prefix: string) => prefix.slice(0, -1) + ";";
const headline = (title: string) => [...title].slice(0, 100).join("");
const keyOf = ({ id, title, projectId }: ImportEntry) => prefixOf(id) + (projectId ?? "") + ":" + encodeURIComponent(JSON.stringify(headline(title)));

export type ImportEntry = ExportChoice & { readonly body: string; readonly projectId: string | null };
export type ImportAccess = (rd: SqlReader, projectId: string | null) => boolean;
export const missingImport = () => transferFail("not_found", "Импортированная заявка не найдена.");

function archived(rd: SqlReader, id: string) {
  const prefix = prefixOf(id);
  return rd.get<{ key: string; value: string }>(
    "SELECT key,value FROM meta WHERE key>=? AND key<? ORDER BY key LIMIT 1", [prefix, upper(prefix)],
  );
}

export function mayImport(rd: SqlReader, { id, projectId }: ImportEntry, access: ImportAccess): boolean {
  if (!access(rd, projectId)) return false;
  const live = rd.get<{ projectId: string | null }>("SELECT project_id AS projectId FROM campaign WHERE id=?", [id]);
  if (live && !access(rd, live.projectId)) return false;
  const history = projectOfImport(rd, id);
  return history === undefined || access(rd, history);
}

function statusOf(rd: SqlReader, entry: ImportEntry): ImportStatus {
  if (rd.get("SELECT 1 FROM campaign WHERE id=?", [entry.id]) !== undefined) return "live";
  const old = archived(rd, entry.id);
  if (!old) return "new";
  if (old.value === entry.body) return "present";
  try {
    const snapshot = requestSnapshot.safeParse(JSON.parse(old.value));
    if (snapshot.success && canonicalJson(withoutProjectMap(snapshot.data)) === entry.body) return "present";
  } catch { /* Повреждённую архивную запись нельзя считать совпадением. */ }
  return "conflict";
}

export function inspectImport(rd: SqlReader, entries: readonly ImportEntry[]) {
  const rows: ImportRow[] = entries.map((one) => ({ id: one.id, title: headline(one.title), status: statusOf(rd, one) }));
  let fresh = 0;
  let conflict = 0;
  for (const { status } of rows) {
    if (status === "new") fresh += 1;
    if (status === "conflict") conflict += 1;
  }
  return { rows, totals: { new: fresh, present: rows.length - fresh - conflict, conflict } };
}

export function applyImport(tx: Tx, entries: readonly ImportEntry[], shown: readonly ImportRow[], now: number, actor: string) {
  const current = inspectImport(tx, entries);
  if (current.totals.conflict) return transferFail("import_conflict", "Есть несовпадающие заявки с теми же идентификаторами.");
  if (current.rows.some(({ status }, i) => shown[i]?.status !== status)) {
    return transferFail("import_preview_changed", "Совпадения изменились. Проверьте обновлённый предпросмотр.");
  }
  for (const [i, row] of entries.entries()) {
    if (current.rows[i]?.status !== "new") continue;
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?)", [keyOf(row), row.body, now, now, actor]);
  }
  return transferOk({ imported: current.totals.new, skipped: current.totals.present });
}

function choice({ key }: { key: string }) {
  const end = key.indexOf(":", PREFIX.length);
  const titleAt = key.indexOf(":", end + 1);
  return { id: key.slice(PREFIX.length, end), projectId: key.slice(end + 1, titleAt) || null,
    title: JSON.parse(decodeURIComponent(key.slice(titleAt + 1))) as string };
}

export function projectOfImport(rd: SqlReader, id: string) {
  const prefix = prefixOf(id);
  const row = rd.get<{ key: string }>("SELECT key FROM meta WHERE key>=? AND key<? ORDER BY key LIMIT 1", [prefix, upper(prefix)]);
  return row ? choice(row).projectId : undefined;
}

export function hasProjectImports(rd: SqlReader, projectId: string): boolean {
  return rd.get(`SELECT 1 FROM meta WHERE key>=? AND key<?
    AND instr(substr(key, length(?) + instr(substr(key, length(?) + 1), ':') + 1), ?) = 1 LIMIT 1`,
    [PREFIX, upper(PREFIX), PREFIX, PREFIX, projectId + ":"]) !== undefined;
}

export function listImports(rd: SqlReader, access: ImportAccess, after?: string) {
  // Читается покрывающий индекс PK. Заголовок и область — часть ключа, столбец value не трогаем.
  let low = after === undefined ? PREFIX : upper(prefixOf(after));
  const requests: ExportChoice[] = [];
  while (requests.length <= PAGE) {
    const rows = rd.all<{ key: string }>("SELECT key FROM meta WHERE key>=? AND key<? ORDER BY key LIMIT ?", [low, upper(PREFIX), PAGE + 1]);
    for (const one of rows) {
      const { projectId, id, title } = choice(one);
      if (access(rd, projectId)) requests.push({ id, title });
    }
    const last = rows.at(-1);
    if (!last || rows.length <= PAGE) break;
    low = upper(prefixOf(choice(last).id));
  }
  const visible = requests.slice(0, PAGE);
  return { requests: visible, next: requests.length > PAGE ? visible.at(-1)?.id ?? null : null };
}

export function readImport(rd: SqlReader, id: string) {
  const row = archived(rd, id);
  if (!row) return missingImport();
  const { liveShots: _shots, ...snapshot } = requestSnapshot.parse(JSON.parse(row.value));
  return transferOk(snapshot);
}

export function readImportedLiveShot(rd: SqlReader, id: string, shotId: string) {
  const row = archived(rd, id);
  if (!row) return undefined;
  const report = requestSnapshot.safeParse(readJson(row.value)).data;
  if (!report?.liveReport?.rows.some(one => one.shot === shotId)) return undefined;
  return report.liveShots?.find(shot => shot.id === shotId);
}

export function deleteImport(tx: Tx, id: string) {
  const prefix = prefixOf(id);
  const row = tx.get<{ key: string }>("SELECT key FROM meta WHERE key>=? AND key<? ORDER BY key LIMIT 1", [prefix, upper(prefix)]);
  if (!row) return missingImport();
  tx.run("DELETE FROM meta WHERE key=?", [row.key]);
  return transferOk(null);
}
