// P7-14, выходы (1), (9), (11), (11а): хранилище проверки — функции над переданной транзакцией. Сначала итоги всех
// обязательных критериев и полнота полей записи, потом записи: доказательства пишет только полный запуск. Решает только
// последний запуск текущей попытки. Строки добавляются и не правятся.
import type { CriteriaState, CriteriaStatePort } from "../ports/criteria-state.ts";
import { KeptCopySchema, type CheckObservation, type KeptCopy, type ObservedCriterion, type ObservedVersions, UNKNOWN_HOST_VERSION } from "../ports/file-check.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { Criterion, LinkedEvidence, TaskEvidenceView } from "./criteria.ts";
import { writeCriterionChangeTx, type CriterionWrite } from "./criterion-write.ts";
import { markNeedsReview } from "./index.ts";
import { baselineCommit, validateNewEvidence, type EvidenceRecord } from "./evidence.ts";
import { candidateOf, judge, type Expectation, type ExpectKind, type Verdict } from "./file-check.ts";

const CHECKER = "imperium:file-check";
const CHECKER_VERSION = "file-check@1";
const LIMITS = "один файл с диска рабочей копии, до 1 МиБ, без запуска команд";
/** Откуда взята каждая версия окружения (D925): BB и ОС спрошены у хоста, SDK — тот, с которым собран плагин. */
const versionSources = ({ host_version }: ObservedVersions) =>
  ({ bb_version: "observed", sdk_version: "build", host_version: host_version === UNKNOWN_HOST_VERSION ? "unavailable" : "observed" }) as const;

export interface StoredExpectation extends Expectation {
  readonly path: string;
}

export interface StoredCriterion {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  /** `null` — критерий записан без ожидания: проверять нечего. */
  readonly expect: StoredExpectation | null;
}

interface CriterionRow {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly path: string | null;
  readonly kind: ExpectKind | null;
  readonly value: string | null;
  readonly command: string | null;
}

/** Команда лежит своей таблицей; пути у неё нет. */
function expectOf({ path, kind, value, command }: CriterionRow): StoredExpectation | null {
  if (command !== null) return { path: "", kind: "command", value: command };
  return path === null || kind === null ? null : { path, kind, value };
}

/** Обязательные критерии задачи с ожиданием их действующей версии, в порядке появления. */
export function mandatoryCriteria(reader: SqlReader, taskId: string): StoredCriterion[] {
  return reader.all<CriterionRow>(
    `SELECT c.id, c.version, c.text, k.path, k.expect_kind AS kind, k.expect_value AS value, m.command FROM criterion c
       LEFT JOIN criterion_check k ON k.criterion_id = c.id AND k.criterion_version = c.version
       LEFT JOIN criterion_command m ON m.criterion_id = c.id AND m.criterion_version = c.version
      WHERE c.task_id = ? AND c.mandatory = 1 ORDER BY c.created_at, c.id`, [taskId],
  ).map((row) => ({ id: row.id, version: row.version, text: row.text, expect: expectOf(row) }));
}

export function writeExpectation(tx: Tx, expectation: StoredExpectation & { readonly criterionId: string; readonly version: number }, at: number, by: string): void {
  const { criterionId, version, path, kind, value } = expectation;
  // P7-08b: путь исполняется, значение сравнивается — заменить их нельзя, поэтому запись отклоняется.
  cleanerOf(tx)?.guard([path, value]);
  if (kind === "command") {
    tx.run("INSERT INTO criterion_command (criterion_id, criterion_version, command, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?)",
      [criterionId, version, value, at, at, by]);
    return;
  }
  tx.run(
    "INSERT INTO criterion_check (criterion_id, criterion_version, path, expect_kind, expect_value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [criterionId, version, path, kind, value, at, at, by],
  );
}

export const lastRunNo = (reader: SqlReader, taskId: string): number =>
  reader.get<{ n: number | null }>("SELECT max(run_no) AS n FROM check_run WHERE task_id = ?", [taskId])?.n ?? 0;

/** Изменение критерия из команды владельца; критерий среза всегда обязательный. */
export interface CriterionCommand extends Omit<CriterionWrite, "task_id" | "change"> {
  readonly taskId: string;
  readonly change: { readonly op: "add"; readonly id: string; readonly text: string } | { readonly op: "edit"; readonly id: string; readonly text?: string };
}

