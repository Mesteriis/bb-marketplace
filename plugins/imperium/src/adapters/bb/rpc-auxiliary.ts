import { allowedProjects, ownerPanelAllowed, permitted, readAllowed } from "./panel-permissions.ts";
// P3C-06: вспомогательные RPC (`AUXILIARY`) — не операции каталога, через `execute` не идут и есть только у панели. Функции
// владельца держат канал и свои правила; чтения перед ответом проверяют действия тем же проверяющим, что и команды.
import { trialActiveInput, trialOptionsInput, trialViewInput } from "../../core/domain/profile-trial.ts";
import { activeTrial, readTrial, trialPairs } from "../../core/storage/profile-trials.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import { stopAwaited } from "../../core/orchestration/stop/address.ts";
import { stopSought } from "../../core/orchestration/stop/request-stop.ts";
import { previousThread, stopConfirmed, stopRefused } from "../../core/orchestration/stop/refusals.ts";
import { z } from "zod";
import { resourceName, sameServer, serverKey } from "../../core/domain/role-resources.ts";
import { roleToolsetOf } from "../../core/domain/role-versions.ts";
import { ROLE_CODE_GRAPH } from "../../core/domain/role-toolset-defaults.ts";
import { latestRevision, readRole, readSource } from "../../core/storage/profiles.ts";
import { readRoleSelection } from "../../core/storage/role-resources.ts";
import { roleProjectSkill } from "../../core/storage/role-toolset-read.ts";
import { readBridgeTools, readRoleCatalog, roleCatalogProject } from "./role-catalog.ts";
import { createHostsAdapter } from "./hosts.ts";
import { approvalLevel } from "../../core/application/assurance/levels.ts";
import { ownerSessionContext, type OwnerSessionDeps } from "../../core/application/assurance/owner-session.ts";
import { readConfirmMode } from "../../core/application/assurance/confirmation.ts";
import type { ChannelEvidence, CommandScope } from "../../core/application/envelope.ts";
import { ideasPipelines } from "../../core/application/projects/ideas.ts";
import { listBbProjects, listProjects, projectHasHistory, type BbProject } from "../../core/application/projects/project-read.ts";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import type { IntroductionFlags, IntroductionPreview } from "../../core/domain/introduction.ts";
import type { Result } from "../../core/application/result.ts";
import { AUXILIARY, BACKUP_STARTUP_RPC } from "../../core/application/transports/connected.ts";
import type { TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import { readHeldTasks } from "../../core/application/view/held-read.ts";
import { readCurrentEnvironment } from "../../core/application/view/environment-read.ts";
import { readDiagnostics, type DiagnosticsSources } from "../../core/application/view/diagnostics-read.ts";
import { pipelineHealth } from "./pipeline-monitor.ts";
import { readAttention } from "../../core/application/view/attention-read.ts";
import { hideOrphanProjects, localPathsForNames } from "./project-display-paths.ts";
import { cardInteractionRpc } from "./rpc-card-interactions.ts";
import { pipelineReads, type ReadForecasts } from "./rpc-pipeline.ts";
import { catalogReads } from "./rpc-pipeline-catalog.ts";
import type { BuiltinMissing } from "../../core/application/view/pipelines-read.ts";
import type { BuiltinId } from "../../core/orchestration/pipeline/seed.ts";
import { readAssignOptions, readCreateTargets } from "../../core/application/view/board-lists-read.ts";
import { readBoard } from "../../core/application/view/board-read.ts";
import { INVALID_INPUT, readJournal } from "../../core/application/view/journal-read.ts";
import { readAgents, readRosterOptions } from "../../core/application/view/roster-read.ts";
import { readModels, readRoles, roleDetails } from "../../core/application/view/roster-roles.ts";
import { readTaskDetails, readTaskRoleAttempt } from "../../core/application/view/task-details-read.ts";
import { readTeam } from "../../core/application/view/team-read.ts";
import { reviewComplete } from "../../core/quality/acceptance.ts";
import { readCriteriaState, readLastRun } from "../../core/quality/check-store.ts";
import { readWorkspace } from "../../core/application/view/workspace-read.ts";
import type { PermissionAction } from "../../core/application/permissions/vocab.ts";
import { occupiedPlaces } from "../../core/orchestration/dispatch/launch.ts";
import { openRounds } from "../../core/orchestration/dispatch/open-rounds.ts";
import type { ModelCatalog } from "../../core/ports/roster.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { ImperiumStatus, PublicTransportsContext, TransportsContext } from "./imperium-start.ts";
import type { createLaunchGate } from "./launch-gate.ts";
import { backupList, backupRpc, readStorageSizes } from "./rpc-backup.ts";
import { exportRpc } from "./rpc-export.ts";
import { codeGraphSettingsRpc } from "./rpc-code-graph-settings.ts";
import { projectSchemeRpc } from "./rpc-project-scheme.ts";
import { projectRulesRpc } from "./rpc-project-rules.ts";
import { projectPassportRpc } from "./rpc-project-passport.ts";
import { projectMapRpc } from "./rpc-project-map.ts";
import { liveShotRpc } from "./rpc-live-shot.ts";
import { requestDeletionRpc } from "./rpc-request-delete.ts";
import { importRpc } from "./rpc-import.ts";
import { createConfirmRpc } from "./rpc-confirm.ts";
import { currentThreadOfTask, currentThreads, type ExecutorThread } from "../../core/application/view/executor-seen.ts";
import { executorWatch, readExecutors } from "./executor-attention.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";

/** Что участок проектов отдаёт транспортам: обёртку привязки и перечень проектов BB из одного источника (D840). */
export interface ProjectsConnection {
  bind(raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean): Promise<Result>;
  bbProjects(): Promise<readonly BbProject[]>;
  introduce?(raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean, signal?: AbortSignal): Promise<Result>;
  inventory?(bbProjectId: string, flags: IntroductionFlags, signal?: AbortSignal): Promise<IntroductionPreview>;
  ideasPath?(): Promise<string>;
}

/** Поставщик раздела `node` диагностики (P31-05b). */
export interface DiagnosticsNode {
  readonly node: () => object;
}

/** Что чтениям подаёт композиция: адаптеры её модулей не импортируют. */
export interface ReadSources extends DiagnosticsNode {
  readonly forecasts?: ReadForecasts;
  /** Каталог моделей узла (P6A-10b); `null` — не получен. */
  readonly models: (signal?: AbortSignal) => Promise<ModelCatalog | null>;
  /** Проверка среды этого запуска ещё идёт (T1531). */
  readonly environmentPending: () => boolean;
  /** Признак доказательств карточки доски (P4-04b). */
  readonly evidenceComplete: (reader: SqlReader) => (taskIds: readonly string[]) => ReadonlySet<string>;
  readonly reviewComplete: (reader: SqlReader) => (taskIds: readonly string[]) => ReadonlySet<string> | null;
  /** Допуск пуска задачи без записей (T1529). */
  readonly launchGate: ReturnType<typeof createLaunchGate>["read"];
  /** Почему встроенного конвейера нет (К1-seed, К10). */
  readonly builtin: (id: BuiltinId) => BuiltinMissing | null;
}

type Input = Readonly<Record<string, unknown>>;
type Name = (typeof AUXILIARY)[number];

const NOT_FOUND = { ok: false, code: "not_found" } as const;
const UNAVAILABLE = { ok: false, code: "storage_unavailable" } as const;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Проект задачи — всё, что читается до проверки права: чужая задача неотличима от несуществующей. */
const projectOfTask = (reader: SqlReader, taskId: string): string =>
  reader.get<{ project_id: string }>("SELECT project_id FROM task WHERE id = ?", [taskId])?.project_id ?? "";

function workspaceReads(context: TransportsContext): Pick<Record<Name, RpcMethod>, "view.workspace" | "view.task" | "view.attempt_observation" | "view.journal"> {
  const { uow } = context.storage;
  return {
    "view.workspace": (input) => uow.read((reader) =>
      readWorkspace(reader, allowedProjects(context, reader, "view.workspace", ["campaign.view", "task.view"], text(input.projectId)), input)),
    "view.task": async (input) => {
      const seen = await readExecutors(context, uow.read((reader) => currentThreadOfTask(reader, context.nodeId, text(input.taskId))));
      return uow.read((reader) => {
      const project = projectOfTask(reader, text(input.taskId));
      return readTaskDetails(reader, allowedProjects(context, reader, "view.task", ["task.view", "history.view"], project), input, {
        criteriaState: (taskId) => readCriteriaState(reader, taskId), reviewComplete: (taskId) => reviewComplete(reader, taskId),
        checkRun: (taskId) => readLastRun(reader, taskId), stopRefused: (taskId) => stopRefused(reader, taskId),
        previousThread: (taskId) => previousThread(reader, taskId, context.clock.now()),
        stopProven: (attemptId) => stopConfirmed(reader, attemptId),
        stopAsked: (attemptId) => stopSought(reader, attemptId, "lost"),
        seen: (attemptId) => seen.get(attemptId),
      });
      });
    },
    "view.attempt_observation": (input) => uow.read((reader) => {
      const project = projectOfTask(reader, text(input.taskId));
      return readTaskRoleAttempt(reader, allowedProjects(context, reader, "view.attempt_observation", ["task.view", "history.view"], project), input);
    }),
    "view.journal": (input) => uow.read((reader) => {
      const actions: readonly PermissionAction[] = input.taskId === undefined ? ["journal.view"] : ["journal.view", "history.view"];
      return readJournal(reader, allowedProjects(context, reader, "view.journal", actions, text(input.projectId)), input);
    }),
  };
}

/** Удержание по состоянию запуска. Непрочитанный список — число неизвестно (`null`), а не ноль (D1065). */
function holdSection({ held, pending, unknown, pending_held, pending_hash, mode_held, unreadable, stop_requests }: ImperiumStatus): object {
  return {
    held, pending, unknown, heldIds: pending_held, heldHash: pending_hash,
    heldCount: pending_held === null || mode_held === null ? null : new Set([...pending_held, ...mode_held]).size,
    // Порченые строки (D748): не выдаются и после снятия, в список и отпечаток не входят. Остановки — не эффект (D810).
    unreadable, stopRequests: stop_requests,
  };
}

/**
 * Разделы этого запуска для диагностики. Читаются до единицы чтения: состояние запуска и узел открывают свою. Шапке нужно
 * отличать идущую сверку и безопасный режим: удержанное эффектом и режимом считается вместе (D929).
 */
function sections(context: TransportsContext, sources: Pick<ReadSources, "node" | "environmentPending">): DiagnosticsSources {
  const status = context.status();
  const node = sources.node();
  const start = {
    outcome: status.outcome, step: status.step, reason: status.reason, journal: status.journal, reconciled: context.reconciled(), mode: status.mode,
    modeReason: status.mode_reason, storageSafeMode: status.storage_safe_mode, bootId: status.boot_id,
  };
  const hold = holdSection(status);
  // Раздел «Регистрация»: то, что участки объявили этим запуском.
  // Вспомогательные вызовы регистрируются только в RPC одним перечнем с этим чтением.
  const pairs = { list: status.declared, counts: status.transports, auxiliary: [...AUXILIARY, ...BACKUP_STARTUP_RPC], warnings: status.transport_warnings };
  return {
    start: nodeId => nodeId === context.nodeId && status.main_toolset_fallback
      ? { ...start, mainToolsetFallback: status.main_toolset_fallback } : start,
    pairs: () => pairs, hold: () => hold, node: () => node, environmentPending: sources.environmentPending,
    ownerProofEnabled: () => context.ownerProofEnabled, bootId: () => context.bootId,
    dispatcher: (nodeId) => nodeId === context.nodeId ? pipelineHealth(context) : null,
  };
}

/** D1186: задачи удержанных запусков — названия только тех проектов, чьи задачи панели видны. */
type MayRead = (reader: SqlReader, name: string, actions: readonly PermissionAction[], scope: CommandScope) => boolean;

function withHeldTasks(context: TransportsContext, reader: SqlReader, hold: object, may: MayRead): object {
  const shown = (project: string) => may(reader, "view.diagnostics", ["task.view"], { project });
  return { ...hold, tasks: readHeldTasks(reader, context.status().pending_held ?? [], shown) };
}

function diagnostics(context: PublicTransportsContext, sources: ReadSources, may: MayRead, useMemory: boolean): RpcMethod {
  return (input) => {
    // Свой узел называть не нужно (D1092): до его допуска панели взять идентификатор неоткуда.
    const asked = input.nodeId === undefined ? { ...input, nodeId: context.nodeId } : input;
    try {
      return context.storage.uow.read((reader) => {
        if (!may(reader, "view.diagnostics", ["node.view"], { node: text(asked.nodeId) })) return NOT_FOUND;
        const run = sections(context, sources);
        return readDiagnostics(reader, asked, { ...run, sizes: (nodeId) => nodeId === context.nodeId ? readStorageSizes(reader, context.archive) : undefined, hold: (nodeId) => withHeldTasks(context, reader, run.hold!(nodeId), may) });
      });
    } catch {
      const health = pipelineHealth(context);
      if (!useMemory || asked.nodeId !== context.nodeId || Object.keys(asked).length !== 1 || health?.alert?.cause !== "storage") return UNAVAILABLE;
      // Транспорт уже проверил вызов панели. При отказе базы оставляем только публичный признак сбоя.
      const { minutes } = health.alert;
      return { ok: true, value: { dispatcher: { alert: { cause: "storage", minutes }, storage: "unavailable" } } };
    }
  };
}

const inventoryInput = z.strictObject({
  bbProjectId: z.string().refine((value) => checkedId(value) !== undefined), map: z.boolean(), review: z.boolean(),
});

function projectReads(context: TransportsContext, projects: ProjectsConnection): Pick<Record<Name, RpcMethod>, "projects.list" | "projects.candidates" | "projects.ideas" | "projects.inventory"> {
  const { uow } = context.storage;
  const may = (reader: SqlReader, name: string, scope: CommandScope) => permitted(context, reader, name, ["campaign.view"], scope);
  return {
    "projects.ideas": async () => {
      if (!uow.read((reader) => may(reader, "projects.ideas", {}))) return NOT_FOUND;
      const path = await projects.ideasPath?.().catch(() => null) ?? null;
      return { ok: true, value: { path, pipelineIds: uow.read(ideasPipelines) } };
    },
    "projects.list": async () => {
      const listed = uow.read((reader) => listProjects(reader).filter((project) => may(reader, "projects.list", { project: project.id })));
      let source: Promise<readonly BbProject[]> | undefined;
      const list = () => source ??= projects.bbProjects();
      const shown = await hideOrphanProjects(listed, context.nodeId, list, (id) => uow.read((reader) => projectHasHistory(reader, id)));
      return { ok: true, value: await localPathsForNames(shown, context.nodeId, list) };
    },
    "projects.inventory": async (raw, signal) => {
      const input = inventoryInput.safeParse(raw);
      if (!input.success) return INVALID_INPUT;
      if (!uow.read((reader) => ownerPanelAllowed(context, reader, "projects.inventory", "project.bind", {}))) return NOT_FOUND;
      if (projects.inventory === undefined) return UNAVAILABLE;
      const { bbProjectId, map, review } = input.data;
      return { ok: true, value: await projects.inventory(bbProjectId, { map, review }, signal) };
    },
    "projects.candidates": async () => {
      if (!uow.read((reader) => may(reader, "projects.candidates", {}))) return NOT_FOUND;
      // Не прочитаны — отказ, а не пустой перечень; текст ошибки хоста наружу не идёт.
      const found = await projects.bbProjects().catch(() => undefined);
      return found === undefined ? UNAVAILABLE : uow.read((reader) => ({ ok: true, value: listBbProjects(reader, context.nodeId, found) }));
    },
  };
}

type RosterName = "view.roles" | "view.models" | "view.agents" | "view.roster_options" | "view.role_resources" | "view.profile_trial";

/** Чтения экрана «Агенты» (P6A-10b, P4-15): действуют на весь узел. */
function rosterReads(context: TransportsContext, sources: ReadSources): Pick<Record<Name, RpcMethod>, RosterName> {
  const { uow } = context.storage;
  const may = (reader: SqlReader, name: string) => permitted(context, reader, name, ["node.view"], { node: context.nodeId });
  const shown = (name: string, value: (reader: SqlReader) => unknown) => () =>
    uow.read((reader) => (may(reader, name) ? { ok: true, value: value(reader) } : NOT_FOUND));
  return {
    "view.role_resources": roleResourcesRead(context, may),
    "view.profile_trial": profileTrialRead(context, may),
    "view.roles": shown("view.roles", readRoles),
    "view.agents": shown("view.agents", readAgents),
    "view.roster_options": shown("view.roster_options", readRosterOptions),
    "view.models": async () => {
      if (!uow.read((reader) => may(reader, "view.models"))) return NOT_FOUND;
      const catalog = await sources.models().catch(() => null);
      return uow.read((reader) => may(reader, "view.models") ? readModels(catalog) : NOT_FOUND);
    },
  };
}

function profileTrialRead(context: TransportsContext, may: (reader: SqlReader, name: string) => boolean): RpcMethod {
  const { uow } = context.storage;
  const permitted = (reader: SqlReader) => may(reader, "view.profile_trial");
  return async (input, signal) => {
    const options = trialOptionsInput.safeParse(input).data;
    if (options === undefined) return uow.read((reader) => permitted(reader) ? trialStatus(context, reader, input) : NOT_FOUND);
    if (!uow.read(permitted)) return NOT_FOUND;
    const result = await createHostsAdapter({ hosts: context.bb.sdk.hosts, defaultTimeoutMs: 5_000 })
      .listHosts(signal === undefined ? undefined : { signal });
    const names = result.ok ? result.value : [];
    return uow.read((reader) => permitted(reader) ? trialOptions(context, reader, options, names) : NOT_FOUND);
  };
}

function trialStatus(context: TransportsContext, reader: SqlReader, input: unknown) {
  if (trialActiveInput.safeParse(input).success) {
    const trial = activeTrial(reader);
    return { ok: true, value: trial === undefined ? null : { id: trial.id, roleId: trial.roleId, state: trial.state } };
  }
  const id = trialViewInput.safeParse(input).data?.trialId;
  if (id === undefined) return INVALID_INPUT;
  const trial = readTrial(reader, id);
  if (trial === undefined) return NOT_FOUND;
  const { state, startedAt, finishedAt, threadId, projectId, hash, response, usage } = trial;
  const clean = response === undefined ? undefined : cleanerOf(context.storage.uow)?.text(response) ?? response;
  return { ok: true, value: { state, startedAt, finishedAt, threadId, projectId, hash, response: clean, usage } };
}

function trialOptions(
  context: TransportsContext, reader: SqlReader, { roleId, profileId }: { roleId: string; profileId?: string | undefined },
  names: readonly { id: string; name: string }[],
) {
  const { nodeId, bootId } = context;
  const hosts = reader.all<{ host_id: string }>("SELECT host_id FROM host_environment WHERE node_id = ? ORDER BY host_id", [nodeId])
    .map(({ host_id }) => host_id).filter((hostId) => readCurrentEnvironment(reader, nodeId, bootId, hostId) !== null);
  const revision = profileId === undefined ? undefined : latestRevision(reader, profileId);
  const profileHost = revision === undefined ? undefined : readSource(reader, revision.id)?.hostId;
  const cleaner = cleanerOf(context.storage.uow);
  const hostNames = Object.fromEntries(names.filter(({ id }) => hosts.includes(id)).map(({ id, name }) => [id, cleaner?.text(name) ?? name]));
  return { ok: true, value: { nodeId, hosts, hostNames, profileHost, candidates: trialPairs(reader, roleId, nodeId) } };
}

const RoleResourcesInput = z.strictObject({ roleId: resourceName, projectId: resourceName.optional(), versions: z.boolean().optional() });

function roleResourcesRead(context: TransportsContext, may: (reader: SqlReader, name: string) => boolean): RpcMethod {
  const { uow } = context.storage;
  return async (input, signal) => {
    const parsed = RoleResourcesInput.safeParse(input);
    if (!parsed.success) return INVALID_INPUT;
    const { roleId, projectId, versions } = parsed.data;
    const shown = (reader: SqlReader) => may(reader, "view.role_resources") && readRole(reader, roleId) !== undefined;
    if (!uow.read(shown)) return NOT_FOUND;
    const sdk = context.bb.sdk;
    const project = projectId ?? (versions === true ? await roleCatalogProject(sdk, signal) : undefined);
    const [{ skillsAvailable, ...catalog }, bridgeTools] = await Promise.all([
      readRoleCatalog(sdk, project, signal), versions === true ? readBridgeTools(sdk, signal) : undefined,
    ]);
    return uow.read((reader) => {
      if (!shown(reader)) return NOT_FOUND;
      const resources = { roleId, selected: readRoleSelection(reader, roleId), ...catalog };
      if (versions !== true) return { ok: true, value: resources };
      const details = roleDetails(reader, roleId, (text) => cleanerOf(uow)?.text(text) ?? text);
      if (!details) return NOT_FOUND;
      const projectSkill = projectId && (details.currentVersion.typicalRoleId ?? roleId) === "imperium-developer" ? roleProjectSkill(reader, context.nodeId, projectId) : undefined;
      const { skills } = roleToolsetOf(details.currentVersion);
      const available = new Set(catalog.skills.map(skill => skill.name));
      const missing = skillsAvailable ? [...skills, ...(projectSkill && details.currentVersion.toolsetOrigin === "default" ? [projectSkill] : [])]
        .filter(name => !available.has(name)) : undefined;
      const selected = details.currentVersion.selected;
      const legacyGraph = selected.servers.some(server => sameServer(server, ROLE_CODE_GRAPH));
      const servers = legacyGraph && !catalog.servers.some(server => sameServer(server, ROLE_CODE_GRAPH))
        ? [...catalog.servers, { ...ROLE_CODE_GRAPH, state: "ready" as const, selectable: true }]
        : catalog.servers;
      const missingServers = catalog.serversAvailable ? selected.servers.filter(pair => !servers.some(row => sameServer(row, pair))).map(serverKey) : undefined;
      return { ok: true, value: { ...resources, ...details, servers, selected,
        ...(projectSkill === undefined ? {} : { projectSkill }), ...(missing === undefined ? {} : { missing }),
        ...(missingServers === undefined ? {} : { missingServers }), ...(bridgeTools === undefined ? {} : { bridgeTools }) } };
    });
  };
}

/** Шапка и очередь внимания (P4-14): занятые места — по правилу пуска, раунды — читатель рядом с писателем сверки. */
function attention(context: TransportsContext, may: MayRead): RpcMethod {
  return input => context.storage.uow.read(reader => {
    const project = text(input.projectId);
    const allowed = project && may(reader, "view.attention", ["task.view", "history.view"], { project });
    return readAttention(reader, new Set(allowed ? [project] : []), input, openRounds);
  });
}

function headerReads(context: TransportsContext, may: MayRead): Pick<Record<Name, RpcMethod>, "view.team" | "view.attention"> {
  const { uow } = context.storage;
  return {
    "view.team": (input) => uow.read((reader) => {
      if (!permitted(context, reader, "view.team", ["node.view"], { node: context.nodeId })) return NOT_FOUND;
      // У приёмщиков выдачи в срезе нет: их счёт неизвестен, а не нулевой.
      return readTeam(reader, input, { live: (role) => (role === "executors" ? occupiedPlaces(reader) : null) });
    }),
    "view.attention": attention(context, may),
  };
}

const GateInput = z.strictObject({ taskId: z.string() });

/** Кнопка «Запустить» (T1529): чтение подписи не несёт, поэтому право — `task.view` проекта задачи, как у соседних (D1053). */
function launchReads(context: TransportsContext, sources: ReadSources): Pick<Record<Name, RpcMethod>, "view.launch_gate"> {
  return {
    "view.launch_gate": (input) => context.storage.uow.read((reader) => {
      const request = GateInput.safeParse(input);
      if (!request.success) return INVALID_INPUT;
      const { taskId } = request.data;
      if (allowedProjects(context, reader, "view.launch_gate", ["task.view"], projectOfTask(reader, taskId)).size === 0) return NOT_FOUND;
      return { ok: true, value: sources.launchGate(reader, context.nodeId, taskId) };
    }),
  };
}

type BoardName = "view.board" | "view.create_targets" | "view.assign_options";

/** Доска и диалоги над ней (P4-04b, P4-05b): каждый проект и строку проверяют по `task.view` сами чтения. */
function boardReads(context: TransportsContext, sources: ReadSources): Pick<Record<Name, RpcMethod>, BoardName> {
  const access = (reader: SqlReader, name: string) => ({ allowsTarget: (scope: CommandScope) => permitted(context, reader, name, ["task.view"], scope) });
  const read = (run: (reader: SqlReader) => unknown) => context.storage.uow.read(run);
  const watch = executorWatch(context);
  return {
    "view.board": async () => {
      watch();
      const seen = await readExecutors(context, read((reader) => currentThreads(reader, context.nodeId)) as ExecutorThread[]);
      return read((reader) =>
        readBoard(reader, access(reader, "view.board"), {
          localNodeId: context.nodeId, evidenceComplete: sources.evidenceComplete(reader), reviewComplete: sources.reviewComplete(reader),
          stopProven: (attemptId) => stopConfirmed(reader, attemptId), now: context.clock.now(),
          stopAwaited: (taskId) => stopAwaited(reader, taskId), seen: (attemptId) => seen.get(attemptId),
        }));
    },
    "view.create_targets": () => read((reader) => readCreateTargets(reader, access(reader, "view.create_targets"))),
    "view.assign_options": (input) => read((reader) =>
      readAssignOptions(reader, access(reader, "view.assign_options"), { bootId: context.bootId }, input)),
  };
}

/** Контекст подписи фразой: тем же хранилищем, что у проверяющего. */
function signing(context: TransportsContext): Pick<Record<Name, RpcMethod>, "owner.session.context"> {
  const proof = context.ownerProof;
  // Режим читается на каждый вопрос: смена действует сразу, без перезагрузки.
  const confirm = () => context.storage.uow.read(readConfirmMode);
  // Проверять подпись нечем (нет идентификатора кластера) — подписывать тоже.
  if (proof === undefined) return { "owner.session.context": () => ({ ...UNAVAILABLE, confirm: confirm() }) };
  const deps: OwnerSessionDeps = { uow: context.storage.uow, clusterId: proof.clusterId, nodeId: proof.nodeId, boundary: context.boundary! };
  return {
    "owner.session.context": () => ({
      ...ownerSessionContext(deps, { evidence: panelEvidence(context), now: context.clock.now() }), level: approvalLevel(proof.envMode()), confirm: confirm(),
    }),
  };
}

export function createAuxiliaryRpc(
  context: PublicTransportsContext, projects: ProjectsConnection, sources: ReadSources, ids: TransportIds,
): Record<Name, RpcMethod> {
  const may: MayRead = (...args) => permitted(context, ...args);
  return {
    ...signing(context), ...createConfirmRpc(context, ids), ...backupRpc(context), ...exportRpc(context), ...importRpc(context), ...requestDeletionRpc(context), "view.live_shot": liveShotRpc(context), ...projectMapRpc(context), ...projectPassportRpc(context), ...projectRulesRpc(context), "projects.scheme": projectSchemeRpc(context), "projects.code_graph": codeGraphSettingsRpc(context), ...workspaceReads(context), "view.diagnostics": diagnostics(context, sources, may, true),
    ...projectReads(context, projects), ...rosterReads(context, sources), ...headerReads(context, may), ...boardReads(context, sources), ...launchReads(context, sources),
    ...cardInteractionRpc(context, (reader, project) => permitted(context, reader, "view.run", ["task.view"], { project })),
    ...pipelineReads(context, (reader, name, project) => permitted(context, reader, name, ["task.view"], { project }), sources.models, sources.forecasts),
    ...catalogReads(context, sources, (reader, name) => permitted(context, reader, name, ["node.view"], { node: context.nodeId })),
  };
}

export function createCliReads(context: PublicTransportsContext, sources: ReadSources, evidence: ChannelEvidence, projectId?: string) {
  const may: MayRead = (reader, name, actions, scope) =>
    (projectId === undefined || scope.project === projectId) && readAllowed(context, evidence, reader, name, actions, scope);
  const pipeline = pipelineReads(context, (reader, name, project) => may(reader, name, ["task.view"], { project }), sources.models, sources.forecasts);
  return {
    runs: pipeline["view.runs"], run: pipeline["view.run"], forecast: pipeline["view.forecasts"], questions: attention(context, may),
    diagnostics: diagnostics(context, sources, may, false),
    backups: backupList(context, () => context.storage.uow.read(reader => may(reader, "backup.list", ["node.view"], { node: context.nodeId }))),
  };
}
