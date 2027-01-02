import { AUTHOR_STARTED } from "../../storage/pipeline-started.ts";
import { parseCheckDigest, type CheckDigest } from "../../domain/check-digest.ts";
import { readableJournalBody, visibleJournalEvent } from "../../storage/journal-visibility.ts";
import { wholeCheckOf, type WholeCheckReport } from "../../storage/pipeline-whole-check.ts";
// К8 (T1575): чтение записей заявки и фактов о задачах её карточек для окна. Читает таблицы само: `application` не
// импортирует `orchestration`, поэтому формы версии и строк здесь свои и узкие.
import { OCCUPIED_ATTEMPT_STATES } from "../../ports/launch.ts";
import { readJson } from "../../storage/json-read.ts";
import { OPEN_REQUIREMENT_CHOICES } from "../../storage/product-question-read.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface ModelBody {
  readonly provider_id: string;
  readonly model_id: string;
}
export interface RoleBody {
  readonly role: string;
  readonly model: ModelBody;
}
export type VerifyBody = { readonly kind: "commands" | "quality" } | ({ readonly kind: "agent" } & RoleBody);
export interface StageBody {
  readonly decision?: "new-project" | "existing-project";
  readonly key: string;
  readonly title: string;
  readonly kind: "agent" | "plan" | "fanout" | "owner";
  readonly roles?: readonly RoleBody[];
  readonly permissionMode?: string;
  readonly parallel?: number;
  readonly cardMinutes?: number;
  readonly verify?: readonly VerifyBody[];
  readonly returns?: number;
}
export interface VersionBody {
  readonly stages: readonly StageBody[];
  readonly limits: { readonly cards: number; readonly runHours: number };
}

export interface RunRecord {
  readonly created_at: number;
  readonly campaign_id: string;
  readonly project_id: string;
  readonly project_name: string;
  readonly title: string;
  readonly goal: string | null;
  readonly pipeline_id: string;
  readonly pipeline_name: string;
  readonly version: number;
  readonly branch: string;
  readonly result_head: string | null;
  readonly merging_head: string | null;
  readonly main_thread: string | null;
  readonly prompt: string | null;
  readonly state: "backlog" | "running" | "paused" | "waiting_owner" | "stopped" | "done";
  readonly finish_started: 0 | 1;
  readonly stage_key: string | null;
  readonly confirmed_stage_key: string | null;
  readonly limits_json: string | null;
  readonly started_at: number | null;
  readonly ended_at: number | null;
  readonly paused_at: number | null;
  readonly result: "merged" | "branch_kept" | null;
  readonly wait_reason: string | null;
  readonly wait_params_json: string | null;
  readonly wait_since: number | null;
  readonly rev: number;
  readonly seq: number;
}

export interface CardRecord {
  readonly campaign_id: string;
  readonly task_id: string;
  readonly stage_key: string;
  readonly plan_key: string | null;
  readonly kind: "work" | "verify" | "conflict" | "summary";
  readonly role: string | null;
  readonly label: string | null;
  readonly what: string | null;
  readonly subject_task_id: string | null;
  readonly step: number | null;
  readonly round: number;
  readonly no: number | null;
  readonly returns: number;
  readonly asked_round: number | null;
  readonly head_commit: string | null;
  readonly merge_json: string | null;
  readonly wait_reason: string | null;
  readonly wait_params_json: string | null;
  readonly wait_since: number | null;
  readonly verdict: "pass" | "fail" | null;
  readonly verdict_text: string | null;
  readonly verdict_at: number | null;
  readonly title: string;
  readonly phase: string;
  readonly task_rev: number;
  /** Ревизия записи карточки: растёт и со сменой вопроса — по ней принимается ответ. */
  readonly card_rev: number;
  readonly task_created: number;
  readonly task_updated: number;
  readonly execution_state: string | null;
  readonly thread_node_id: string | null;
  readonly thread_id: string | null;
  readonly dispatched: number;
  readonly started?: number;
  readonly assigned_role?: string | null;
  readonly assigned_provider?: string | null;
  readonly assigned_model?: string | null;
}