/** Та же запись критерия, что у `writeCriterionChange`; отдаёт новую версию либо код отказа. */
export function writeCriterion(tx: Tx, { taskId, change, ...context }: CriterionCommand): { readonly ok: true; readonly version: number } | { readonly ok: false; readonly code: string } {
  const outcome = writeCriterionChangeTx(tx, {
    ...context, task_id: taskId,
    change: change.op === "add" ? { op: "add", criterion: { id: change.id, task_id: taskId, text: change.text, mandatory: true } } : change,
  });
  if (!outcome.ok) return { ok: false, code: outcome.error.code };
  return { ok: true, version: outcome.value.criteria.find((criterion) => criterion.id === change.id)!.version };
}

/** Начальные критерии задачи — команды проверки, которые называет тот, кто её заводит (К6, T1575). */
export interface CommandCriteria {
  readonly taskId: string;
  readonly commands: readonly string[];
  /** Заводящий задачу: он же автор критериев. */
  readonly actorId: string;
  readonly originNodeId: string;
  readonly now: number;
  readonly correlationId: string;
  newId(): string;
}

/** Обязательные критерии вида `command` — тем же единственным путём записи критерия, в транзакции создания задачи. */
export function closeCommandCriteria(tx: Tx, { taskId, commands, actorId, originNodeId, now, correlationId, newId }: CommandCriteria): void {
  for (const command of commands) {
    const id = newId();
    const written = writeCriterion(tx, {
      taskId, change: { op: "add", id, text: `Команда проверки: ${command}` }, actor: { id: actorId }, taskAuthor: { id: actorId }, atBirth: true,
      event: { id: newId(), originNodeId, sourceTs: now, receivedTs: now, correlationId },
    });
    if (!written.ok) throw new Error(`Критерий команды не записан: ${written.code}`);
    writeExpectation(tx, { criterionId: id, version: written.version, path: "", kind: "command", value: command }, now, actorId);
  }
}

export interface RunInput {
  readonly runId: string;
  readonly taskId: string;
  /** Свой узел. */
  readonly nodeId: string;
  readonly now: number;
  newId(): string;
  readonly attempt: { readonly id: string; readonly threadNodeId: string | null; readonly threadId: string };
  readonly observation: CheckObservation;
  /** Обязательные критерии с ожиданием; порядок и состав сверены с наблюдением вызывающим. */
  readonly criteria: readonly StoredCriterion[];
  readonly requirementIds: readonly string[];
  readonly contractRevId: string | null;
  readonly configHash: string | null;
}

export interface RunItem extends Verdict {
  readonly criterionId: string;
  readonly version: number;
  readonly path: string;
  readonly evidenceId: string | null;
}

export interface RunSummary {
  readonly runNo: number;
  readonly complete: boolean;
  readonly candidate: string | null;
  readonly items: readonly RunItem[];
}

const given = (value: string | null): boolean => value !== null && value.trim() !== "";

/** Есть ли доверенные значения всех полей записи доказательства, не зависящих от критерия. */
function recordable({ attempt, observation, requirementIds, contractRevId, configHash }: RunInput): boolean {
  const { bb_version, sdk_version, host_version }: ObservedVersions = observation.versions;
  return requirementIds.length > 0 && [bb_version, sdk_version, host_version, contractRevId, configHash, attempt.threadNodeId, attempt.threadId].every(given);
}

interface Judged {
  readonly criterion: StoredCriterion;
  readonly seen: ObservedCriterion;
  readonly verdict: Verdict;
}

/** Без доверенного значения хотя бы одного поля прочитанный итог не записывается: поля не выдумываются. */
function judged(input: RunInput): Judged[] {
  const whole = recordable(input);
  return input.criteria.map((criterion) => {
    const seen = input.observation.criteria.find((one) => one.criterionId === criterion.id && one.version === criterion.version)!;
    const verdict = judge(input.observation, seen, criterion.expect!);
    const known = verdict.result === "pass" || verdict.result === "fail";
    return { criterion, seen, verdict: known && !whole ? { ...verdict, result: "inconclusive", reason: "record_incomplete" } as const : verdict };
  });
}

/** Команда проверки файла, как она записана в доказательстве. */
const checkCommand = (kind: string, path: string): string => `file-check ${kind} ${path}`;

/**
 * Что в записи доказательства зависит от вида. Команда смотрит всю рабочую копию: перечня путей у неё нет (`*`), свежесть
 * держит отпечаток копии в `source_commit`.
 */
