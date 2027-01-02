import { cleanCheckOutput } from "../../storage/check-output.ts";
// P7-14, выходы (2)–(4), (9), (10): `criteria.modify` и `check.run`. Порядок отказов — таблица исходов карточки. Запись
// критерия, решение по наблюдению и строки запуска делает хранилище проверки; его функции подаёт композиция
// (`application` соседние модули не импортирует). Значения клиента в наблюдение не входят.
import { z } from "zod";
import type { CheckObservation } from "../../ports/file-check.ts";
import { readMeta } from "../../storage/meta.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { ownerProven, type OperationContext, type OperationHandler } from "../registry.ts";
import { reject, rejectTemporary, type OperationErrorCode } from "./codes.ts";
import { loadTask, nonEmpty, parsePayload, readTask, type TaskRow } from "./shared.ts";

export interface CheckExpectation {
  readonly path: string;
  /** `command` — команда проекта (К4): `path` пуст, `value` — команда. */
  readonly kind: "exists" | "sha256" | "contains" | "command";
  readonly value: string | null;
}

export interface CheckCriterion {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly expect: CheckExpectation | null;
}

export interface CriterionCommand {
  readonly taskId: string;
  readonly change: { readonly op: "add"; readonly id: string; readonly text: string } | { readonly op: "edit"; readonly id: string; readonly text?: string };
  readonly actor: { readonly id: string; readonly attempt_id?: string };
  readonly taskAuthor: { readonly id: string };
  /** Только из проверенных фактов команды: не из тела и не из уровня субъекта. */
  readonly ownerProofVerified: boolean;
  readonly event: { readonly id: string; readonly originNodeId: string; readonly sourceTs: number; readonly receivedTs: number; readonly correlationId: string };
}

export interface CheckRunRecord {
  readonly runId: string;
  readonly taskId: string;
  readonly nodeId: string;
  readonly now: number;
  newId(): string;
  readonly attempt: { readonly id: string; readonly threadNodeId: string | null; readonly threadId: string };
  readonly observation: CheckObservation;
  readonly criteria: readonly CheckCriterion[];
  readonly requirementIds: readonly string[];
  readonly contractRevId: string | null;
  readonly configHash: string | null;
}

export interface CheckRunSummary {
  readonly runNo: number;
  readonly complete: boolean;
  readonly candidate: string | null;
  readonly items: readonly {
    readonly criterionId: string;
    readonly version: number;
    readonly path: string;
    readonly result: string;
    readonly reason: string | null;
    readonly sizeBytes: number | null;
    readonly sha256: string | null;
    readonly evidenceId: string | null;
  }[];
}

/** Хранилище проверки: функции над транзакцией команды. */
export interface CheckStorePort {
  mandatoryCriteria(reader: SqlReader, taskId: string): readonly CheckCriterion[];
  lastRunNo(reader: SqlReader, taskId: string): number;
  writeCriterion(tx: Tx, command: CriterionCommand): { readonly ok: true; readonly version: number } | { readonly ok: false; readonly code: string };
  writeExpectation(tx: Tx, expectation: CheckExpectation & { readonly criterionId: string; readonly version: number }, at: number, by: string): void;
  recordRun(tx: Tx, run: CheckRunRecord): CheckRunSummary;
}

const MAX_CONTAINS = 200;

/** Относительный путь без пустых сегментов, «.», «..», «\», NUL и завершающей косой черты. */
const checkPath = z.string().refine((path) =>
  !path.includes("\\") && !path.includes("\0") && path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."));
const Expect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("exists") }),
  z.strictObject({ kind: z.literal("sha256"), value: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ kind: z.literal("contains"), value: z.string().min(1).max(MAX_CONTAINS) }),
]);
/** Одна строка команды; предел тот же, что у host-метода. */
const commandText = z.string().max(2000).refine((text) => text.trim() !== "" && !/[\n\r\0]/.test(text));
const Check = z.union([z.strictObject({ path: checkPath, expect: Expect }), z.strictObject({ command: commandText })]);
const Modify = z.discriminatedUnion("change", [
  z.strictObject({ change: z.literal("add"), text: nonEmpty, check: Check }),
  z.strictObject({ change: z.literal("edit"), criterion_id: nonEmpty, text: nonEmpty.optional(), check: Check.optional() })
    .refine((body) => body.text !== undefined || body.check !== undefined, { path: ["check"] }),
]);