export interface AttemptRecord {
  readonly id: string;
  readonly task_id: string;
  readonly execution_state: string;
  readonly created_at: number;
  readonly thread_node_id?: string | null;
  readonly thread_id?: string | null;
  readonly attempt_no?: number;
  readonly role_id?: string | null;
  readonly provider?: string | null;
  readonly model?: string | null;
}
export interface CommandOutput {
  readonly criterionId: string;
  readonly command: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly tail: string;
  readonly durationMs: number;
  readonly digest?: CheckDigest;
}
export interface CheckRecord {
  readonly run_id: string | null;
  readonly task_id: string;
  readonly step: number;
  readonly round: number;
  readonly commit_sha: string;
  readonly outcome: "pass" | "fail" | null;
  readonly quality_status?: "unmeasured" | null;
  readonly command_previous?: number | null;
  readonly started_at: number;
  readonly finished_at: number | null;
  readonly report_json: string | null;
}
export interface TaskEvent {
  readonly task_id: string;
  readonly action: string;
  readonly at: number;
  readonly payload_json: string | null;
}

/** Всё о карточках одной заявки: чтений — по одному на таблицу, а не на заявку и не на карточку. */
export interface CardFactSet {
  readonly cards: readonly CardRecord[];
  readonly attempts: readonly AttemptRecord[];
  readonly checks: readonly CheckRecord[];
  readonly events: readonly TaskEvent[];
  readonly accepted: ReadonlyMap<string, number>;
  readonly links: readonly { readonly task_id: string; readonly depends_on_task_id: string }[];
  /** Вывод команд по идентификатору запуска. */
  readonly outputs: ReadonlyMap<string, readonly CommandOutput[]>;
  /** Карточки, чей тред (или тред проверяющей) ждёт места в очереди BB. */
  readonly queued: ReadonlySet<string>;
  readonly wholeReport?: WholeCheckReport;
  readonly wholeQuality?: WholeCheckReport["quality"];
}

const RUNS = `SELECT r.campaign_id, c.project_id, pr.name AS project_name, c.title, c.goal, r.pipeline_id, p.name AS pipeline_name,
  COALESCE(r.version, p.head_version) AS version, r.branch, r.state, r.stage_key, r.confirmed_stage_key, r.limits_json, r.started_at, r.ended_at, r.paused_at, r.result,
  r.wait_reason, r.wait_params_json, r.wait_since, r.rev, r.seq, r.result_head, r.merging_head, r.main_thread, r.prompt, r.created_at, r.finish_started
  FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id JOIN project pr ON pr.id = c.project_id JOIN pipeline p ON p.id = r.pipeline_id`;

export const readRunRecords = (reader: SqlReader): RunRecord[] => reader.all<RunRecord & object>(`${RUNS} ORDER BY r.rowid`);
export const readRunRecord = (reader: SqlReader, campaignId: string): RunRecord | undefined =>
  reader.get<RunRecord & object>(`${RUNS} WHERE r.campaign_id = ?`, [campaignId]);

/** Заявки доски и бэклога: идущие, идеи и законченные не раньше `doneSince`; прочая история не читается. */
export const readBoardRecords = (reader: SqlReader, doneSince: number): RunRecord[] => reader.all<RunRecord & object>(
  `${RUNS} WHERE r.state IN ('backlog', 'running', 'paused', 'waiting_owner') OR (r.state = 'done' AND r.ended_at >= ?) ORDER BY r.rowid`, [doneSince],
);

export function readVersionBody(reader: SqlReader, run: Pick<RunRecord, "pipeline_id" | "version">): VersionBody {
  const row = reader.get<{ body_json: string }>("SELECT body_json FROM pipeline_version WHERE pipeline_id = ? AND version = ?", [run.pipeline_id, run.version]);
  return JSON.parse(row!.body_json) as VersionBody;
}

const IN_LIST = "IN (SELECT value FROM json_each(?))";

const CARDS = `WITH wanted(id) AS (SELECT value FROM json_each(?)), product_questions AS (${OPEN_REQUIREMENT_CHOICES})
  SELECT c.campaign_id, c.task_id, c.stage_key, c.plan_key, c.kind, c.role, c.label, c.what, c.subject_task_id, c.step, c.round, c.no, c.returns, c.asked_round,
  c.merge_json, c.head_commit, c.wait_reason, c.wait_params_json, c.wait_since, c.verdict, c.verdict_text, c.verdict_at, c.rev AS card_rev,
  src.role_id AS assigned_role, src.provider_id AS assigned_provider, src.model_id AS assigned_model, t.title, t.phase, t.rev AS task_rev, t.created_at AS task_created, t.updated_at AS task_updated, a.execution_state, a.thread_node_id, a.thread_id,
  EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = t.current_attempt_id AND d.side = 'executor') AS dispatched,
  (${AUTHOR_STARTED}) AS started, q.since AS product_wait_since
  FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id
  LEFT JOIN assignment s ON s.id = t.current_assignment_id LEFT JOIN agent_profile_revision_source src ON src.revision_id = s.profile_revision_id
  LEFT JOIN product_questions q ON q.taskId=c.task_id AND q.runId=c.campaign_id AND q.round=c.round AND q.head=c.head_commit AND t.phase='review'
  WHERE c.campaign_id IN (SELECT id FROM wanted) ORDER BY c.campaign_id, c.no, c.rowid`;

