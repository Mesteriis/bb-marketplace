import { SCHEME_PIPELINE } from "../domain/project-scheme.ts";
import { INTRODUCTION_PIPELINE } from "../domain/introduction.ts";
import { z } from "zod";
import { damagedChange } from "./applied-pipeline-change.ts";
import { touchRun } from "./pipeline-seq.ts";
import { MAX_CHANGE_TEXT, changeImpactSchema, type ChangeSource, type PipelineChange } from "../domain/pipeline-change.ts";
import { changePlanBasis, readJson } from "./pipeline-requirement-plan.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

type ChangeRow = Omit<PipelineChange, "impact"> & { impactJson: string | null };
const COLUMNS = `c.id, campaign_id AS runId, source_command_id AS commandId, kind, state, rev, created_at AS createdAt,
  updated_at AS updatedAt, decision_id AS decisionId, applied_contract_rev_id AS appliedContractRevisionId, impact_json AS impactJson`;

function decode({ impactJson, ...row }: ChangeRow): PipelineChange | undefined {
  const impact = changeImpactSchema.safeParse(readJson(impactJson)).data;
  return impact === undefined ? undefined : { ...row, impact };
}

const changeIndex = (runId: string) => `pipeline:change-index:${runId}`;
const indexValue = (reader: SqlReader, runId: string): string => {
  const value = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [changeIndex(runId)])?.value;
  return z.array(z.string()).safeParse(readJson(value)).success ? value! : "[]";
};

export function readPipelineChanges(reader: SqlReader, runId: string): PipelineChange[] {
  return reader.all<ChangeRow>(`SELECT ${COLUMNS} FROM json_each(?) keys
    CROSS JOIN change_request c ON c.id = keys.value WHERE campaign_id = ? ORDER BY keys.key`, [indexValue(reader, runId), runId])
    .flatMap((row) => decode(row) ?? []);
}

export function readPipelineChange(reader: SqlReader, runId: string, id: string): PipelineChange | undefined {
  const row = reader.get<ChangeRow>(`SELECT ${COLUMNS} FROM change_request c WHERE campaign_id = ? AND c.id = ?`, [runId, id]);
  return row && decode(row);
}

const OPEN = "r.state IN ('running','paused','waiting_owner') AND c.state = 'active'";

/** Знакомство и составление схемы принимают отчёты по закреплённому процессу. */
export function changeRunOpen(reader: SqlReader, runId: string): boolean {
  return !damagedChange(reader, runId) && reader.get(`SELECT 1 FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    WHERE r.campaign_id = ? AND r.pipeline_id NOT IN (?, ?) AND ${OPEN}`, [runId, INTRODUCTION_PIPELINE, SCHEME_PIPELINE]) !== undefined;
}

interface Receipt {
  readonly commandId: string;
  readonly runId: string;
  readonly text: string;
  readonly sourceTs: number;
  readonly source: ChangeSource;
  readonly actor: string;
  readonly now: number;
}

/** Приём сохраняет только исходное сообщение и его основание. Состояние заявки не меняется. */
export function insertPipelineChange(tx: Tx, input: Receipt): PipelineChange | undefined {
  const { runId, commandId, sourceTs, source, actor, now } = input;
  const old = readPipelineChange(tx, runId, commandId);
  if (old !== undefined) return undefined;
  const campaign = tx.get<{ contractRevisionId: string | null }>("SELECT contract_rev_id AS contractRevisionId FROM campaign WHERE id = ?", [runId])!;
  const kind = source.kind === "thread" ? "discussion" : "proposal";
  const clean = cleanerOf(tx);
  const cleaned = clean === undefined ? input.text : source.kind === "thread" ? clean.tryText(input.text) : clean.text(input.text);
  const text = (cleaned ?? "Сообщение содержит секрет, повторите без него").slice(0, MAX_CHANGE_TEXT);
  const impact = changeImpactSchema.parse({
    v: 1, text, sourceTs, source, basis: { ...campaign, ...changePlanBasis(tx, runId) },
    classification: cleaned === null ? "discussion" : source.kind === "thread" ? "pending" : "proposal",
  });
  tx.run(`INSERT INTO change_request
    (id,campaign_id,source_command_id,kind,state,impact_json,created_at,updated_at,created_by)
    VALUES (?,?,?,?,'received',?,?,?,?)`, [commandId, runId, commandId, kind, JSON.stringify(impact), now, now, actor]);
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,json_array(?),?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=json_insert(value,'$[#]',?), updated_at=excluded.updated_at`,
    [changeIndex(runId), commandId, now, now, actor, commandId]);
  return { id: commandId, runId, commandId, kind, state: "received", rev: 1, createdAt: now, updatedAt: now,
    decisionId: null, appliedContractRevisionId: null, impact };
}

export type ThreadChangeVerdict = "discussion" | "proposal" | "unclear";

/** Внутренний вход для доверенного вердикта главного треда. После смены привязки право исчезает. */
export function classifyThreadChange(tx: Tx, runId: string, threadId: string, id: string, verdict: ThreadChangeVerdict, now: number): boolean {
  const active = tx.get(`SELECT 1 FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    WHERE r.campaign_id = ? AND r.main_thread = ? AND ${OPEN}`, [runId, threadId]);
  if (!active) return false;
  const change = readPipelineChange(tx, runId, id);
  if (!change || change.state !== "received" || change.impact.classification !== "pending") return false;
  const source = change.impact.source;
  if (source.kind !== "thread" || source.threadId !== threadId) return false;
  const impact = { ...change.impact, classification: verdict };
  const changed = tx.run(`UPDATE change_request SET kind = ?, state = ?, impact_json = ?, updated_at = ?, rev = rev + 1
    WHERE id = ? AND rev = ?`, [verdict === "proposal" ? "proposal" : "discussion", verdict === "unclear" ? "clarifying" : "received",
    JSON.stringify(impact), now, id, change.rev]).changes === 1;
  if (changed) touchRun(tx, runId);
  return changed;
}

/** Выбор для И2: запуск разбора делает И2, когда главный закончил ход, и в одной транзакции с захватом записи. */
export function nextPipelineChange(reader: SqlReader, runId: string): PipelineChange | undefined {
  const changes = readPipelineChanges(reader, runId);
  if (changes.some(({ state, impact }) => state === "analyzing" || state === "awaiting_decision" || (state === "clarifying" && impact.failure === undefined))) return undefined;
  return changes.find(({ kind, state, impact }) => state === "received" && (kind === "proposal" || impact.classification === "pending"));
}