/** Строки 1–3: тело, `expected_rev`, задача в области и её ревизия. */
function target<S extends z.ZodType>(ctx: OperationContext, schema: S): { readonly body: z.output<S>; readonly task: TaskRow } {
  const body = parsePayload(schema, ctx);
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
  const task = loadTask(ctx);
  ctx.checkRev(task.rev);
  return { body, task };
}

function ownNodeOf(reader: SqlReader): string {
  const meta = readMeta(reader);
  // Идентичность создаёт старт; без неё приложение не собирается — это ошибка программы, а не отказ.
  if (!meta.ok || meta.value === null) throw new Error("checks: meta не читается.");
  return meta.value.nodeId;
}

/** Ревизия задачи растёт один раз на команду: два запуска с одной ревизией не проходят оба. */
function bumped(ctx: OperationContext, task: TaskRow): number {
  ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { updated_at: ctx.now } });
  return task.rev + 1;
}

/** Строки 4, 5: критерии правятся, только пока у задачи нет ни одной строки попытки. */
function editable(ctx: OperationContext, taskId: string, body: z.output<typeof Modify>): void {
  if (ctx.tx.get("SELECT 1 AS x FROM execution_attempt WHERE task_id = ? LIMIT 1", [taskId]) !== undefined) reject("criteria_locked");
  if (body.change === "edit" && ctx.tx.get("SELECT 1 AS x FROM criterion WHERE id = ? AND task_id = ?", [body.criterion_id, taskId]) === undefined) {
    reject("criterion_not_found", { id: body.criterion_id });
  }
}

const REFUSALS: Readonly<Record<string, OperationErrorCode>> = {
  separation_violation: "separation_violation", criterion_not_found: "criterion_not_found", invalid_criterion: "invalid_payload",
};

/** Ожидание прежней версии: правка без `check` его наследует. */
const inherited = (reader: SqlReader, criterionId: string): CheckExpectation | undefined =>
  reader.get<CheckExpectation>(
    `SELECT path, kind, value FROM (
       SELECT criterion_version AS version, path, expect_kind AS kind, expect_value AS value FROM criterion_check WHERE criterion_id = ?
       UNION ALL SELECT criterion_version, '', 'command', command FROM criterion_command WHERE criterion_id = ?
     ) ORDER BY version DESC LIMIT 1`, [criterionId, criterionId],
  );

type ModifyBody = z.output<typeof Modify>;

const changeOf = (body: ModifyBody, id: string): CriterionCommand["change"] =>
  body.change === "add" ? { op: "add", id, text: body.text } : { op: "edit", id, ...(body.text === undefined ? {} : { text: body.text }) };

/** Ожидание новой версии: из тела команды либо унаследованное. */
function expectationOf(check: ModifyBody["check"], before: CheckExpectation | undefined): CheckExpectation | undefined {
  if (check === undefined) return before;
  if ("command" in check) return { path: "", kind: "command", value: check.command };
  return { path: check.path, kind: check.expect.kind, value: "value" in check.expect ? check.expect.value : null };
}

function versionOf(written: ReturnType<CheckStorePort["writeCriterion"]>): number {
  if (written.ok) return written.version;
  const code = REFUSALS[written.code];
  // Повреждённый снимок критериев либо конфликт идентификатора — не доменный отказ команды.
  if (code === undefined) throw new Error(`criteria.modify: ${written.code}`);
  return reject(code);
}