function readEvents(reader: SqlReader, ids: string): TaskEvent[] {
  return reader.all<TaskEvent & object>(
    `SELECT json_extract(ref.value, '$.id') AS task_id, e.action, e.received_ts AS at, CASE WHEN ${readableJournalBody("e")} THEN e.payload_json END AS payload_json FROM event e, json_each(e.entity_refs_json) ref
      WHERE ${visibleJournalEvent("e")} AND ((e.action IN ('task.transition', 'review.request', 'review.reject', 'result.report', 'task.cancel', 'pipeline.run.repeat')
        AND e.result IN ('ok', 'accepted_pending')) OR (e.action = 'attempt.late_report' AND e.result = 'ok'))
        AND json_extract(ref.value, '$.type') = 'task' AND json_extract(ref.value, '$.id') ${IN_LIST} ORDER BY e.seq`, [ids],
  );
}

function readAttempts(reader: SqlReader, ids: string, depth: "rows" | "full"): AttemptRecord[] {
  if (depth === "rows") return reader.all<AttemptRecord & object>(
    `SELECT id, task_id, execution_state, created_at, thread_id FROM execution_attempt WHERE task_id ${IN_LIST} ORDER BY task_id, attempt_no`, [ids],
  );
  return reader.all<AttemptRecord & object>(
    `SELECT a.id, a.task_id, a.execution_state, a.created_at, a.thread_id, a.thread_node_id, a.attempt_no,
       src.role_id, COALESCE(a.provider_id, src.provider_id) AS provider, COALESCE(a.model, src.model_id) AS model
     FROM execution_attempt a LEFT JOIN assignment s ON s.id = a.assignment_id AND s.task_id = a.task_id
     LEFT JOIN agent_profile_revision_source src ON src.revision_id = s.profile_revision_id
     WHERE a.task_id ${IN_LIST} ORDER BY a.created_at, a.task_id, a.attempt_no, a.id`, [ids],
  );
}

function readOutputs(reader: SqlReader, checks: readonly CheckRecord[]): Map<string, CommandOutput[]> {
  const rows = reader.all<{ run_id: string; criterion_id: string; command: string; exit_code: number | null; timed_out: number; tail: string; duration_ms: number; digest_json: string | null }>(
    `SELECT run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, digest_json FROM check_command_output WHERE run_id ${IN_LIST} ORDER BY run_id, rowid`,
    [JSON.stringify(checks.map((check) => check.run_id))],
  );
  const found = new Map<string, CommandOutput[]>();
  for (const row of rows) {
    const digest = parseCheckDigest(row.digest_json);
    const output = { criterionId: row.criterion_id, command: row.command, exitCode: row.exit_code, timedOut: row.timed_out === 1, tail: row.tail, durationMs: row.duration_ms, ...(digest === undefined ? {} : { digest }) };
    found.set(row.run_id, [...(found.get(row.run_id) ?? []), output]);
  }
  return found;
}

/** Метку ставит надзор (`watch.ts`) на попытку; проверяющая показывается на карточке своего предмета. */
const QUEUED = `WITH wanted AS (SELECT value FROM json_each(?))
  SELECT CASE c.kind WHEN 'verify' THEN c.subject_task_id ELSE c.task_id END AS shown FROM pipeline_card c
  JOIN task t ON t.id = c.task_id JOIN meta m ON m.key = 'watch:queued:' || t.current_attempt_id WHERE c.campaign_id IN (SELECT value FROM wanted)
  UNION ALL
  SELECT CASE c.kind WHEN 'verify' THEN c.subject_task_id ELSE c.task_id END AS shown FROM pipeline_card c
  JOIN pipeline_run r ON r.campaign_id = c.campaign_id AND r.state = 'running'
  JOIN meta m ON m.key = 'pipeline:seat-queue:' || c.campaign_id JOIN json_each(m.value) j ON j.value = c.task_id
  JOIN task t ON t.id = c.task_id AND t.phase NOT IN ('accepted', 'cancelled', 'archived')
  WHERE c.campaign_id IN (SELECT value FROM wanted)`;

function grouped<R>(rows: readonly R[], key: (row: R) => string): Map<string, R[]> {
  const found = new Map<string, R[]>();
  for (const row of rows) {
    const list = found.get(key(row));
    if (list) list.push(row);
    else found.set(key(row), [row]);
  }
  return found;
}

