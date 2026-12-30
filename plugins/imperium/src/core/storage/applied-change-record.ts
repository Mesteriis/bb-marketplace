import { z } from "zod";
import { canonicalJson, CanonicalJsonError, sha256Hex } from "./hash-chain.ts";
import { readJson } from "./json-read.ts";
import { putMeta } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const digestPrefix = (runId: string) => `pipeline:change-digest:${runId}:`;
const Receipt = z.object({ revNo: z.int().positive(), digest: z.string().regex(/^[0-9a-f]{64}$/) });
type Stored = {
  readonly changeId: string; readonly id: string | null; readonly state: string | null;
  readonly updated_at: number | null; readonly impact_json: string | null;
  readonly revNo: number | null; readonly planId: string | null; readonly planRun: string | null;
  readonly planChange: string | null; readonly planCreated: number | null; readonly planUpdated: number | null;
  readonly planActor: string | null; readonly diff: string | null;
  readonly decidedAt: number | null; readonly receipt: string | null; readonly file: string | null;
};

function storedChanges(reader: SqlReader, runId: string) {
  const prefix = digestPrefix(runId);
  // Ищем и по квитанциям: порча состояния либо ссылки не должна скрыть применённую редакцию.
  return reader.all<Stored>(`WITH known(id) AS (
    SELECT id FROM change_request WHERE campaign_id=? AND state='applied'
    UNION SELECT substr(key,length(?)+1) FROM meta WHERE key>=? AND key<?
  )
  SELECT k.id AS changeId,c.*,p.rev_no AS revNo,d.decided_at AS decidedAt,p.diff_json AS diff,
    p.id AS planId,p.campaign_id AS planRun,p.change_request_id AS planChange,p.created_at AS planCreated,
    p.updated_at AS planUpdated,p.created_by AS planActor,
    s.value AS receipt,f.value AS file
  FROM known k LEFT JOIN change_request c ON c.id=k.id AND c.campaign_id=?
  LEFT JOIN plan_revision p ON p.change_request_id=k.id AND p.campaign_id=?
  LEFT JOIN decision d ON d.id=c.decision_id LEFT JOIN meta s ON s.key=? || k.id
  LEFT JOIN meta f ON f.key='pipeline:change-file:' || k.id ORDER BY p.rev_no,k.id`,
  [runId, prefix, prefix, prefix.slice(0, -1) + ";", runId, runId, prefix]);
}

function snapshot({ changeId: id, revNo, planId, planRun, planChange, planCreated, planUpdated, planActor,
  diff, decidedAt, receipt: _, file, ...change }: Stored) {
  if (change.id === null || change.state !== "applied" || change.updated_at === null || revNo === null) return undefined;
  const impact = readJson(change.impact_json);
  const planDiff = diff === null ? null : readJson(diff);
  if (impact === undefined || planDiff === undefined) return undefined;
  const revision = { id: planId, campaign_id: planRun, change_request_id: planChange, rev_no: revNo,
    created_at: planCreated, updated_at: planUpdated, created_by: planActor, diff_json: planDiff };
  try {
    // В квитанции обе строки целиком и время решения. Файл Git, pipeline:change-file и номер изменений заявки
    // дозаписываются отдельно. Подтверждение остановки и смена статуса договора тоже не меняют эти строки.
    const digest = sha256Hex(canonicalJson({ change: { ...change, impact_json: impact }, revision, decidedAt }));
    return { id, revNo, digest, impact, at: decidedAt ?? change.updated_at, file };
  } catch (error) {
    if (error instanceof CanonicalJsonError) return undefined;
    throw error;
  }
}

/** Записывается в той же единице работы, что и решение с выбранным предложением. */
export function sealAppliedChange(tx: Tx, runId: string, id: string, by: { readonly now: number; readonly actor: string }): boolean {
  const rows = storedChanges(tx, runId).filter(row => row.changeId === id);
  const row = rows.length === 1 ? rows[0] : undefined;
  const saved = row?.receipt === null ? snapshot(row) : undefined;
  if (!saved) return false;
  putMeta(tx, digestPrefix(runId) + id, JSON.stringify({ revNo: saved.revNo, digest: saved.digest }), { now: by.now, createdBy: by.actor });
  return true;
}

export function* readAppliedChangeRecords(reader: SqlReader, runId: string) {
  for (const row of storedChanges(reader, runId)) {
    const receipt = Receipt.safeParse(readJson(row.receipt)).data;
    const saved = receipt && snapshot(row);
    if (!receipt || !saved || saved.digest !== receipt.digest || saved.revNo !== receipt.revNo) {
      yield { damaged: { id: row.changeId, revNo: receipt?.revNo ?? row.revNo } } as const;
      return;
    }
    yield { saved } as const;
  }
}
