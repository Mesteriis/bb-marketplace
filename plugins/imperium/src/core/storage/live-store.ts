import { z } from "zod";
import { LIVE_REPAIR_PREFIX, LIVE_STEP, MAX_LIVE_REQUEST_BYTES, MAX_LIVE_SHOT_BYTES, liveFailureLabels, liveRequirement, liveRows, type LiveRequirement, type LiveRow } from "../domain/live.ts";
import { repairCardLimitReached } from "../domain/pipeline-plan.ts";
import type { LiveActionKind } from "../ports/live.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { readJson } from "./json-read.ts";
import { wholeCheckOf } from "./pipeline-whole-check.ts";
import { requirementBasis } from "./pipeline-requirement-facts.ts";
import { coveredRequirementPlan } from "./pipeline-requirement-plan.ts";
import { requirementsVersion } from "./pipeline-requirements.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface LiveAttemptKey {
  readonly campaignId: string;
  readonly attemptId: string;
  readonly head: string;
  readonly basis: string;
  readonly round: number;
}

export interface LiveReport extends LiveAttemptKey {
  readonly rows: readonly LiveRow[];
}

export interface StoredLiveShot {
  readonly id: string;
  readonly sha256: string;
  readonly png: string;
}

interface Bound extends LiveAttemptKey {
  readonly requirements: string;
  readonly ready: number;
  readonly report: string | null;
  readonly responseHash: string | null;
}

const KEY = "campaign_id AS campaignId, attempt_id AS attemptId, head, basis, round";
const BOUND = `SELECT ${KEY},requirements_json AS requirements,ready,report_json AS report,response_hash AS responseHash FROM live_run`;
const ACTIVE = `
  SELECT c.campaign_id AS campaignId,c.round,t.id AS taskId,a.execution_state AS state
  FROM execution_attempt a JOIN task t ON t.id=a.task_id AND t.current_attempt_id=a.id
  JOIN pipeline_card c ON c.task_id=t.id JOIN pipeline_run r ON r.campaign_id=c.campaign_id
  JOIN pipeline_card p ON p.task_id=c.subject_task_id AND p.campaign_id=c.campaign_id AND p.kind='summary'
  WHERE a.id=? AND c.kind='verify' AND c.step=? AND r.state='running' AND t.phase IN ('work','review')
    AND a.execution_state IN ('queued','dispatching','running')`;
const requirementsShape = z.array(liveRequirement).min(1);

function binding(reader: SqlReader, attemptId: string): Bound | undefined {
  return reader.get<Bound>(`${BOUND} WHERE attempt_id=?`, [attemptId]);
}

function active(reader: SqlReader, attemptId: string) {
  return reader.get<{ campaignId: string; round: number; taskId: string; state: string }>(ACTIVE, [attemptId, LIVE_STEP]);
}

function sameKey(a: LiveAttemptKey, b: LiveAttemptKey): boolean {
  return a.attemptId === b.attemptId && a.campaignId === b.campaignId && a.head === b.head && a.basis === b.basis && a.round === b.round;
}

function checked(reader: SqlReader, at: LiveAttemptKey): boolean {
  const whole = wholeCheckOf(reader, at.campaignId);
  return whole?.outcome === "pass" && whole.candidateHead === at.head && whole.basis === at.basis &&
    (requirementsVersion(reader, at.campaignId) !== 1 || requirementBasis(reader, at.campaignId) === at.basis);
}

/** Привязывает назначение до выдачи треда. Менять кандидата и состав требований у попытки нельзя. */
export function bindLiveAttempt(tx: Tx, at: LiveAttemptKey, required: readonly LiveRequirement[]): boolean {
  const own = active(tx, at.attemptId);
  if (!own || own.campaignId !== at.campaignId || own.round !== at.round || !checked(tx, at)) return false;
  const parsed = requirementsShape.safeParse(required);
  if (!parsed.success || new Set(parsed.data.map(({ id }) => id)).size !== parsed.data.length) return false;
  const requirements = canonicalJson(parsed.data);
  const old = binding(tx, at.attemptId);
  if (old) return sameKey(old, at) && old.requirements === requirements;
  return tx.run("INSERT INTO live_run(attempt_id,campaign_id,head,basis,round,requirements_json) VALUES (?,?,?,?,?,?)",
    [at.attemptId, at.campaignId, at.head, at.basis, at.round, requirements]).changes === 1;
}

function current(reader: SqlReader, attemptId: string, taskId?: string): Bound | undefined {
  const own = active(reader, attemptId);
  if (!own || own.state === "queued" || (taskId !== undefined && own.taskId !== taskId)) return undefined;
  const found = binding(reader, attemptId);
  return found && own.campaignId === found.campaignId && own.round === found.round && checked(reader, found) ? found : undefined;
}

export function readLiveAttempt(reader: SqlReader, attemptId: string): LiveAttemptKey | undefined {
  const found = current(reader, attemptId);
  if (!found) return undefined;
  const { campaignId, head, basis, round } = found;
  return { campaignId, attemptId, head, basis, round };
}