/**
 * `rows` — только то, из чего складывается строка списка. Журнал растёт без конца, а ссылки на задачу в нём не
 * проиндексированы: его читают лишь для открытой заявки (`full`).
 */
export function readFactSets(reader: SqlReader, campaignIds: readonly string[], depth: "rows" | "full"): ReadonlyMap<string, CardFactSet> {
  const cards = reader.all<CardRecord & { product_wait_since: number | null }>(CARDS, [JSON.stringify(campaignIds)])
    .map(({ product_wait_since, ...card }) => withProductWait(card, product_wait_since));
  const ids = JSON.stringify(cards.map((card) => card.task_id));
  const accepted = reader.all<{ task_id: string; at: number }>(`SELECT task_id, min(created_at) AS at FROM acceptance WHERE task_id ${IN_LIST} GROUP BY task_id`, [ids]);
  const report = depth === "full" ? "report_json" : "NULL AS report_json";
  const checks = reader.all<CheckRecord & object>(`SELECT run_id, task_id, step, round, commit_sha, outcome, started_at, finished_at, ${report},
    CASE WHEN outcome = 'fail' AND json_valid(report_json) THEN json_extract(report_json, '$.status') END AS quality_status,
    CASE WHEN outcome = 'fail' AND json_valid(report_json) THEN
      CASE WHEN json_extract(report_json, '$.comparisonVersion') = 2 THEN json_extract(report_json, '$.preexisting') END
    END AS command_previous
    FROM pipeline_check WHERE task_id ${IN_LIST} ORDER BY round, step`, [ids]);
  // Поиск по задаче — общий на все заявки; перебираемые перечни — у каждой свои.
  const shared = {
    events: depth === "full" ? readEvents(reader, ids) : [],
    outputs: depth === "full" ? readOutputs(reader, checks) : new Map<string, readonly CommandOutput[]>(),
    accepted: new Map(accepted.map((row) => [row.task_id, row.at])),
    queued: new Set(reader.all<{ shown: string }>(QUEUED, [JSON.stringify(campaignIds)]).map((row) => row.shown)),
  };
  const run = new Map(cards.map((card) => [card.task_id, card.campaign_id]));
  const ofRun = (row: { readonly task_id: string }) => run.get(row.task_id)!;
  const mine = {
    cards: grouped(cards, (card) => card.campaign_id),
    attempts: grouped(readAttempts(reader, ids, depth), ofRun),
    checks: grouped(checks, ofRun),
    links: grouped(reader.all<{ task_id: string; depends_on_task_id: string }>(
      `SELECT task_id, depends_on_task_id FROM task_dependency WHERE kind = 'blocks' AND task_id ${IN_LIST} ORDER BY task_id, depends_on_task_id`, [ids]), ofRun),
  };
  return new Map(campaignIds.map(id => {
    const whole = depth === "full" ? wholeCheckOf(reader, id) : undefined;
    return [id, { ...shared,
      ...(whole?.quality === undefined ? {} : { wholeQuality: whole.quality }),
      ...(whole === undefined ? {} : { wholeReport: whole }),
      cards: mine.cards.get(id) ?? [], attempts: mine.attempts.get(id) ?? [], checks: mine.checks.get(id) ?? [], links: mine.links.get(id) ?? [],
    }];
  }));
}

function withProductWait(card: CardRecord, since: number | null): CardRecord {
  if (since !== null) {
    return { ...card, asked_round: card.round, wait_reason: "reconcile_question", wait_since: since,
      wait_params_json: '{"productChoice":1}' };
  }
  if (card.wait_reason !== "reconcile_question") return card;
  const saved = readJson(card.wait_params_json) as { productChoice?: number } | undefined;
  return saved?.productChoice === 1
    ? { ...card, asked_round: null, wait_reason: null, wait_since: null, wait_params_json: null } : card;
}

export const readCardFacts = (reader: SqlReader, campaignId: string, depth: "rows" | "full"): CardFactSet =>
  readFactSets(reader, [campaignId], depth).get(campaignId)!;

export const isLive = (card: Pick<CardRecord, "execution_state" | "dispatched">): boolean =>
  card.execution_state !== null && (OCCUPIED_ATTEMPT_STATES as readonly string[]).includes(card.execution_state)
  && !(card.execution_state === "queued" && card.dispatched === 0);

export function readRoleNames(reader: SqlReader): ReadonlyMap<string, string> {
  return new Map(reader.all<{ id: string; name: string }>("SELECT id, name FROM agent_role").map((row) => [row.id, row.name]));
}