function proofOf({ path, kind, value }: StoredExpectation) {
  return kind === "command"
    ? { covers_paths: ["*"], command: value!, test_version: "command-check@1", executor: "imperium:command-check",
      limits: "команда проекта в рабочей копии, со сроком; от вывода — конец" }
    : { covers_paths: [path], command: checkCommand(kind, path), test_version: CHECKER_VERSION, executor: CHECKER, limits: LIMITS };
}

function evidenceOf(input: RunInput, { criterion, verdict }: Judged, candidate: string): EvidenceRecord {
  const { observation, attempt } = input;
  const { hostId, environmentId, path: root } = observation.environment!;
  const checked = validateNewEvidence({
    id: input.newId(), task_id: input.taskId, level: "verified_by_run", applicability: "current", applicability_reason: null, superseded_by: null,
    ...proofOf(criterion.expect!), env_fingerprint: sha256Hex(JSON.stringify([hostId, environmentId, root])),
    requirement_ids: [...input.requirementIds], contract_rev_id: input.contractRevId, source_commit: candidate,
    artifact_hash: null, node_id: input.nodeId, thread_node_id: attempt.threadNodeId, thread_id: attempt.threadId,
    profile_rev_ids: [`imperium:${CHECKER_VERSION}`], effective_config_hash: input.configHash,
    environment: { ...observation.versions },
    started_at: observation.startedAt, finished_at: observation.finishedAt, result: verdict.result, log_ref: `command:${observation.commandId}`,
    simulated: observation.simulated, assessed_candidate: null,
  });
  // Полноту уже проверил `recordable`; отказ схемы здесь — ошибка программы, и команда откатывается целиком.
  if (!checked.ok) throw new Error(`file-check: ${checked.error.message}`);
  return checked.value;
}

function insertEvidence(tx: Tx, r: EvidenceRecord, now: number): void {
  // Путь мог стать известным секретом после записи критерия; он же — единственная свободная часть `command`.
  cleanerOf(tx)?.guard(r.covers_paths);
  tx.run(
    `INSERT INTO evidence (id, task_id, level, applicability, covers_paths_json, env_fingerprint, requirement_ids_json, contract_rev_id, source_commit,
       test_version, node_id, thread_node_id, thread_id, profile_rev_ids, effective_config_hash, environment_json, command, started_at, finished_at,
       result, log_ref, executor, limits, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.id, r.task_id, r.level, r.applicability, JSON.stringify(r.covers_paths), r.env_fingerprint, JSON.stringify(r.requirement_ids), r.contract_rev_id,
      r.source_commit, r.test_version, r.node_id, r.thread_node_id, r.thread_id, JSON.stringify(r.profile_rev_ids), r.effective_config_hash,
      JSON.stringify(r.environment), r.command, r.started_at, r.finished_at, r.result, r.log_ref, r.executor, r.limits, now, now, CHECKER],
  );
}

function insertResult(tx: Tx, input: RunInput, { criterion }: Judged, item: RunItem): void {
  tx.run(
    `INSERT INTO check_result (run_id, criterion_id, criterion_version, criterion_text, result, reason, evidence_id, size_bytes, sha256,
       created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.runId, criterion.id, criterion.version, cleanerOf(tx)?.text(criterion.text) ?? criterion.text, item.result, item.reason, item.evidenceId, item.sizeBytes, item.sha256,
      input.now, input.now, CHECKER],
  );
}

