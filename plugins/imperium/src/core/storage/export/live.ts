import { MAX_LIVE_REQUEST_BYTES, MAX_LIVE_SHOT_BYTES } from "../../domain/live.ts";
import type { RequestSnapshot } from "../../domain/request-transfer.ts";
import { size } from "../../domain/utf8-size.ts";
import { canonicalJson } from "../hash-chain.ts";
import { readCurrentLive, type StoredLiveShot } from "../live-store.ts";
import type { SqlReader } from "../sql-port.ts";
import { portableIdentifier } from "./clean.ts";

type Fields = Pick<RequestSnapshot, "liveReport" | "liveShots">;

export function liveForTransfer(reader: SqlReader, runId: string): Fields {
  const report = readCurrentLive(reader, runId);
  if (!report) return {};
  const rows = report.rows.map(row => row.shot === undefined ? row : { ...row, shot: portableIdentifier(row.shot) });
  const ids = [...new Set(report.rows.flatMap(row => row.shot === undefined ? [] : [row.shot]))];
  const shots = ids.length === 0 ? [] : reader.all<StoredLiveShot>(`SELECT id,sha256,png FROM live_shot
    WHERE attempt_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id`, [report.attemptId, JSON.stringify(ids)]);
  if (shots.length !== ids.length) throw new Error("Снимок живой приёмки отсутствует");
  return {
    liveReport: { attemptId: portableIdentifier(report.attemptId), head: report.head, basisHash: report.basis, round: report.round, rows },
    ...(shots.length ? { liveShots: shots.map(shot => ({ ...shot, id: portableIdentifier(shot.id) })) } : {}),
  };
}

/** Снимки входят в общий предел файла, но не занимают место в текстовой части заявки. */
export function requestTextBytes({ liveShots: _shots, ...request }: RequestSnapshot): number {
  return size(canonicalJson(request));
}

function pngBytes(png: string): number {
  return png.length / 4 * 3 - (png.endsWith("==") ? 2 : png.endsWith("=") ? 1 : 0);
}

export function validLiveTransfer(one: RequestSnapshot, verifyShot: (shot: StoredLiveShot) => boolean): boolean {
  const { liveReport, liveShots = [] } = one;
  if (!liveReport) return liveShots.length === 0;
  if (!one.executions.some(({ id }) => id === liveReport.attemptId)) return false;
  const ids = new Set(liveReport.rows.flatMap(row => row.shot === undefined ? [] : [row.shot]));
  if (ids.size !== liveShots.length || new Set(liveReport.rows.map(row => row.id)).size !== liveReport.rows.length) return false;
  let bytes = 0;
  for (const shot of liveShots) {
    if (!ids.delete(shot.id) || !verifyShot(shot)) return false;
    const length = pngBytes(shot.png);
    if (length <= 0 || length > MAX_LIVE_SHOT_BYTES) return false;
    bytes += length;
  }
  return bytes <= MAX_LIVE_REQUEST_BYTES;
}