function writable(reader: SqlReader, at: LiveAttemptKey): Bound | undefined {
  const found = current(reader, at.attemptId);
  return found && sameKey(at, found) && found.report === null ? found : undefined;
}

const launchKey = (attemptId: string) => `pipeline:live-launch:${attemptId}`;
const launchShape = z.object({ session: z.string(), http: z.boolean(), browser: z.boolean() });

function liveLaunch(reader: SqlReader, attemptId: string) {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [launchKey(attemptId)]);
  return row && launchShape.safeParse(readJson(row.value)).data;
}

export function beginLiveSession(tx: Tx, at: LiveAttemptKey, session: string, now: number): boolean {
  if (!writable(tx, at)) return false;
  tx.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
  [launchKey(at.attemptId), JSON.stringify({ session, http: false, browser: false }), now, now]);
  tx.run("UPDATE live_run SET ready=0 WHERE attempt_id=?", [at.attemptId]);
  tx.run("DELETE FROM live_shot WHERE attempt_id=?", [at.attemptId]);
  return true;
}

export function markLiveReady(tx: Tx, at: LiveAttemptKey, session: string): boolean {
  if (!writable(tx, at) || liveLaunch(tx, at.attemptId)?.session !== session) return false;
  return tx.run("UPDATE live_run SET ready=1 WHERE attempt_id=?", [at.attemptId]).changes === 1;
}

export function markLiveAction(tx: Tx, at: LiveAttemptKey, session: string, kind: LiveActionKind, now: number): boolean {
  if (writable(tx, at)?.ready !== 1) return false;
  const launch = liveLaunch(tx, at.attemptId);
  if (launch?.session !== session) return false;
  if (launch[kind]) return true;
  return tx.run("UPDATE meta SET value=?,updated_at=? WHERE key=?",
    [JSON.stringify({ ...launch, [kind]: true }), now, launchKey(at.attemptId)]).changes === 1;
}

/** Байты и SHA передаются проверившим их адаптером. Лимит считается в байтах PNG, до base64. */
export function saveLiveShot(tx: Tx, at: LiveAttemptKey, session: string, shot: StoredLiveShot & { attemptId: string; bytes: number }): boolean {
  if (shot.attemptId !== at.attemptId || shot.bytes <= 0 || shot.bytes > MAX_LIVE_SHOT_BYTES) return false;
  if (writable(tx, at)?.ready !== 1 || liveLaunch(tx, at.attemptId)?.session !== session) return false;
  const { id, png, sha256, bytes } = shot;
  const old = tx.get<{ attemptId: string; sha256: string }>("SELECT attempt_id AS attemptId,sha256 FROM live_shot WHERE id=?", [id]);
  if (old) return old.attemptId === at.attemptId && old.sha256 === sha256;
  const used = tx.get<{ bytes: number }>(`SELECT coalesce(sum(s.bytes),0) AS bytes FROM live_shot s
    JOIN live_run r ON r.attempt_id=s.attempt_id WHERE r.campaign_id=?`, [at.campaignId])!.bytes;
  if (used + bytes > MAX_LIVE_REQUEST_BYTES) return false;
  return tx.run("INSERT INTO live_shot(id,attempt_id,sha256,png,bytes) VALUES (?,?,?,?,?)",
    [id, at.attemptId, sha256, png, bytes]).changes === 1;
}

type Refusal = { readonly ok: false; readonly reason: string; readonly id?: string };
const refusal = (reason: string, id?: string): Refusal => ({ ok: false, reason, ...(id === undefined ? {} : { id }) });

function actionIssue(launch: ReturnType<typeof liveLaunch>, target: LiveRequirement, row: LiveRow): Refusal | undefined {
  if (row.state === "unchecked") return undefined;
  if (target.level === "окно") return launch?.browser ? undefined : refusal("browser_action_required", row.id);
  return launch?.http || launch?.browser ? undefined : refusal("action_required", row.id);
}

function rowIssue(reader: SqlReader, found: Bound, launch: ReturnType<typeof liveLaunch>, target: LiveRequirement, row: LiveRow): Refusal | undefined {
  if (row.state !== "unchecked" && found.ready !== 1) return refusal("not_ready", row.id);
  if (row.state === "unchecked" && !row.reason?.trim()) return refusal("missing_reason", row.id);
  if (row.state !== "unchecked" && (!row.did?.trim() || !row.saw?.trim())) return refusal("missing_observation", row.id);
  const action = actionIssue(launch, target, row);
  if (action) return action;
  const needsShot = target.level === "окно" && row.state !== "unchecked";
  if (row.shot === undefined) return needsShot ? refusal("shot_unavailable", row.id) : undefined;
  if (!reader.get("SELECT 1 FROM live_shot WHERE attempt_id=? AND id=?", [found.attemptId, row.shot])) return refusal("shot_unavailable", row.id);
  return undefined;
}