export function criteriaModify({ store }: { readonly store: CheckStorePort }): OperationHandler {
  return (ctx) => {
    const { body, task } = target(ctx, Modify);
    editable(ctx, task.id, body);
    const id = body.change === "add" ? ctx.newId() : body.criterion_id;
    const before = body.change === "add" ? undefined : inherited(ctx.tx, id);
    const version = versionOf(store.writeCriterion(ctx.tx, {
      taskId: task.id, change: changeOf(body, id),
      actor: { id: ctx.actor.id, ...(ctx.attemptId === undefined ? {} : { attempt_id: ctx.attemptId }) },
      taskAuthor: { id: task.created_by },
      ownerProofVerified: ownerProven(ctx),
      event: { id: ctx.newId(), originNodeId: ownNodeOf(ctx.tx), sourceTs: ctx.now, receivedTs: ctx.now, correlationId: ctx.envelope.correlation_id },
    }));
    const check = expectationOf(body.check, before);
    if (check !== undefined) store.writeExpectation(ctx.tx, { criterionId: id, version, ...check }, ctx.now, ctx.actor.id);
    const rev = bumped(ctx, task);
    return {
      entityRefs: [{ type: "task", id: task.id, rev }, { type: "criterion", id, rev: version }], newRev: rev,
      payload: { change: body.change, criterion_id: id, version },
    };
  };
}

interface Attempt {
  readonly id: string;
  readonly host_id: string | null;
  readonly thread_node_id: string | null;
  readonly thread_id: string;
  readonly config_hash: string | null;
}

/** Всё, что строка 6 доказала чтением базы. */
export interface CheckTarget {
  readonly attempt: Attempt;
  readonly criteria: readonly CheckCriterion[];
  readonly requirementIds: readonly string[];
  readonly contractRevId: string | null;
}

const attemptOf = (reader: SqlReader, task: TaskRow): Attempt | undefined =>
  reader.get<Attempt>(
    `SELECT a.id, a.host_id, a.thread_node_id, a.thread_id, c.config_hash FROM execution_attempt a
       LEFT JOIN effective_agent_config c ON c.id = a.effective_config_id AND c.attempt_id = a.id
      WHERE a.id = ? AND a.task_id = ? AND a.thread_id IS NOT NULL`, [task.current_attempt_id, task.id],
  );

/** Строка 6 таблицы исходов — в этом порядке. */
export function checkTarget(reader: SqlReader, store: Pick<CheckStorePort, "mandatoryCriteria">, task: TaskRow): CheckTarget {
  if (task.phase !== "review") reject("task_not_in_review");
  const criteria = store.mandatoryCriteria(reader, task.id);
  if (criteria.length === 0 || criteria.some((criterion) => criterion.expect === null)) reject("criteria_missing");
  const attempt = attemptOf(reader, task) ?? reject("attempt_missing");
  const requirementIds = reader.all<{ id: string }>("SELECT id FROM requirement WHERE campaign_id = ? AND status = 'active' ORDER BY id", [task.campaign_id]).map((row) => row.id);
  if (requirementIds.length === 0) reject("requirement_missing");
  const contractRevId = reader.get<{ contract_rev_id: string | null }>("SELECT contract_rev_id FROM campaign WHERE id = ?", [task.campaign_id])?.contract_rev_id ?? null;
  return { attempt, criteria, requirementIds, contractRevId };
}

const readKey = ({ criterionId, version, path }: { criterionId: string; version: number; path: string }): string => JSON.stringify([criterionId, version, path]);

/** Чтение спрошено у того же host и того же корня, что назвало окружение. */
const sameWorkspace = ({ environment, criteria }: CheckObservation): boolean =>
  criteria.every(({ read }) => read === null || (read.hostId === environment?.hostId && read.rootPath === environment.path));

/** Строка 7: ключи наблюдения равны строкам базы и команде. */
function prepared(observation: CheckObservation, commandId: string, { attempt, criteria }: Pick<CheckTarget, "attempt" | "criteria">, lastRunNo: number): boolean {
  const expected = criteria.map((c) => readKey({ criterionId: c.id, version: c.version, path: c.expect?.path ?? "" })).sort();
  const seen = observation.criteria.map(readKey).sort();
  const same = observation.commandId === commandId && observation.attemptId === attempt.id && observation.threadId === attempt.thread_id
    && observation.attemptHostId === (attempt.host_id ?? "") && observation.lastRunNo === lastRunNo;
  return same && JSON.stringify(seen) === JSON.stringify(expected) && sameWorkspace(observation);
}

/**
 * Свежее наблюдение команды приёмки (P7-06): то же сравнение ключей со строками базы, что перед `check.run`. Не сошлось
 * либо наблюдения нет — его нет.
 */
