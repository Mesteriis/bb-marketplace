import { createCardCheckBaseline } from "./check-card-baseline.ts";
import { readRun, readVersion } from "../../core/orchestration/pipeline/store.ts";
import { damagedChange } from "../../core/storage/applied-pipeline-change.ts";
// P7-14, выходы (5), (6): наблюдение хоста — до команды проверки и (P7-06b) до `task.accept`. Порядок: предварительный допуск → строки базы → чтения
// хоста → ячейка на время своего `execute`. Без допуска чтений хоста нет. Ячейка ставится и снимается без ожиданий между
// этим и исполнением. Из тела команды берётся только задача; значения клиента в наблюдение не входят.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { admit, type AdmissionDeps, type AdmissionRule } from "../../core/application/admission.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import { operationError } from "../../core/application/errors.ts";
import type { Application, OwnerProofDeps } from "../../core/application/execute.ts";
import type { CheckStorePort } from "../../core/application/ops/checks.ts";
import type { PermissionGuard } from "../../core/application/permissions/guard.ts";
import type { Result } from "../../core/application/result.ts";
import type { SubjectBoundary } from "../../core/application/transports/actor-resolution.ts";
import { type CardCopy, type CheckObservation, type CommandRun, type FileAnswer, type ObservedCriterion, type ObservedEnvironment, type ObservedVersions, UNKNOWN_HOST_VERSION } from "../../core/ports/file-check.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { commandHost, runSteady, type CommandHost } from "./check-commands.ts";
import { createHostReader, type HostRead } from "./host-read.ts";
import { refused } from "./panel.ts";
import { rememberedEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";

const READ_TIMEOUT_MS = 10_000;

/** Что участок берёт из контекста фазы `transports`. */
export interface CheckPrepareContext {
  /** `hosts` — host-вход плагина: им запускаются команды проверки (К4). */
  readonly bb: { readonly sdk: BbPluginApi["sdk"]; readonly hosts?: BbPluginApi["hosts"] };
  readonly application: Application;
  readonly storage: { readonly uow: Pick<UnitOfWork, "read" | "run"> };
  readonly permissions: Pick<PermissionGuard, "forExecute">;
  readonly clock: { now(): number };
  /** Без границы и проверки доказательства допуска нет — и чтений хоста тоже. */
  readonly boundary?: SubjectBoundary;
  readonly ownerProof?: OwnerProofDeps;
}

export interface CheckPrepareOptions {
  /** Условия цели `check.run` — те же, что у обработчика. */
  readonly goal: AdmissionRule["goal"];
  /** Условия цели `task.accept`; без них перед приёмкой хост не читается. */
  readonly acceptGoal?: AdmissionRule["goal"];
  readonly store: Pick<CheckStorePort, "mandatoryCriteria" | "lastRunNo">;
  /** Версия SDK, с которой собран плагин (D925): на ходу её не отдаёт никто. */
  readonly sdkVersion: string;
  /** Двойник хоста помечает своё наблюдение; живой адаптер — `false`. */
  readonly simulated?: boolean;
  readonly timeoutMs?: number;
}

/** Строки базы, по которым читается хост. */
interface Plan {
  readonly commandId: string;
  readonly attemptId: string;
  readonly threadId: string;
  readonly attemptHostId: string;
  readonly lastRunNo: number;
  /** `command` — у критерия-команды; его `path` пуст. */
  readonly criteria: readonly { readonly id: string; readonly version: number; readonly path: string; readonly command: string | null }[];
  /** Только у карточки заявки. */
  readonly card?: CardCopies;
  readonly taskId: string;
}

/** Вершина карточки и треды, в чьих копиях она может лежать: автора, затем его проверяющих работ. */
interface CardCopies {
  readonly campaignId: string;
  readonly head: string | null;
  readonly threads: readonly string[];
  readonly interrupted: boolean;
  readonly measured: boolean;
  readonly authors: readonly string[];
}

const REVIEWERS = "SELECT a.thread_id FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
  "JOIN execution_attempt a ON a.id = t.current_attempt_id AND a.task_id = t.id " +
  "WHERE c.kind = 'verify' AND c.subject_task_id = ? AND a.thread_id IS NOT NULL ORDER BY c.round DESC, c.no DESC";

function cardCopies(reader: SqlReader, taskId: string, author: string): CardCopies | undefined {
  const card = reader.get<{ campaign_id: string; stage_key: string; head: string | null }>("SELECT campaign_id, stage_key, head_commit AS head FROM pipeline_card WHERE task_id = ?", [taskId]);
  if (card === undefined) return undefined;
  const reviewers = reader.all<{ thread_id: string }>(REVIEWERS, [taskId]).map((row) => row.thread_id);
  const interrupted = reader.get(`SELECT 1 FROM pipeline_check p JOIN pipeline_card c ON c.task_id = p.task_id AND c.round = p.round
    WHERE p.task_id = ? AND p.commit_sha = c.head_commit AND p.outcome IS NULL AND p.rev > 1 LIMIT 1`, [taskId]) !== undefined;
  const run = readRun(reader, card.campaign_id);
  const stage = run?.version == null ? undefined
    : readVersion(reader, run.pipeline_id, run.version)?.stages.find(({ key }) => key === card.stage_key);
  const measured = stage !== undefined && stage.kind !== "owner" && stage.verify.some(({ kind }) => kind === "quality");
  const authors = run ? reader.all<{ thread_id: string }>(
    "SELECT thread_id FROM execution_attempt WHERE task_id = ? AND thread_id IS NOT NULL ORDER BY attempt_no", [taskId],
  ).map(row => row.thread_id) : [];
  return { campaignId: card.campaign_id, head: card.head, threads: [author, ...reviewers], interrupted, measured, authors };
}

interface Command {
  readonly name?: unknown;
  readonly command_id?: unknown;
  readonly scope?: { readonly task?: unknown };
}

function planOf(reader: SqlReader, store: CheckPrepareOptions["store"], taskId: string, commandId: string): Plan | undefined {
  const attempt = reader.get<{ id: string; thread_id: string | null; host_id: string | null }>(
    "SELECT a.id, a.thread_id, a.host_id FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id AND a.task_id = t.id WHERE t.id = ?", [taskId],
  );
  if (attempt === undefined || attempt.thread_id === null) return undefined;
  const card = cardCopies(reader, taskId, attempt.thread_id);
  return {
    ...(card === undefined ? {} : { card }),
    taskId, commandId, attemptId: attempt.id, threadId: attempt.thread_id, attemptHostId: attempt.host_id ?? "", lastRunNo: store.lastRunNo(reader, taskId),
    criteria: store.mandatoryCriteria(reader, taskId).map(({ id, version, expect }) =>
      ({ id, version, path: expect?.path ?? "", command: expect?.kind === "command" ? expect.value : null })),
  };
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

/** Где искать рабочую копию треда. */
interface Place {
  readonly read: HostRead;
  readonly sdk: BbPluginApi["sdk"];
  /** Окружение, в котором тред видели живым: удалённый тред своего окружения уже не называет. */
  readonly remembered: (threadId: string) => string | undefined;
}

/** Окружение треда с рабочей копией; любого звена нет либо чтение не удалось — `null`. */
async function environmentOf({ read, sdk, remembered }: Place, threadId: string): Promise<ObservedEnvironment | null> {
  const thread = await read(undefined, (signal) => sdk.threads.get({ threadId, signal }));
  const environmentId = (thread.ok ? text(thread.value.environmentId) : null) ?? remembered(threadId);
  if (environmentId === undefined) return null;
  const found = await read(undefined, (signal) => sdk.environments.get({ environmentId, signal }));
  if (!found.ok) return null;
  const hostId = text(found.value.hostId);
  const path = text(found.value.path);
  return hostId === null || path === null ? null : { environmentId, hostId, path };
}

const missingCode = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "ENOENT";

type HostFile = Awaited<ReturnType<BbPluginApi["sdk"]["files"]["read"]>>;

/** Отпечаток и размер хоста — от этого содержимого. Чего хост не дал, то здесь не проверяется: это `read_failed`. */
function consistent({ content, contentEncoding, sha256, sizeBytes }: HostFile): boolean {
  if (contentEncoding !== "utf8" && contentEncoding !== "base64") return false;
  const bytes = Buffer.from(content, contentEncoding);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return (sha256 === undefined || sha256 === digest) && (sizeBytes === undefined || sizeBytes === bytes.length);
}

const contentOf = (file: HostFile): FileAnswer => ({
  kind: "content", path: file.path, content: file.content, contentEncoding: file.contentEncoding, sha256: file.sha256 ?? "",
  sizeBytes: file.sizeBytes ?? -1,
});

/** Одно чтение с диска, без `ref`. Только `ENOENT` значит «файла нет»; всё остальное — содержимое неизвестно. */
async function answerOf(read: HostRead, sdk: BbPluginApi["sdk"], hostId: string, rootPath: string, path: string): Promise<FileAnswer> {
  const done = await read(undefined, async (signal): Promise<FileAnswer> => {
    try {
      const file = await sdk.files.read({ hostId, rootPath, path: `${rootPath.replace(/\/+$/, "")}/${path}`, signal });
      return consistent(file) ? contentOf(file) : { kind: "inconsistent" };
    } catch (error) {
      if (missingCode(error)) return { kind: "missing" };
      throw error;
    }
  });
  return done.ok ? done.value : { kind: "failed" };
}

/** Рабочая копия на месте: хост ответил, что каталог есть. Нет ответа — не на месте. */
async function presentOn(read: HostRead, sdk: BbPluginApi["sdk"], { hostId, path }: ObservedEnvironment): Promise<boolean> {
  const done = await read(undefined, (signal) => sdk.hosts.pathsExist({ hostId, paths: [path], signal }));
  return done.ok && done.value.existence[path] === true;
}

interface Read {
  /** `null` — рабочей копии нет либо она недоступна. */
  readonly environment: ObservedEnvironment | null;
  readonly criteria: ObservedCriterion[];
}

const unread = (plan: Plan): ObservedCriterion[] => plan.criteria.map(({ id, version, path }) => ({ criterionId: id, version, path, read: null }));

/**
 * По одному чтению на уникальный путь; на чужом host и без рабочей копии не читается ничего. Не прочитан хотя бы один файл —
 * сначала спрашивается, на месте ли копия: `file_missing` и `read_failed` говорят только о файле в существующей копии.
 */
async function readCriteria(read: HostRead, sdk: BbPluginApi["sdk"], plan: Plan, environment: ObservedEnvironment | null): Promise<Read> {
  if (environment === null || environment.hostId !== plan.attemptHostId) return { environment, criteria: unread(plan) };
  const { hostId, path: rootPath } = environment;
  const answers = new Map<string, FileAnswer>();
  // Пустой путь — критерий без ожидания: читать нечего (`check.run` такую задачу не принимает, приёмка — по качеству).
  for (const path of new Set(plan.criteria.map((criterion) => criterion.path).filter((path) => path !== ""))) {
    answers.set(path, await answerOf(read, sdk, hostId, rootPath, path));
  }
  const unclear = [...answers.values()].some((answer) => answer.kind === "missing" || answer.kind === "failed");
  if (unclear && !(await presentOn(read, sdk, environment))) return { environment: null, criteria: unread(plan) };
  return {
    environment,
    criteria: plan.criteria.map(({ id, version, path }) => ({
      criterionId: id, version, path, read: path === "" ? null : { hostId, rootPath, answer: answers.get(path)! },
    })),
  };
}

/**
 * Команды идут по очереди в рабочей копии на host попытки, затем читается её состояние. Приёмка (`run` нет) команд не
 * запускает: ей нужно только состояние, чтобы увидеть, что копия после проверки не менялась.
 */
async function commandsOf(host: CommandHost, plan: Plan, environment: ObservedEnvironment | null, run: boolean, head: string | null | undefined) {
  const wanted = plan.criteria.filter((criterion) => criterion.command !== null);
  const runs = new Map<string, CommandRun | null>(wanted.map((criterion) => [criterion.id, null]));
  if (wanted.length === 0 || environment === null || environment.hostId !== plan.attemptHostId) return { runs, workspace: null, restoration: null };
  const { hostId, path } = environment;
  const guard = run && head != null && plan.card?.measured === true;
  const before = guard ? await host.state(hostId, path) : null;
  if (guard && before === null) return undefined;
  let changed = guard && !before?.startsWith("git:" + head + ":");
  let unread = false;
  const checkedHost = !guard ? host : { run: async (...args: Parameters<CommandHost["run"]>) => {
    const result = await host.run(...args);
    const after = await host.state(hostId, path);
    if (after === null) unread = true;
    else if (after !== before) changed = true;
    return changed || unread ? { ...result, exitCode: null } : result;
  } };
  if (!changed && run && head != null && plan.card?.interrupted) {
    const retried = await host.retry(hostId, path, head, wanted.map(({ command }) => command!), plan.attemptId, guard);
    if (retried === null) return undefined;
    for (const [i, { id }] of wanted.entries()) runs.set(id, retried[i]!);
  } else if (!changed && run) {
    const attemptId = plan.card === undefined ? undefined : plan.attemptId;
    for (const { id, command } of wanted) {
      runs.set(id, plan.card === undefined ? await host.run(hostId, path, command!) : await runSteady(checkedHost, hostId, path, command!, attemptId));
      if (changed || unread) break;
    }
  }
  const restoration = run && head != null ? await host.restore(hostId, path, head) : null;
  const workspace = await host.state(hostId, path);
  if (guard && (changed || (workspace !== null && workspace !== before) || (restoration?.restored && restoration.kept !== undefined))) {
    return { runs, workspace, restoration, changed: true };
  }
  if (unread || restoration?.restored === false || (restoration !== null && !workspace?.startsWith("git:" + head + ":"))) return undefined;
  return { runs, workspace, restoration };
}

interface Chosen extends CardCopy {
  readonly environment: ObservedEnvironment | null;
}

/** Копия на host попытки, чей HEAD — вершина карточки и где отслеживаемое не тронуто. */
async function chosenCopy(place: Place, host: CommandHost, hostId: string, { head, threads }: CardCopies, recovering: boolean): Promise<Chosen> {
  let changed = false;
  for (const threadId of head === null ? [] : threads) {
    const environment = await environmentOf(place, threadId);
    if (environment?.hostId !== hostId) continue;
    const at = await host.head(hostId, environment.path);
    if (at?.head !== head) continue;
    if (!at.changed || recovering) return { environment, commit: head, refusal: null };
    changed = true;
  }
  return { environment: null, commit: null, refusal: changed ? "copy_changed" : "copy_missing" };
}

async function versionsOf(read: HostRead, sdk: BbPluginApi["sdk"], sdkVersion: string, hostId: string): Promise<ObservedVersions> {
  const bb = await read(undefined, (signal) => sdk.system.version({ signal }));
  const host = await read(undefined, (signal) => sdk.hosts.get({ hostId, signal }));
  return {
    bb_version: bb.ok ? text(bb.value.currentVersion) : null, sdk_version: text(sdkVersion),
    // BB определяет ОС один раз при старте и может её не назвать: это справка, а не повод остановить карточку навсегда.
    host_version: host.ok ? text(host.value.os?.version) ?? UNKNOWN_HOST_VERSION : null,
  };
}

const ABANDONED = refused(operationError("check_not_prepared", {}, { retryable: true }));

export function createCheckPrepare(options: CheckPrepareOptions) {
  const baseline = createCardCheckBaseline();
  const read = createHostReader({ defaultTimeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS });
  let current: CheckPrepareContext | undefined;
  let cell: CheckObservation | undefined;
  /** Наблюдения, которые идут: повтор той же команды ждёт их, а не запускает команды проекта второй раз. */
  const running = new Map<string, Promise<CheckObservation | undefined>>();
  /** Команды с наблюдением: правило предварительного допуска — своё у каждой. */
  const rules = new Map<unknown, AdmissionRule>([["check.run", { name: "check.run", action: "check.run", goal: options.goal }]]);
  if (options.acceptGoal !== undefined) rules.set("task.accept", { name: "task.accept", action: "acceptance.record", goal: options.acceptGoal });

  async function observe({ bb: { sdk, hosts }, clock, storage }: CheckPrepareContext, plan: Plan, run: boolean, stopped: () => boolean): Promise<CheckObservation | undefined> {
    const place: Place = { read, sdk, remembered: (threadId) => storage.uow.read((reader) => rememberedEnvironment(reader, threadId)) };
    const startedAt = clock.now();
    const host = commandHost(hosts);
    // Копию выбирают только ради команд: без них файлы читаются, как прежде, из копии автора.
    const commands = plan.criteria.some((criterion) => criterion.command !== null);
    const chosen = plan.card === undefined || !commands ? undefined
      : await chosenCopy(place, host, plan.attemptHostId, plan.card, run && plan.card.interrupted);
    const found = chosen === undefined ? await environmentOf(place, plan.threadId) : chosen.environment;
    // Команды раньше файлов: сборка может создать то, что проверяют файловые критерии.
    const runId = plan.card?.campaignId;
    if (runId !== undefined && storage.uow.read(reader => damagedChange(reader, runId))) return undefined;
    const observed = await commandsOf(host, plan, found, run, chosen?.commit);
    if (observed === undefined) return undefined;
    const { runs, workspace, restoration, changed } = observed;
    const keptCopy = restoration?.restored ? restoration.kept : undefined;
    const wanted = plan.card;
    if (stopped()) return undefined;
    const previousFailures = !run || changed || options.simulated || !wanted?.authors.length || !found || !chosen?.commit
      ? [] : await baseline({
        storage: storage.uow, now: () => clock.now(), taskId: plan.taskId, campaignId: wanted.campaignId, host, copy: found, head: chosen.commit, runs, stopped,
        async *sources() {
          for (const author of wanted.authors) {
            const source = await environmentOf(place, author);
            if (source !== null) yield source;
          }
        },
      });
    const after = previousFailures.length > 0 && found ? await host.state(found.hostId, found.path) : workspace;
    if (previousFailures.length && after === null) return undefined;
    const copyChanged = changed || after !== workspace;
    const files = await readCriteria(read, sdk, plan, found);
    const { environment } = files;
    const criteria = files.criteria.map((one) => (runs.has(one.criterionId) ? { ...one, read: null, run: runs.get(one.criterionId)! } : one));
    const versions = await versionsOf(read, sdk, options.sdkVersion, found?.hostId ?? plan.attemptHostId);
    const { commandId, attemptId, threadId, attemptHostId, lastRunNo } = plan;
    return {
      commandId, attemptId, threadId, attemptHostId, lastRunNo, environment, criteria, versions, ...(runs.size === 0 ? {} : { workspace }),
      ...(chosen === undefined ? {} : { copy: copyChanged ? { commit: null, refusal: "copy_changed" } : { commit: chosen.commit, refusal: chosen.refusal } }),
      ...(copyChanged || !previousFailures.length ? {} : { previousFailures }),
      ...(keptCopy === undefined ? {} : { keptCopy }),
      simulated: options.simulated ?? false, startedAt, finishedAt: clock.now(),
    };
  }

  /** Наблюдение для допущенной команды; отказ и повтор — без чтений хоста. */
  async function prepare(ctx: CheckPrepareContext, rule: AdmissionRule, raw: unknown, evidence: ChannelEvidence, stopped: () => boolean): Promise<CheckObservation | undefined> {
    const { boundary, ownerProof } = ctx;
    if (boundary === undefined) return undefined;
    const deps: AdmissionDeps = { read: (fn) => ctx.storage.uow.read(fn), boundary, ownerProof, guard: ctx.permissions.forExecute, now: () => ctx.clock.now() };
    if (!admit(deps, rule, raw, evidence)) return undefined;
    // Допуск прошёл: конверт разобран, задача названа и доказана.
    const command = raw as Command;
    const plan = ctx.storage.uow.read((reader) => planOf(reader, options.store, command.scope!.task as string, command.command_id as string));
    if (plan === undefined) return undefined;
    const key = [rule.name, command.command_id, command.scope!.task].join("\0");
    const pending = running.get(key) ?? observe(ctx, plan, rule.name === "check.run", stopped).finally(() => running.delete(key));
    running.set(key, pending);
    return pending;
  }

  return {
    observation: (): CheckObservation | undefined => cell,
    transports: (ctx: CheckPrepareContext): void => {
      current = ctx;
    },
    /** Команда транспорта: у `check.run` и `task.accept` — с наблюдением, у прочих — как есть. */
    execute: async (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean = () => false, bb?: CheckPrepareContext["bb"]): Promise<Result> => {
      if (current === undefined) throw new Error("check_prepare_not_started");
      const ctx = bb === undefined ? current : { ...current, bb };
      const rule = rules.get((raw as Command | null)?.name);
      const seen = rule === undefined ? undefined : await prepare(ctx, rule, raw, evidence, cancelled);
      // Чтения хоста долгие: ушедший вызывающий и выгруженный плагин записи не получают.
      if (cancelled()) return ABANDONED;
      cell = seen;
      try {
        return ctx.application.execute(raw, evidence);
      } finally {
        cell = undefined;
      }
    },
  };
}