function validateRows(reader: SqlReader, found: Bound, rows: readonly LiveRow[]): Refusal | undefined {
  const required = requirementsShape.safeParse(readJson(found.requirements)).data;
  if (!required) return refusal("requirements_unavailable");
  const targets = new Map(required.map(target => [target.id, target]));
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) return refusal("duplicate_requirement", row.id);
    seen.add(row.id);
    if (!targets.has(row.id)) return refusal("foreign_requirement", row.id);
  }
  for (const target of required) if (!seen.has(target.id)) return refusal("missing_requirement", target.id);
  const launch = liveLaunch(reader, found.attemptId);
  for (const row of rows) {
    const invalid = rowIssue(reader, found, launch, targets.get(row.id)!, row);
    if (invalid) return invalid;
  }
  return undefined;
}

function clip(text: string): string {
  const signs = [...text];
  return signs.length > 1500 ? signs.slice(0, 1499).join("") + "…" : text;
}

function safeRow(tx: Tx, { id, state, shot, ...texts }: LiveRow): LiveRow {
  if (state === "unchecked" && texts.reason && Object.hasOwn(liveFailureLabels, texts.reason)) texts.reason = liveFailureLabels[texts.reason];
  const cleaned = cleanerOf(tx)?.text(texts) ?? texts;
  const brief = Object.fromEntries(Object.entries(cleaned).flatMap(([field, value]) => value === undefined ? [] : [[field, clip(value)]]));
  return { id, state, ...(shot === undefined ? {} : { shot }), ...brief };
}

function saveRows(tx: Tx, attemptId: string, rows: readonly LiveRow[], hash: string | null): boolean {
  return tx.run("UPDATE live_run SET report_json=?,response_hash=? WHERE attempt_id=? AND report_json IS NULL",
    [canonicalJson(rows.map(row => safeRow(tx, row))), hash, attemptId]).changes === 1;
}

export function recordLiveReport(tx: Tx, taskId: string, attemptId: string, rows: readonly LiveRow[]):
  Refusal | { readonly ok: true; readonly repeated: boolean } {
  const found = current(tx, attemptId, taskId);
  if (!found) return refusal("live_attempt_required");
  const hash = sha256Hex(canonicalJson(rows));
  if (found.report !== null) return found.responseHash === hash ? { ok: true, repeated: true } : refusal("report_recorded");
  const invalid = validateRows(tx, found, rows);
  if (invalid) return invalid;
  return saveRows(tx, attemptId, rows, hash) ? { ok: true, repeated: false } : refusal("report_recorded");
}

/** Служебный итог несданной попытки. Сданный отчёт и данные нового кандидата не меняются. */
export function saveLiveUnchecked(tx: Tx, at: LiveAttemptKey, reason: string): boolean {
  const found = binding(tx, at.attemptId);
  if (!found || !sameKey(at, found) || !checked(tx, at) || !reason.trim() || found.report !== null) return false;
  const required = requirementsShape.safeParse(readJson(found.requirements)).data;
  return required !== undefined && saveRows(tx, at.attemptId, required.map(({ id }) => ({ id, state: "unchecked", reason })), null);
}

export function readLive(reader: SqlReader, campaignId: string): LiveReport | undefined {
  const row = reader.get<LiveAttemptKey & { report: string }>(
    `SELECT ${KEY},report_json AS report FROM live_run WHERE campaign_id=? AND report_json IS NOT NULL ORDER BY rowid DESC LIMIT 1`, [campaignId]);
  if (!row) return undefined;
  const { report, ...at } = row;
  const rows = liveRows.safeParse(readJson(report)).data;
  return rows === undefined ? undefined : { ...at, rows };
}

export function readCurrentLive(reader: SqlReader, campaignId: string): LiveReport | undefined {
  const report = readLive(reader, campaignId);
  return report && checked(reader, report) ? report : undefined;
}

export function readLiveRepair(reader: SqlReader, campaignId: string, limit: number,
  cards: readonly { kind: string; phase: string; plan_key: string | null }[]) {
  if (repairCardLimitReached(cards, limit)) return undefined;
  const report = readCurrentLive(reader, campaignId);
  if (!report || !report.rows.some(row => row.state === "fail")) return undefined;
  const planKey = `${LIVE_REPAIR_PREFIX}${report.basis}`;
  if (cards.some(card => card.plan_key === planKey)) return undefined;
  const stage = coveredRequirementPlan(reader, campaignId)?.origin.fanoutKey;
  return stage === undefined ? undefined : { stage, planKey, rows: report.rows };
}

export function readLiveShot(reader: SqlReader, campaignId: string, id: string): StoredLiveShot | undefined {
  const report = readCurrentLive(reader, campaignId);
  if (!report?.rows.some(row => row.shot === id)) return undefined;
  return reader.get<StoredLiveShot>("SELECT id,sha256,png FROM live_shot WHERE id=? AND attempt_id=?", [id, report.attemptId]);
}