export function preparedObservation(
  reader: SqlReader, store: Pick<CheckStorePort, "mandatoryCriteria" | "lastRunNo">, observation: CheckObservation | undefined,
  commandId: string, taskId: string,
): CheckObservation | undefined {
  const task = readTask(reader, taskId);
  const attempt = task && attemptOf(reader, task);
  if (observation === undefined || attempt === undefined) return undefined;
  const target = { attempt, criteria: store.mandatoryCriteria(reader, taskId) };
  return prepared(observation, commandId, target, store.lastRunNo(reader, taskId)) ? observation : undefined;
}

export interface CheckRunDeps {
  readonly store: CheckStorePort;
  /** Ячейка наблюдения этой команды; ставит адаптер на время своего `execute`. */
  readonly observation: () => CheckObservation | undefined;
}

export function checkRun({ store, observation }: CheckRunDeps): OperationHandler {
  return (ctx) => {
    const { task } = target(ctx, z.strictObject({}));
    const proven = checkTarget(ctx.tx, store, task);
    const seen = observation();
    if (seen === undefined || !prepared(seen, ctx.envelope.command_id, proven, store.lastRunNo(ctx.tx, task.id))) return rejectTemporary("check_not_prepared");
    const runId = ctx.newId();
    const run = store.recordRun(ctx.tx, {
      runId, taskId: task.id, nodeId: ownNodeOf(ctx.tx), now: ctx.now, newId: ctx.newId,
      attempt: { id: proven.attempt.id, threadNodeId: proven.attempt.thread_node_id, threadId: proven.attempt.thread_id },
      observation: seen, criteria: proven.criteria, requirementIds: proven.requirementIds, contractRevId: proven.contractRevId,
      configHash: proven.attempt.config_hash,
    });
    const rev = bumped(ctx, task);
    cleanerOf(ctx.tx)?.literal(seen.keptCopy?.sha);
    const previousFailures = seen.previousFailures?.filter(item => {
      cleanerOf(ctx.tx)?.literal(item.base);
      const names = [item.command, item.tool, ...item.old, ...item.fresh];
      return names.every(name => cleanCheckOutput(ctx.tx, name) === name);
    }) ?? [];
    return {
      entityRefs: [{ type: "task", id: task.id, rev }, { type: "check_run", id: runId, rev: 1 }], newRev: rev,
      // Содержимого файлов здесь нет: только путь, отпечаток и размер.
      payload: {
        run_id: runId, run_no: run.runNo, complete: run.complete, candidate: run.candidate,
        // Только у карточки заявки: коммит, на котором шли команды.
        ...(seen.copy === undefined ? {} : { commit: seen.copy.commit }),
        ...(previousFailures.length ? { previous_failures: previousFailures } : {}),
        ...(seen.keptCopy === undefined ? {} : { kept_copy: seen.keptCopy }),
        criteria: run.items.map((item) => ({
          criterion_id: item.criterionId, version: item.version, path: item.path, result: item.result, reason: item.reason,
          size_bytes: item.sizeBytes, sha256: item.sha256, evidence_id: item.evidenceId,
        })),
      },
    };
  };
}

/**
 * Цель `check.run` для предварительного допуска (строки 1–6): только чтение, до первого чтения хоста. Бросает тот же отказ,
 * что и обработчик; решает всё равно `execute`.
 */
export const checkRunGoal = (store: Pick<CheckStorePort, "mandatoryCriteria">) =>
  (ctx: OperationContext): void => {
    const { task } = target(ctx, z.strictObject({}));
    checkTarget(ctx.tx, store, task);
  };

export const CHECK_RUN_ERRORS = [
  "scope_required", "scope_mismatch", "invalid_payload", "task_not_found", "task_not_in_review", "criteria_missing", "attempt_missing",
  "requirement_missing", "check_not_prepared",
] as const satisfies readonly OperationErrorCode[];

export const CRITERIA_MODIFY_ERRORS = [
  "scope_required", "scope_mismatch", "invalid_payload", "task_not_found", "criteria_locked", "criterion_not_found", "separation_violation",
] as const satisfies readonly OperationErrorCode[];