/** Столько конца вывода хранит запись запуска. */
const OUTPUT_TAIL_CHARS = 4000;
/** Управляющие последовательности терминала и знаки, кроме перевода строки и табуляции: в записи им нечего делать. */
const CONTROLS = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)|\u001b[@-_]?|[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Вывод чужой: секреты скрываются по шаблонам и именам полей, обрезается уже очищенное. */
function outputTail(tx: Tx, tail: string): string {
  const plain = tail.replace(CONTROLS, "");
  return (cleanerOf(tx)?.record(plain) ?? plain).slice(-OUTPUT_TAIL_CHARS);
}

/** Команда, код выхода и конец вывода — для окна. */
function insertOutput(tx: Tx, { runId, now }: RunInput, { criterion, seen }: Judged): void {
  const { run } = seen;
  if (!run) return;
  tx.run(
    `INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [runId, criterion.id, cleanerOf(tx)?.text(run.command) ?? run.command, run.exitCode, run.timedOut ? 1 : 0, outputTail(tx, run.tail), run.durationMs, now, now, CHECKER],
  );
}

/** Запуск, его итоги и — только у полного — записи доказательства; всё в транзакции вызывающего. */
export function recordRun(tx: Tx, input: RunInput): RunSummary {
  const all = judged(input);
  const complete = all.every(({ verdict }) => verdict.result === "pass" || verdict.result === "fail");
  const candidate = complete ? candidateOf(input.observation) : null;
  const runNo = lastRunNo(tx, input.taskId) + 1;
  tx.run(
    `INSERT INTO check_run (run_id, task_id, attempt_id, run_no, command_id, candidate, simulated, complete, version_sources_json,
       commit_sha, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.runId, input.taskId, input.attempt.id, runNo, input.observation.commandId, candidate, input.observation.simulated ? 1 : 0,
      complete ? 1 : 0, canonicalJson(versionSources(input.observation.versions)), input.observation.copy?.commit ?? null, input.now, input.now, CHECKER],
  );
  const items = all.map((one): RunItem => {
    const record = candidate === null ? null : evidenceOf(input, one, candidate);
    if (record !== null) insertEvidence(tx, record, input.now);
    const item: RunItem = {
      criterionId: one.criterion.id, version: one.criterion.version, path: one.criterion.expect!.path, ...one.verdict, evidenceId: record?.id ?? null,
    };
    insertResult(tx, input, one, item);
    insertOutput(tx, input, one);
    return item;
  });
  return { runNo, complete, candidate, items };
}

interface LastRun {
  readonly run_id: string;
  readonly run_no: number;
  readonly candidate: string | null;
  readonly simulated: number;
  readonly complete: number;
}

/** Последний по номеру запуск текущей попытки задачи. */
export const lastRunOfCurrentAttempt = (reader: SqlReader, taskId: string): LastRun | undefined =>
  reader.get<LastRun>(
    `SELECT r.run_id, r.run_no, r.candidate, r.simulated, r.complete FROM check_run r JOIN task t ON t.id = r.task_id AND t.current_attempt_id = r.attempt_id
      WHERE r.task_id = ? ORDER BY r.run_no DESC LIMIT 1`, [taskId],
  );

/** Итоги последнего запуска текущей попытки с командой каждой проверки (D1042); у прерванного запуска они тоже есть. */
export interface LastRunView {
  readonly runNo: number;
  readonly complete: boolean;
  readonly keptCopy?: KeptCopy;
  /** `exitCode`, `timedOut`, `tail`, `durationMs` есть только у критерия-команды, которую запускали. */
  readonly items: readonly {
    readonly criterionId: string; readonly command: string | null; readonly result: string; readonly reason: string | null;
    readonly exitCode?: number | null; readonly timedOut?: boolean; readonly tail?: string; readonly durationMs?: number;
  }[];
}

function readKept(reader: SqlReader, runId: string): KeptCopy | undefined {
  const event = reader.get<{ kept: string | null }>(
    "SELECT json_extract(e.payload_json, '$.kept_copy') AS kept FROM check_run r JOIN command_log c ON c.command_id = r.command_id " +
      "JOIN event e ON e.id = json_extract(c.outcome_json, '$.result.event_id') " +
      "WHERE r.run_id = ? AND e.action = 'check.run' AND e.result = 'ok' AND json_extract(e.payload_json, '$.run_id') = r.run_id", [runId],
  );
  if (event?.kept == null) return undefined;
  try {
    const parsed = KeptCopySchema.safeParse(JSON.parse(event.kept));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function readLastRun(reader: SqlReader, taskId: string): LastRunView | null {
  const run = lastRunOfCurrentAttempt(reader, taskId);
  if (run === undefined) return null;
  const rows = reader.all<LastItemRow>(
    `SELECT r.criterion_id AS id, r.result, r.reason, k.expect_kind AS kind, k.path, m.command AS planned,
        o.command AS ran, o.exit_code AS exitCode, o.timed_out AS timedOut, o.tail, o.duration_ms AS durationMs FROM check_result r
       LEFT JOIN criterion_check k ON k.criterion_id = r.criterion_id AND k.criterion_version = r.criterion_version
       LEFT JOIN criterion_command m ON m.criterion_id = r.criterion_id AND m.criterion_version = r.criterion_version
       LEFT JOIN check_command_output o ON o.run_id = r.run_id AND o.criterion_id = r.criterion_id
      WHERE r.run_id = ? ORDER BY r.criterion_id`, [run.run_id],
  );
  const keptCopy = readKept(reader, run.run_id);
  return { runNo: run.run_no, complete: run.complete === 1, items: rows.map(itemOf), ...(keptCopy === undefined ? {} : { keptCopy }) };
}

interface LastItemRow {
  readonly id: string; readonly result: string; readonly reason: string | null; readonly kind: string | null; readonly path: string | null;
  readonly planned: string | null; readonly ran: string | null; readonly exitCode: number | null; readonly timedOut: number | null; readonly tail: string | null;
  readonly durationMs: number | null;
}

function itemOf({ id, result, reason, kind, path, planned, ran, exitCode, timedOut, tail, durationMs }: LastItemRow): LastRunView["items"][number] {
  const file = kind === null || path === null ? null : checkCommand(kind, path);
  return {
    criterionId: id, command: planned ?? file, result, reason,
    ...(ran === null ? {} : { exitCode, timedOut: timedOut === 1, tail: tail ?? "", durationMs: durationMs ?? 0 }),
  };
}

type EvidenceRow = Record<string, string | number | null> & { readonly criterion_id: string; readonly criterion_version: number; readonly criterion_text: string };

function recordOf(row: Record<string, string | number | null>, simulated: boolean): EvidenceRecord {
  const json = (column: string): unknown => JSON.parse(row[column] as string);
  return {
    id: row["id"], task_id: row["task_id"], level: row["level"], applicability: row["applicability"], applicability_reason: row["applicability_reason"],
    superseded_by: row["superseded_by"], covers_paths: json("covers_paths_json"), env_fingerprint: row["env_fingerprint"],
    requirement_ids: json("requirement_ids_json"), contract_rev_id: row["contract_rev_id"], source_commit: row["source_commit"],
    test_version: row["test_version"], artifact_hash: row["artifact_hash"], node_id: row["node_id"], thread_node_id: row["thread_node_id"],
    thread_id: row["thread_id"], profile_rev_ids: json("profile_rev_ids"), effective_config_hash: row["effective_config_hash"],
    environment: json("environment_json"), command: row["command"], started_at: row["started_at"], finished_at: row["finished_at"],
    result: row["result"], log_ref: row["log_ref"], executor: row["executor"], limits: row["limits"], simulated, assessed_candidate: null,
  } as EvidenceRecord;
}

function linkedOf(row: EvidenceRow, simulated: boolean): LinkedEvidence {
  const { criterion_id, criterion_version, criterion_text } = row;
  return { record: recordOf(row, simulated), covers: [{ criterion_id, criterion_version, criterion_text }] };
}

const LISTED = "(SELECT value FROM json_each(?))";

/** Последний запуск текущей попытки каждой названной задачи; `ids` — JSON-массив задач. */
export function lastRunsOfCurrentAttempts(reader: SqlReader, ids: string): ReadonlyMap<string, LastRun & { readonly task_id: string }> {
  const rows = reader.all<LastRun & { task_id: string }>(
    `SELECT r.task_id, r.run_id, r.run_no, r.candidate, r.simulated, r.complete FROM task t
       JOIN check_run r ON r.task_id = t.id AND r.attempt_id = t.current_attempt_id WHERE t.id IN ${LISTED} ORDER BY r.run_no`, [ids],
  );
  return new Map(rows.map((row) => [row.task_id, row]));
}

/** Последние запуски текущих попыток, по которым вид строится: полные и с кандидатом. */
const provingRuns = (reader: SqlReader, ids: string): (LastRun & { readonly task_id: string; readonly candidate: string })[] =>
  [...lastRunsOfCurrentAttempts(reader, ids).values()]
    .filter((run): run is typeof run & { candidate: string } => run.complete === 1 && run.candidate !== null);

/** Задачи, где у обязательного критерия нет ожидания действующей версии. */
const unexpected = (reader: SqlReader, ids: string): ReadonlySet<string> => new Set(reader.all<{ task_id: string }>(
  `SELECT DISTINCT c.task_id FROM criterion c LEFT JOIN criterion_check k ON k.criterion_id = c.id AND k.criterion_version = c.version
     LEFT JOIN criterion_command m ON m.criterion_id = c.id AND m.criterion_version = c.version
    WHERE c.task_id IN ${LISTED} AND c.mandatory = 1 AND (k.path IS NULL OR k.expect_kind IS NULL) AND m.command IS NULL`, [ids],
).map((row) => row.task_id));

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): ReadonlyMap<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

const criteriaOfTasks = (reader: SqlReader, ids: string): ReadonlyMap<string, Criterion[]> => grouped(
  reader.all<Omit<Criterion, "mandatory"> & { mandatory: number }>(
    `SELECT id, task_id, text, version, mandatory, changed_by FROM criterion WHERE task_id IN ${LISTED} ORDER BY created_at, id`, [ids],
  ).map(({ mandatory, ...rest }) => ({ ...rest, mandatory: mandatory === 1 })),
  (criterion) => criterion.task_id,
);

const evidenceOfRuns = (reader: SqlReader, runs: string): ReadonlyMap<string, EvidenceRow[]> => grouped(
  reader.all<EvidenceRow & { run_id: string }>(
    `SELECT e.*, r.run_id, r.criterion_id, r.criterion_version, r.criterion_text FROM check_result r JOIN evidence e ON e.id = r.evidence_id
      WHERE r.run_id IN ${LISTED} ORDER BY e.created_at, e.id`, [runs],
  ),
  (row) => row.run_id as string,
);

/**
 * Виды доказательств названных задач постоянным числом запросов (D998): критерии и записи только одного запуска —
 * последнего текущей попытки. Запуск неполный, запусков нет либо у обязательного критерия нет ожидания — вида нет.
 */
export function taskEvidenceViews(reader: SqlReader, taskIds: readonly string[]): ReadonlyMap<string, TaskEvidenceView> {
  const ids = JSON.stringify(taskIds);
  const bare = unexpected(reader, ids);
  const runs = provingRuns(reader, ids).filter((run) => !bare.has(run.task_id));
  const criteria = criteriaOfTasks(reader, ids);
  const evidence = evidenceOfRuns(reader, JSON.stringify(runs.map((run) => run.run_id)));
  return new Map(runs.map((run) => [run.task_id, {
    task_id: run.task_id, candidate_sha: run.candidate, criteria: criteria.get(run.task_id) ?? [],
    evidence: (evidence.get(run.run_id) ?? []).map((row) => linkedOf(row, run.simulated === 1)),
  }]));
}

export const taskEvidenceView = (reader: SqlReader, taskId: string): TaskEvidenceView | undefined =>
  taskEvidenceViews(reader, [taskId]).get(taskId);

/** Состояние критериев для панели (D741): на решение о приёмке не влияет. */
export const readCriteriaState: CriteriaStatePort<SqlReader> = (reader, taskId): CriteriaState => {
  const run = lastRunOfCurrentAttempt(reader, taskId);
  const complete = run?.complete === 1;
  const passed = new Set(run === undefined || !complete || run.simulated === 1
    ? []
    : reader.all<{ id: string }>("SELECT criterion_id || ' ' || criterion_version AS id FROM check_result WHERE run_id = ? AND result = 'pass'", [run.run_id]).map((row) => row.id));
  return {
    runNo: run?.run_no ?? null, complete,
    criteria: mandatoryCriteria(reader, taskId).map(({ id, version }) => ({ criterionId: id, version, passed: passed.has(`${id} ${version}`) })),
  };
};


/** Пересмотр применимости меняет только действующие доказательства затронутых карточек. */
export function reviewEvidenceForContract(tx: Tx, campaign: string, ids: readonly string[], revision: string, now: number): boolean {
  const rows = tx.all<Record<string, string | number | null> & { id: string; rev: number }>(`SELECT e.* FROM evidence e
    JOIN task t ON t.id = e.task_id WHERE t.campaign_id = ? AND e.id IN (${LISTED})
    AND e.applicability IN ('current','reaffirmed') AND e.level <> 'claimed'`, [campaign, JSON.stringify(ids)]);
  const batch = rows.map(row => {
    const record = recordOf(row, false);
    return { record, facts: { base_sha: baselineCommit(record), candidate_sha: record.source_commit, changed_paths: [],
      contract_rev_id: revision, env_fingerprint: record.env_fingerprint, test_version: record.test_version } };
  });
  const marked = markNeedsReview(batch);
  if (!marked.ok) return false;
  const byId = new Map(rows.map(row => [row.id, row.rev]));
  for (const row of marked.value) tx.updateByRev({
    table: "evidence", key: { column: "id", value: row.id }, rev: byId.get(row.id)!,
    set: { applicability: row.applicability, applicability_reason: row.applicability_reason, updated_at: now },
  });
  return true;
}
