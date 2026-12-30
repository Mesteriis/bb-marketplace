import { activeRequestBinding, introductionBindingId, introductionBindingLost, readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
// P3D-10: ручная выдача одной попытки — условия допуска в порядке таблицы карточки (строки 3а–18), затем записи одной
// транзакцией вызывающего. Первая подходящая строка побеждает; до первой записи всё решено, поэтому отказ следов не
// оставляет. Значения решения — из этой же транзакции; наблюдения хоста — из ячейки, поставленной до команды.
// T1529: строки 3а–16 и закрепление — те же функции, что у чтения допуска (`launchRefusal`).
import { AgentProfileRevisionSchema, type AgentProfileRevision } from "../../organization/revision.ts";
import { occupiedPlaces } from "../../storage/pipeline-seats.ts";
export { occupiedPlaces, seatHolders } from "../../storage/pipeline-seats.ts";
import { OCCUPIED_ATTEMPT_STATES, type LaunchObservations } from "../../ports/launch.ts";
import type { StageBriefPort } from "../../ports/stage-brief.ts";
import { allowsExecutor } from "../../domain/executor-providers.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { executorBlocked, type ExecutorPin } from "../assignment/executor-identity.ts";
import { returnedStopping } from "../stop/address.ts";
import { stopConfirmed } from "../stop/refusals.ts";
import { isFrozen } from "../stop/freeze.ts";
import { launchConfig, type LaunchRights } from "./launch-config.ts";
import { writeLaunch, type Admitted, type Entry, type LaunchCommand, type LaunchContext, type Launched, type PriorAttempt } from "./launch-records.ts";

export type { LaunchCommand, LaunchContext };

/** Настройки пуска: читаются в транзакции пуска (P3B-15). */
export interface LaunchSettings {
  concurrentAttempts(reader: SqlReader): number;
  /** Предел проверяющих работ конвейера: они считаются отдельно от исполнителей. */
  concurrentReviews(reader: SqlReader): number;
  permissionMode(reader: SqlReader): string;
  allowedProjects(reader: SqlReader): readonly string[];
  attestedProviders(reader: SqlReader): readonly string[];
}

export interface LaunchDeps {
  readonly settings: LaunchSettings;
  /** Общий предикат локального допуска (P31-05b) с идентичностью текущего старта. */
  readonly nodeAdmitted: (reader: SqlReader) => boolean;
  /** Есть ли запись режима среды этого host от текущего запуска (P3C-10). */
  readonly environmentRecorded: (reader: SqlReader, hostId: string) => boolean;
  /** Ячейка наблюдений этой команды. */
  readonly observations: () => LaunchObservations | undefined;
  /** Что стадия и поручение проверки добавляют к поручению (К5, T1575); без источника — ничего. */
  readonly stage?: StageBriefPort<Tx>;
  /** Проверка журнала при этом старте. */
  readonly journal: () => "ok" | "down" | null;
  /** Режим запуска «только чтение»: выдача диспетчера закрыта. */
  readonly readOnly: () => boolean;
  /** Сверка этого запуска пройдена: до неё неизвестно, что уже пущено (D893). */
  readonly reconciled: () => boolean;
  /** Закрепление постоянного исполнителя за созданной попыткой (P3D-11): без него новая попытка не создаётся. */
  readonly pinExecutor: ExecutorPin;
  /** Права исполнителя для снимка и поручения (P6A-12). */
  readonly rights: LaunchRights;
}

type Params = Readonly<Record<string, string | number | boolean>>;

/** Что нужно строкам 3а–16 и закреплению: без наблюдений host, записи среды и прав. */
export type GateDeps = Pick<LaunchDeps, "settings" | "nodeAdmitted" | "journal" | "readOnly" | "reconciled" | "pinExecutor">;

export interface GateContext {
  readonly tx: SqlReader;
  readonly nodeId: string;
}

export type LaunchOutcome =
  | ({ readonly ok: true } & Launched)
  | { readonly ok: false; readonly code: string; readonly params: Params; readonly temporary: boolean };

/** Что чтение допуска называет сверх кода — только для показа (T1569). */
export interface Named {
  /** Провайдер и профиль назначенной ревизии; есть у `executor_not_attested`. */
  readonly provider?: string;
  readonly profileId?: string;
}

class Refused extends Error {
  constructor(readonly code: string, readonly params: Params = {}, readonly temporary = false, readonly named: Named = {}) {
    super(code);
  }
}

function refuse(code: string, params?: Params): never {
  throw new Refused(code, params);
}

interface TaskFacts {
  readonly id: string;
  readonly campaign_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly phase: string;
  readonly availability: string;
  readonly block_reason: string | null;
  readonly current_assignment_id: string | null;
  readonly current_attempt_id: string | null;
  readonly rev: number;
}

type AssignmentFacts = Admitted["assignment"] & {
  readonly task_id: string;
  readonly assignee_node_id: string;
  readonly assignee_host_id: string | null;
};

/** Отказ по состоянию этого запуска: временный, за `command_id` не сохраняется (D910). */
function notNow(code: string): never {
  throw new Refused(code, {}, true);
}

/** Строки 3а–3в: состояние этого запуска. */
function startGates(deps: GateDeps): void {
  if (deps.journal() === "down") notNow("journal_down");
  if (deps.readOnly()) notNow("threads_read_missing");
  if (!deps.reconciled()) notNow("not_ready");
}

const CLOSED_CAMPAIGN: Readonly<Record<string, string>> = { paused: "campaign_paused", completed: "campaign_completed", cancelled: "campaign_completed" };

/** Строка 4; отдаёт ревизию контракта кампании. */
function openCampaign(reader: SqlReader, task: TaskFacts): string | null {
  const campaign = reader.get<{ state: string; contract_rev_id: string | null }>("SELECT state, contract_rev_id FROM campaign WHERE id = ?", [task.campaign_id]);
  if (campaign === undefined) refuse("campaign_not_found");
  if (campaign.state !== "active") refuse(CLOSED_CAMPAIGN[campaign.state] ?? "campaign_state_invalid");
  return campaign.contract_rev_id;
}

/** Строка 5. */
function notPaused(task: TaskFacts): void {
  if (task.availability !== "paused") return;
  refuse(task.block_reason === "paused_by_owner" ? "paused_by_owner" : "paused_unverified");
}

interface Current {
  readonly attempt: PriorAttempt | undefined;
  /** Состояние записи запуска стороны исполнителя. */
  readonly dispatch: string | undefined;
}

function currentAttempt(reader: SqlReader, task: TaskFacts): Current {
  const attempt = reader.get<PriorAttempt>(
    "SELECT id, attempt_no, execution_state, fence_epoch, fence_attempt FROM execution_attempt WHERE id = ? AND task_id = ?",
    [task.current_attempt_id, task.id],
  );
  const dispatch = reader.get<{ state: string }>("SELECT state FROM remote_dispatch WHERE attempt_id = ? AND side = 'executor'", [task.current_attempt_id]);
  return { attempt, dispatch: dispatch?.state };
}

/** Строка 6: попытка уже идёт либо уже пущена. */
function notRunning({ attempt, dispatch }: Current): void {
  if (attempt === undefined) return;
  const queued = attempt.execution_state === "queued";
  const live = !queued && (OCCUPIED_ATTEMPT_STATES as readonly string[]).includes(attempt.execution_state);
  if (live || (queued && dispatch !== undefined)) refuse("attempt_exists");
}

/** Входы (б) и (в) задачи в работе и новый пуск после подтверждённой остановки (T1561). */
function reentry(reader: SqlReader, { attempt, dispatch }: Current): Entry | undefined {
  if (attempt?.execution_state === "queued") return { kind: "queued", attempt };
  if (attempt?.execution_state === "stopped") return stopConfirmed(reader, attempt.id) ? { kind: "again", attempt } : undefined;
  return attempt?.execution_state === "failed_infra" && dispatch === "rejected" ? { kind: "retry", attempt } : undefined;
}

/** Строки 6, 7: три входа пуска. */
function entryOf(reader: SqlReader, task: TaskFacts): Entry {
  const current = currentAttempt(reader, task);
  notRunning(current);
  const attempts = reader.get<{ n: number }>("SELECT count(*) AS n FROM execution_attempt WHERE task_id = ?", [task.id])!.n;
  // Прежний тред возвращённой задачи ещё не остановлен: второго рядом с ним не бывает (T1552-r1).
  const stopping = returnedStopping(reader, task.id);
  if (stopping !== undefined) refuse("attempt_still_open", { state: stopping.state });
  if (task.phase === "ready" && attempts === 0) return { kind: "first" };
  const again = task.phase === "work" ? reentry(reader, current) : undefined;
  return again ?? refuse("task_not_ready", { phase: task.phase, attempt: current.attempt?.execution_state ?? "none" });
}

const ASSIGNMENT_STATES: Readonly<Record<Entry["kind"], readonly string[]>> = {
  first: ["offered"], queued: ["accepted", "active"], retry: ["accepted"], again: ["accepted", "active"],
};

/** Строки 8, 9. */
function assignmentFor(reader: SqlReader, task: TaskFacts, entry: Entry): AssignmentFacts {
  if (task.availability !== "runnable") refuse("task_blocked", { reason: task.block_reason ?? task.availability });
  const assignment = reader.get<AssignmentFacts>(
    "SELECT id, task_id, rev, state, epoch, profile_revision_id, assignee_node_id, assignee_host_id FROM assignment WHERE id = ?",
    [task.current_assignment_id],
  );
  const fits = assignment !== undefined && assignment.task_id === task.id && ASSIGNMENT_STATES[entry.kind].includes(assignment.state);
  return fits ? assignment : refuse("assignment_missing");
}

/** Строки 10, 11. */
function ownNode({ tx, nodeId }: GateContext, deps: GateDeps, taskId: string, assignment: AssignmentFacts): void {
  if (assignment.assignee_node_id !== nodeId || !deps.nodeAdmitted(tx)) refuse("node_not_local");
  if (isFrozen(tx, taskId, nodeId)) refuse("frozen");
}

function parsedRevision(json: string | undefined): AgentProfileRevision | undefined {
  try {
    return AgentProfileRevisionSchema.safeParse(JSON.parse(json ?? "")).data;
  } catch {
    return undefined;
  }
}

/** Строки 12, 12а. */
function executorProfile(reader: SqlReader, deps: GateDeps, assignment: AssignmentFacts): AgentProfileRevision {
  const row = reader.get<{ state: string; body_json: string }>("SELECT state, body_json FROM agent_profile_revision WHERE id = ?", [assignment.profile_revision_id]);
  const revision = row?.state === "published" ? parsedRevision(row.body_json) : undefined;
  if (revision === undefined) refuse("profile_not_published");
  const attested = deps.settings.attestedProviders(reader);
  const provider = revision.model.provider_id;
  if (!allowsExecutor(provider, attested)) {
    throw new Refused("executor_not_attested", { provider, list_empty: attested.length === 0 }, false, { provider, profileId: revision.profile_id });
  }
  return revision;
}

/** Строка 13. */
function allowedHost(assignment: AssignmentFacts, revision: AgentProfileRevision): string {
  const host = assignment.assignee_host_id;
  if (host === null || host === "") refuse("host_required");
  return revision.execution.hosts.includes(host) ? host : refuse("host_not_allowed");
}

/** Значение порта настроек; сорвавшееся чтение — `undefined`, то есть отказ. */
function tried<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** Менялась ли привязка этого проекта на узле после назначения: по порядку журнала, не по часам (D820). */
function bindingChanged(reader: SqlReader, assignmentId: string, projectId: string, nodeId: string, bindingId?: string): boolean {
  const assigned = reader.get<{ seq: number }>(
    "SELECT e.seq AS seq FROM event e JOIN json_each(e.entity_refs_json) r WHERE e.action = 'task.assign' AND json_extract(r.value, '$.type') = 'assignment' AND json_extract(r.value, '$.id') = ? ORDER BY e.seq DESC LIMIT 1",
    [assignmentId],
  );
  // Нет события назначения — проверить нечем.
  if (assigned === undefined) return true;
  return reader.get(
    "SELECT 1 AS x FROM event e JOIN json_each(e.entity_refs_json) r JOIN project_binding b ON b.id = json_extract(r.value, '$.id') WHERE e.seq > ? AND e.action IN ('project.bind', 'project.unbind', 'project.introduce') AND json_extract(r.value, '$.type') = 'project_binding' AND b.project_id = ? AND b.node_id = ? AND (? IS NULL OR b.id = ?) LIMIT 1",
    [assigned.seq, projectId, nodeId, bindingId ?? null, bindingId ?? null],
  ) !== undefined;
}

/** Строка 14: проект BB — из действующей привязки, той же, что при назначении, и из списка владельца. */
function allowedProject({ tx, nodeId }: GateContext, deps: GateDeps, task: TaskFacts, assignmentId: string) {
  if (introductionBindingLost(tx, task.campaign_id)) refuse("project_not_allowed");
  const binding = activeRequestBinding(tx, task.campaign_id, task.project_id, nodeId);
  if (binding === undefined) refuse("project_not_allowed");
  const pinned = introductionBindingId(tx, task.campaign_id);
  if (bindingChanged(tx, assignmentId, task.project_id, nodeId, pinned ?? undefined)) refuse("project_not_allowed", { reason: "binding_changed" });
  const allowed = tried(() => deps.settings.allowedProjects(tx));
  return allowed?.includes(binding.bb_project_id) === true ? binding : refuse("project_not_allowed");
}

const PERMISSION_MODES: readonly string[] = ["accept-edits", "auto", "full"];

/** Строка 15: рабочее место и режим разрешений названы явно. */
function explicitMode(reader: SqlReader, deps: GateDeps, revision: AgentProfileRevision): string {
  if (revision.execution.workspace !== "worktree") refuse("workspace_unsupported");
  const mode = tried(() => deps.settings.permissionMode(reader));
  return mode !== undefined && PERMISSION_MODES.includes(mode) ? mode : refuse("permission_mode_invalid");
}

/** Строка 16. Пускаемая попытка в счёт не входит; порченое сохранённое значение порт отклоняет сам (D870). */
function withinLimit(reader: SqlReader, deps: GateDeps, entry: Entry, taskId: string): void {
  const review = reader.get("SELECT 1 AS x FROM pipeline_card WHERE task_id = ? AND kind = 'verify'", [taskId]) !== undefined;
  const value = review ? deps.settings.concurrentReviews(reader) : deps.settings.concurrentAttempts(reader);
  const limit = Number.isInteger(value) && value >= 1 ? value : 1;
  const live = occupiedPlaces(reader, entry.kind === "queued" ? entry.attempt.id : "", review ? "review" : "author");
  if (live >= limit) refuse("launch_limit_reached", { limit, live });
}

/** Строка 17: наблюдения есть и сняты с того, что пускается. Иначе — временный отказ, повтор новой командой. */
function prepared(deps: LaunchDeps, hostId: string, revision: AgentProfileRevision): LaunchObservations {
  const seen = deps.observations();
  const fits = seen !== undefined && seen.hostId === hostId && seen.providerId === revision.model.provider_id && seen.modelId === revision.model.model_id
    && revision.skills.every((ref) => seen.skillRefs?.includes(ref) === true);
  if (!fits) throw new Refused("launch_not_prepared", {}, true);
  // Второго треда рядом с работающим не бывает (T1552); отказ временный — тред остановится.
  const previous = seen.previousThread;
  if (previous !== undefined) throw new Refused("attempt_still_open", {
    reason: `previous_thread_${previous.state}`, thread: previous.thread,
    ...(previous.activity === undefined ? {} : { activity: previous.activity }),
  }, true);
  return seen;
}

/** P3D-11, строки 1 и 2: до первой записи. Ожидающая попытка возврата уже закреплена при создании. */
function pinnable(reader: SqlReader, deps: GateDeps, entry: Entry, taskId: string, assignmentId: string): void {
  if (entry.kind === "queued") return;
  if (!deps.pinExecutor) refuse("executor_unresolved");
  const blocked = executorBlocked(reader, { taskId, assignmentId });
  if (blocked) refuse("executor_unresolved", { ...blocked });
}

/** Строки 3а–16: только чтения. */
function gates(context: GateContext, taskId: string, deps: GateDeps) {
  const { tx } = context;
  startGates(deps);
  const task = tx.get<TaskFacts>(
    "SELECT id, campaign_id, project_id, title, phase, availability, block_reason, current_assignment_id, current_attempt_id, rev FROM task WHERE id = ?",
    [taskId],
  ) ?? refuse("task_not_found");
  const contractRevId = openCampaign(tx, task);
  notPaused(task);
  const entry = entryOf(tx, task);
  const assignment = assignmentFor(tx, task, entry);
  ownNode(context, deps, task.id, assignment);
  const revision = executorProfile(tx, deps, assignment);
  const hostId = allowedHost(assignment, revision);
  const binding = allowedProject(context, deps, task, assignment.id);
  const permissionMode = explicitMode(tx, deps, revision);
  withinLimit(tx, deps, entry, taskId);
  return { task, contractRevId, entry, assignment, revision, hostId, binding, permissionMode };
}

function admit(context: LaunchContext, command: LaunchCommand, deps: LaunchDeps): Launched {
  const { tx } = context;
  const { task, contractRevId, entry, assignment, revision, hostId, binding, permissionMode } = gates(context, command.taskId, deps);
  const config = launchConfig(tx, {
    task, contractRevId, revision, revisionId: assignment.profile_revision_id, observations: prepared(deps, hostId, revision), environmentRecorded: deps.environmentRecorded(tx, hostId),
    bbProjectId: binding.bb_project_id, hostId, permissionMode,
    stage: deps.stage?.(tx, { taskId: task.id, assignmentId: assignment.id, projectId: task.project_id, bindingId: binding.id, hostId }),
    actions: deps.rights(tx, { taskId: task.id, assignmentId: assignment.id, revisionId: assignment.profile_revision_id, providerId: revision.model.provider_id, now: context.now }),
  });
  if (!config.ok) refuse(config.code, config.params);
  pinnable(tx, deps, entry, task.id, assignment.id);
  return writeLaunch(context, command, { task, assignment, entry, hostId }, config.value, deps.pinExecutor);
}

/**
 * Допуск пуска без записей и без чтений host (T1529): отказ строк 3а–16 и закрепления либо `null`. Строку 17 и
 * preflight не проверяет и не обещает. При двойном отказе чтение называет `executor_unresolved`, пуск — отказ подготовки.
 * Отказ порта настроек проходит наружу, как у пуска.
 */
export function launchRefusal(context: GateContext, taskId: string, deps: GateDeps): ({ readonly code: string } & Named) | null {
  try {
    const { entry, assignment } = gates(context, taskId, deps);
    pinnable(context.tx, deps, entry, taskId, assignment.id);
    return null;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { code: error.code, ...error.named };
  }
}

export function launchAttempt(context: LaunchContext, command: LaunchCommand, deps: LaunchDeps): LaunchOutcome {
  try {
    return { ok: true, ...admit(context, command, deps) };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, code: error.code, params: error.params, temporary: error.temporary };
  }
}
