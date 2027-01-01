import type { ProjectRules, RuleEdit } from "../core/domain/project-rule.ts";
import type { ProjectPassport } from "../core/domain/project-passport.ts";
import type { SchemeViewPort } from "./projects/scheme-view.tsx";
import type { ProjectMapView } from "../core/domain/introduction-map.ts";
import type { CodeGraphSettingsPort, CodeGraphViewData } from "./code-graph.ts";
import type { IntroductionFlags, IntroductionPreview } from "../core/domain/introduction.ts";
import type { ActiveTrial, TrialForm, TrialOptions, TrialRequest, TrialStatus, TrialWarnings } from "../core/domain/profile-trial.ts";
// Ports of the UI (ADR-0007): the UI never calls the host. Data arrives through these types,
// user actions leave through callbacks; app.tsx adapts the BB SDK to them.
import type { RoleDetails, RoleTexts } from "../core/domain/role-versions.ts";
import type { BackupPort } from "./rpc/backup-port.ts";
import type { RoleResources, RoleSelection } from "../core/domain/role-resources.ts";
import type { QuickMemory } from "./s1/quick-start.ts";
import type { CampaignFormPort } from "./campaigns/campaign-form.tsx";
import type { SessionContextResult } from "../core/application/assurance/owner-session.ts";
import type { ErrorParams, Result, ResultError } from "../core/application/result.ts";
import type { Sent, SubmitOptions } from "./owner/command-sender.ts";
import type { AgentView, ModelChoice, RoleView, RosterOptions } from "../core/application/view/roster-read.ts";
import type { Availability, BlockReason, ExecutionState, Phase } from "../core/i18n/index.ts";

/** A refresh of already shown data failed: the data stays, a notice is drawn over it (T067 T-03). */
export interface RefetchError {
  readonly details?: string;
  readonly onRetry?: () => void;
}

/** What one pane shows in place of, or above, its content. */
export type PaneStatus =
  | { readonly kind: "ready"; readonly staleError?: RefetchError }
  | { readonly kind: "loading" }
  /** No data source is wired: nothing is claimed about the data (R06, R17). */
  | { readonly kind: "unconnected" }
  /** The source answered and confirmed that there is nothing to show. */
  | { readonly kind: "empty"; readonly staleError?: RefetchError }
  /** The first load failed: there is nothing to show at all. */
  | { readonly kind: "error"; readonly details?: string; readonly onRetry?: () => void };

/** Link state shown by the shell (docs/glossary.md §12, screens.md §0.2). */
export interface ConnectionInfo {
  readonly state: "live" | "stale" | "lost";
  /** Last time the server confirmed the shown data; null when never. */
  readonly lastConfirmedAt: Date | null;
}

/** Collapse flags of the side panes. Widths are derived from them (pane-state.ts). */
export interface PaneState {
  readonly leftCollapsed: boolean;
  readonly rightCollapsed: boolean;
}

/** The kept view: small UI choices only, never domain entities (ADR-0004 B8). Widths follow the collapse flags. */
export interface ViewState {
  readonly projectId: string | null;
  readonly filters: Readonly<Record<string, readonly string[]>>;
  /** null: the user never saved a layout, so the default for the window applies. */
  readonly panes: PaneState | null;
  /** IANA zone of the shown times (R06-05); absent: Europe/Madrid. */
  readonly timeZone?: string;
}

export interface ViewSnapshot {
  readonly rev: number;
  readonly view: ViewState;
}

/** `view.load` / `view.save`. The server registration is P3C-06; until then the browser's own storage implements it. */
export interface ViewStatePort {
  load(): Promise<ViewSnapshot>;
  save(view: ViewState): Promise<{ readonly rev: number }>;
  /** Only a local implementation: lets the first frame already use the kept layout. */
  peek?(): ViewSnapshot;
}

/** Scroll positions stay on this client (ui-risks Р10). */
export interface ScrollStorage {
  load(): Readonly<Record<string, number>>;
  save(positions: Readonly<Record<string, number>>): void;
}

/** Screen data or a revision check. Only a successful answer confirms what is shown (ui-risks Р7). */
export interface RevisionSource<T> {
  fetch(): Promise<T>;
}

/** State of the host's realtime connection (`useRealtimeConnectionState`). */
export type RealtimeState = "connected" | "connecting" | "reconnecting";

/**
 * Whether the document is on screen. A hidden tab's timers are throttled, so it does not observe the link (T1233).
 * Implemented in `shell/visibility.ts`; the shell passes it to the check.
 */
export interface VisibilityPort {
  isVisible(): boolean;
  /** Calls `fn` on every change; returns the unsubscribe function. */
  onChange(fn: () => void): () => void;
}

/** `host`: right tabs are owned by BB (experimental_tab). `limited`: drawn inside the panel, marked as limited. */
export type RightPaneMode = "host" | "limited";

/** A BB server projects live on. */
export interface ServerNode {
  readonly nodeId: string;
  /** null: the local node, named by the catalogue. */
  readonly name: string | null;
  readonly local: boolean;
  /** `cluster_node.admission`; anything but `admitted` is marked and takes no new work. */
  readonly admission: "admitted" | "draining" | "revoked" | "pending" | "quarantined";
  readonly linkState: "up" | "degraded" | "down" | "unknown";
  /** Last time the node confirmed what is shown of it. */
  readonly confirmedAt: Date | null;
}

/** One `project_binding` row. */
export interface BindingRow {
  readonly bindingId: string;
  /** Sent back as `expectedRev` by unbind and by binding the same pair again. */
  readonly rev: number;
  readonly nodeId: string;
  readonly bbProjectId: string;
  /** `unbound` rows stay in storage; shown only on request. */
  readonly state: "active" | "unbound";
  /** `unavailable`: the BB project is gone, the record stays. */
  readonly refState: "ok" | "unavailable" | "replaced";
  /** Normalised repository address as the server stores it; null: none. */
  readonly repository: string | null;
  readonly path?: string;
}

export interface ProjectRow {
  readonly projectId: string;
  readonly name: string;
  readonly rev: number;
  readonly bindings: readonly BindingRow[];
}

/** One snapshot for the list and the dialog; `nodes` holds the own node, else binding is not offered. P3B-09. */
export interface ProjectsSnapshot {
  readonly nodes: readonly ServerNode[];
  readonly projects: readonly ProjectRow[];
}

/** A BB project of this node that is bound to no project. */
export interface BbProjectCandidate {
  readonly nodeId: string;
  readonly bbProjectId: string;
  readonly name: string;
  /** Set for a pair that was unbound: it can only return to the same project. */
  readonly previous?: { readonly bindingId: string; readonly projectId: string; readonly rev: number } | undefined;
}

/** Identifiers, a name and the expected version: repository facts are never sent by the client. */
export type BindInput = { readonly nodeId: string; readonly bbProjectId: string } & (
  | { readonly projectId: string; readonly expectedRev: number }
  | { readonly newProjectName: string; readonly expectedRev: 0 }
);

export type IntroduceInput = IntroductionFlags & { readonly wishes: readonly string[] } & (
  | { readonly binding: BindInput }
  | { readonly projectId: string; readonly bindingId: string }
);

/** A refusal carries the catalogue key of the command result (ADR-0006 §7). */
export type ProjectsAnswer = { readonly ok: true; readonly introductionRunId?: string } | { readonly ok: false; readonly error: Pick<ResultError, "i18n_key" | "params"> };

/** Per project, from the board read (P4-04b (5)): tasks in phase `work` and whether any open task is blocked. */
export interface ProjectWork {
  readonly projectId: string;
  readonly inWork: number;
  readonly blocked: boolean;
}

export interface ProjectCampaign {
  readonly campaignId: string;
  readonly title: string;
  readonly state: string;
}

export interface ProjectPassportPort {
  read(projectId: string): Promise<{ passport: ProjectPassport; editable: boolean }>;
  save(projectId: string, patch: { check?: string | null; checkOff?: boolean }): Promise<void>;
}

export interface ProjectRulesPort {
  read(projectId: string): Promise<ProjectRules & { readonly editable: boolean }>;
  save(projectId: string, change: RuleEdit): Promise<void>;
}

/** The port of the project list and its dialog; the operations behind it are P3B-09. */
export interface ProjectsPort {
  ideas?(): Promise<{ readonly path: string | null; readonly pipelineIds: readonly string[] }>;
  list(): Promise<ProjectsSnapshot>;
  candidates(): Promise<readonly BbProjectCandidate[]>;
  bind(input: BindInput): Promise<ProjectsAnswer>;
  introduce?(input: IntroduceInput): Promise<ProjectsAnswer>;
  map?(projectId: string): Promise<ProjectMapView & { readonly graph?: CodeGraphViewData }>;
  codeGraph?: CodeGraphSettingsPort;
  scheme?: SchemeViewPort;
  passport?: ProjectPassportPort;
  rules?: ProjectRulesPort;
  mapSettings?(projectId: string, enabled?: boolean): Promise<{ readonly enabled: boolean; readonly editable: boolean }>;
  removeMap?(projectId: string, fingerprint: string): Promise<void>;
  inventory?(bbProjectId: string, flags: IntroductionFlags): Promise<IntroductionPreview>;
  /** Absent: the server does not offer unbinding, so no control for it. */
  unbind?(bindingId: string, expectedRev: number): Promise<ProjectsAnswer>;
  /** The commit each binding of a project was made at (`view.workspace`); null: the binding has none. */
  baseCommits?(projectId: string): Promise<ReadonlyMap<string, string | null>>;
  /** The campaigns of a project (`view.workspace`); absent: the details say nothing about them. */
  campaigns?(projectId: string): Promise<readonly ProjectCampaign[]>;
}

export type { Waiting as WaitingRequest } from "../core/application/view/executor-seen.ts";
import type { Waiting as WaitingRequest } from "../core/application/view/executor-seen.ts";

/** One card of the board. `stageName` is the project's own stage; null until a source for it exists (P4-04). */
export interface BoardTask {
  readonly taskId: string;
  readonly rev: number;
  readonly title: string;
  readonly priority: number;
  readonly project: { readonly id: string; readonly name: string };
  readonly campaign: { readonly id: string; readonly title: string };
  readonly phase: Phase;
  readonly stageName: string | null;
  readonly availability: Availability;
  readonly blockReason: BlockReason | null;
  readonly assignee: { readonly profileId: string; readonly name: string } | null;
  /** The current attempt; `hostId` null: the server decides where it runs. */
  readonly attempt: {
    readonly attemptNo: number;
    readonly executionState: ExecutionState;
    /** «Stopped» without the host's confirmation (D1121). */
    readonly stopUnproven?: boolean;
    /** The launch was withdrawn by the owner before it was sent. */
    readonly withdrawn?: boolean;
    /** The thread answers with a model not assigned: not «unavailable». */
    readonly modelMismatch?: boolean;
    /** The outcome is still on its way: the window reads again by itself (D1136). */
    readonly inFlight?: boolean;
    /** The thread is there and the executor has not acted yet (D1147). */
    readonly awaitingAction?: boolean;
    readonly waiting?: WaitingRequest;
    readonly attention?: "silent" | "failed";
    readonly nodeId: string;
    readonly hostId: string | null;
  } | null;
  /** `null` — прочитать не удалось. */
  readonly reviewComplete: boolean | null;
  readonly evidenceComplete: boolean;
  /** Accepted, or to be accepted, without an automatic check (D1184). */
  readonly withoutCheck?: boolean;
  /** `action` is a machine name; the card shows only the ones it knows. */
  readonly lastEvent: { readonly action: string; readonly at: Date } | null;
  readonly requirementCodes: readonly string[];
  /** An assignment of this task was not kept with the host sent: a launch is closed (P4-05b (3)). */
  readonly hostLost?: boolean;
}

/** What the read could not show as it is: told to the owner as numbers, never silently. */
export interface BoardNotice {
  /** Tasks with a broken link; they are not among the tasks. */
  readonly corruptTasks: number;
  /** Events whose references cannot be read. */
  readonly corruptEvents: number;
  /** All the tasks there are when the answer holds only a part of them, else null. */
  readonly totalTasks: number | null;
}

export interface BoardSnapshot {
  readonly nodes: readonly ServerNode[];
  readonly tasks: readonly BoardTask[];
  readonly notice?: BoardNotice;
}

/** The project counters of the last board read, for the project list (P4-04b (5)). */
export interface WorkFeed {
  get(): readonly ProjectWork[] | undefined;
  subscribe(listener: () => void): () => void;
}

/** The port of the board (P4-04): one snapshot, searched, filtered and ordered here. Read by P4-04b. */
export interface BoardPort {
  load(): Promise<BoardSnapshot>;
  readonly work?: WorkFeed;
  /** Tasks whose outcome the window stopped waiting for (D1136); absent: it never waits. */
  readonly late?: { get(): ReadonlySet<string>; subscribe(listener: () => void): () => void };
}

/** Спрашивает ли сервер что-то: оболочка ждёт этого ответа перед первым чтением (D1219 — самой настройки нет). */
export interface OwnerSetupPort {
  context(): Promise<SessionContextResult>;
}

/** Что нужно перед подтверждением приёмки: контекст подписи фразой и почему окно Mac не показать. */
export interface OwnerSessionPort {
  context(): Promise<SessionContextResult>;
  presence(): Promise<PresenceReason | undefined>;
}

/** Режим подтверждения приёмки (D1204): по умолчанию не спрашивают. */
export type OwnerConfirmMode = "none" | "phrase" | "touchid";
/** Почему окно Mac не показать: сервер не на Mac; нет Touch ID, пароля или сеанса с экраном; программа пакета не та; сбой. */
export type PresenceReason = "not_mac" | "no_device" | "no_program" | "failed";

export interface OwnerConfirmState {
  readonly ok: true;
  readonly mode: OwnerConfirmMode;
  readonly has_phrase: boolean;
  readonly system: { readonly available: true } | { readonly available: false; readonly reason: PresenceReason };
}

export interface ConfirmChange {
  readonly mode: OwnerConfirmMode;
  /** Новая фраза, от 4 знаков, — ровно при `mode: "phrase"`. */
  readonly phrase?: string;
  /** Нынешняя фраза — когда включена фраза и её меняют или выключают. */
  readonly current?: string;
  /** «Забыл фразу»: сервер покажет окно Mac вместо фразы. */
  readonly forgot?: true;
}

export type ConfirmChanged =
  | { readonly ok: true; readonly mode: OwnerConfirmMode }
  | {
    readonly ok: false;
    readonly code:
      | "phrase_too_short" | "unreachable" | "invalid_input" | "confirmation_required" | "confirmation_declined"
      | "presence_unavailable" | "presence_failed" | "confirmation_busy" | "command_id_reused" | "bad_signature" | "owner_locked" | "storage_unavailable" | (string & {});
    /** При `confirmation_required`: чем подтвердить — передать `current` или дождаться окна Mac. */
    readonly method?: "phrase" | "touchid";
    /** При `presence_unavailable`. */
    readonly reason?: PresenceReason;
    /** При `confirmation_busy`: о чём уже спрашивает открытое окно Mac. */
    readonly asking?: string;
    /** При `owner_locked`: мс UTC. */
    readonly lockedUntil?: number;
  };

/**
 * Порт настроек окна. Смена режима действует сразу, перезагрузка не нужна. Окно Mac появляется на экране машины, где работает
 * сервер BB, — при удалённом окне сказать это до нажатия.
 */
export interface OwnerConfirmPort {
  /** Бросает, когда сервер не ответил. */
  read(): Promise<OwnerConfirmState>;
  /** Не бросает: отказ — значением. Пока открыто окно Mac, ответа нет до двух минут. */
  set(change: ConfirmChange): Promise<ConfirmChanged>;
}

export interface OwnerPorts {
  readonly setup: OwnerSetupPort;
  readonly session: OwnerSessionPort;
  readonly confirm: OwnerConfirmPort;
  readonly backup?: BackupPort;
}

/** One command of a card action (P4-05): the shape the server's operations take. */
export interface BoardCommand {
  /** UUIDv7 (ADR-0006 §1): the same while the outcome of the same request is unknown, so it runs once. */
  readonly commandId: string;
  readonly name: "task.create" | "task.update" | "task.transition" | "task.assign" | "review.reject" | "task.archive";
  /** A creation names the campaign and no task; the others name the task. */
  readonly scope: { readonly task: string } | { readonly project: string; readonly campaign: string };
  /** The task revision the user has seen; a creation has none. */
  readonly expectedRev?: number;
  readonly payload: Readonly<Record<string, string>>;
}

/** Which actions the user may take; an action not allowed has no control. */
export interface BoardAllowed {
  readonly create: boolean;
  readonly update: boolean;
  readonly transition: boolean;
  readonly assign: boolean;
  /** Return, cancel and archive (T1552); absent: not offered. */
  readonly manage?: boolean;
}

/** A campaign a task may be created in. */
export interface CreateTarget {
  readonly projectId: string;
  readonly projectName: string;
  readonly campaignId: string;
  readonly campaignTitle: string;
}

/** A pair a task may be assigned to. */
export interface AssignOption {
  readonly profileRevisionId: string;
  readonly profileName: string;
  readonly nodeId: string;
  readonly hostId: string;
}

/** `view.team` (P3B-15): limits, how many places are taken now (null: unknown) and the launch settings. */
export interface TeamView {
  readonly executors: { readonly limit: number | null; readonly live: number | null };
  readonly reviewers: { readonly limit: number | null; readonly live: number | null };
  readonly launch: LaunchValues;
  readonly providers?: readonly { readonly providerId: string; readonly allowed: boolean }[];
  /** Settings whose stored value is not valid. */
  readonly invalid: readonly string[];
}

export interface LaunchValues {
  readonly permissionMode: string;
  readonly allowedProjects: readonly string[];
  readonly attestedProviders: readonly string[];
}

/** `team.limits.set`: `expected` is what the owner was shown; null — no valid stored value was seen. */
export interface LimitsInput {
  readonly executors: number;
  readonly reviewers: number;
  readonly expected: { readonly executors: number | null; readonly reviewers: number | null };
}

/** `launch.settings.set`. */
export interface LaunchInput extends LaunchValues {
  readonly expected: LaunchValues;
}

/** The own node as the command names it: both values are what the diagnostics showed. */
export interface NodeTarget {
  readonly nodeId: string;
  readonly fingerprint: string;
}

/** «Узел» of the diagnostics (P4-14 (9)(а), (б)). */
export interface NodePort {
  /** `node.admit_local`, signed by the owner. */
  admit(input: NodeTarget, commandId: string): Promise<Result>;
  /** The same command with no owner proof: the server must refuse it, and nothing can change. */
  probeUnsigned(input: NodeTarget, commandId: string): Promise<Result>;
}

/** The task keeps an older revision of the profile and this published one can run (T1572); `canReassign: false` — it had an attempt. */
export interface NewerRevision {
  readonly revisionId: string;
  /** The node and the host of the present assignment: `task.assign` repeats them. */
  readonly nodeId: string;
  readonly hostId?: string;
  readonly canReassign: boolean;
}

/**
 * The port of the header of slice S1 (P4-14). The adapter signs a command with the owner's key and sends it under the
 * given command id.
 */
export interface S1Port {
  team(): Promise<TeamView>;
  setTeam(input: LimitsInput, commandId: string): Promise<Result>;
  setLaunch(input: LaunchInput, commandId: string): Promise<Result>;
  /** `view.diagnostics`; the header reads `start` and `hold` of it and trusts neither shape. */
  diagnostics(): Promise<unknown>;
  /**
   * `provider`, `profileId` — of the assigned revision, with `executor_not_attested` only (T1569); an older server names neither.
   * `newer` — with the same refusal, when a published revision of that profile can be taken instead (T1572).
   */
  launchGate(taskId: string): Promise<{
    readonly allowed: boolean; readonly reason: string | null; readonly provider?: string; readonly profileId?: string; readonly newer?: NewerRevision;
  } | null>;
  workspace(projectId: string): Promise<{ readonly spend: number | null }>;
}

/** A campaign of the selected project as the freeze needs it (P4-14 (10)). */
export interface CampaignFreeze {
  readonly campaignId: string;
  readonly title: string;
  readonly frozen: boolean;
  readonly inherited?: boolean;
}

export type ThawScope = { readonly campaign: string } | { readonly project: string } | { readonly node: string };
export type LaunchFreeze = CampaignFreeze | { readonly scope: Exclude<ThawScope, { readonly campaign: string }>; readonly title: string; readonly frozen: true };

/** The protective commands of the header (P4-14): the screen says nothing from the answer, it reads the state again. */
export interface SafetyPort {
  campaigns(projectId: string): Promise<readonly LaunchFreeze[]>;
  freeze(campaignId: string, commandId: string): Promise<Result>;
  thaw(scope: ThawScope, commandId: string): Promise<Result>;
  /** `effects.release` of the own node with the start and the fingerprint the owner was shown. */
  release(input: { readonly bootId: string; readonly pendingHash: string }, commandId: string): Promise<Result>;
}

/** A command of the button of a step (P4-14): the shape the server's operations take. */
export interface StepCommand {
  /** UUIDv7: the same while the server has not settled the same request, so it runs once (D914). */
  readonly commandId: string;
  readonly name: "task.transition" | "criteria.modify" | "task.assign" | "attempt.start" | "check.run" | "review.verify" | "task.accept" | "request_stop" | "review.reject";
  /** Acceptance names the project and the campaign too. */
  readonly scope: { readonly task: string; readonly project?: string; readonly campaign?: string };
  /** The task revision the owner has seen. */
  readonly expectedRev: number;
  readonly payload: unknown;
}

/** The port of the button of a step (P4-14): on the card of the board and in the panel «Задача». */
export interface StepPort extends Pick<S1Port, "diagnostics" | "launchGate"> {
  projectName?(taskId: string): string | undefined;
  /** `view.task` (P4-13): the `value` of its answer, unchanged. */
  task(taskId: string): Promise<unknown>;
  assignOptions(taskId: string): Promise<AssignList>;
  /**
   * The adapter signs the command and sends it under its `commandId` (`createCommandSender` of P4-01c): an answer, or
   * `not_sent` when nothing left the panel. It rejects when there is no answer of a sent command.
   */
  submit(command: StepCommand, options: SubmitOptions): Promise<Sent>;
  /** «Отменить» задачу с прежним тредом (D1212); absent: no cancel. */
  cancel?(taskId: string, stopping?: () => void): Promise<CancelAnswer>;
}

/** Pairs to assign to; `corrupt`: profiles that cannot be read, `total`: all the pairs when these are only a part. */
export type AssignList = readonly AssignOption[] & { readonly corrupt?: number; readonly total?: number; /** They name the node of a pair. */ readonly nodes?: readonly ServerNode[] };

/** The port of the card actions (P4-05); P4-05b wires it. */
/** What «Новая задача → Запустить» (T1550) reads and sends: the ports of the screens whose commands it chains. */
export interface QuickPorts {
  /** Shared by the windows that may repeat each other's commands; absent: each keeps its own. */
  readonly memory?: QuickMemory;
  readonly allowedProviders?: () => Promise<readonly string[]>;
  readonly projects: Pick<ProjectsPort, "list" | "candidates" | "bind">;
  readonly roster: Pick<RosterPort, "options" | "roles" | "agents" | "models" | "createRole" | "createAgent" | "publish">;
  readonly campaign: CampaignFormPort;
  readonly board: Pick<BoardActionsPort, "submit" | "createTargets" | "assignOptions">;
  readonly steps: Pick<StepPort, "task" | "submit">;
}

export interface BoardActionsPort {
  /** Absent: «Создать» opens the form of a task in a campaign that exists. */
  readonly quick?: QuickPorts | undefined;
  submit(command: BoardCommand): Promise<Result>;
  allowed(): Promise<BoardAllowed>;
  createTargets(): Promise<readonly CreateTarget[]>;
  assignOptions(taskId: string): Promise<AssignList>;
  /** Stops the attempt if there is one, waits for BB and then cancels (T1552); absent: no cancel. */
  cancel?(taskId: string, stopping?: () => void): Promise<CancelAnswer>;
}

/** How a cancellation ended; `notStopped` — BB has not confirmed the stop, so the task is not cancelled. */
export type CancelAnswer =
  | { readonly kind: "cancelled" | "notStopped" | "unconfirmed" }
  | { readonly kind: "refused"; readonly error: ResultError | undefined }
  | { readonly kind: "notSent"; readonly reason: Extract<Sent, { kind: "not_sent" }>["reason"] };

/**
 * The answer of a roster command (P4-15). `code` and `params` are the server's own, passed on as they came: the screen
 * reads `params.reason` and the lists in `*_json`. `retryable: false` says the server has kept this refusal, so the
 * next attempt needs a new `commandId`; a lost reply is a rejected promise or the code "unknown".
 */
export type RosterAnswer =
  | { readonly ok: true; readonly id: string; readonly rev: number }
  | { readonly ok: false; readonly code: string; readonly params?: ErrorParams; readonly retryable?: boolean };

export interface NewRole {
  readonly name: string;
  readonly department: string;
  readonly permissions: readonly string[];
}

export interface NewAgent {
  readonly name: string;
  readonly roleId: string;
  readonly model: ModelChoice;
  readonly tools: readonly string[];
  readonly hostId?: string;
}

/** Only what the owner changed: the server carries the rest over from the current revision. */
export interface DraftChange {
  readonly profileId: string;
  readonly roleId?: string;
  readonly model?: ModelChoice;
  readonly tools?: readonly string[];
  readonly hostId?: string;
}

export interface PublishInput {
  readonly profileId: string;
  readonly revisionId: string;
  readonly expectedRev: number;
  /** Exactly the hash and the list the owner was shown. */
  readonly grant?: { readonly contentHash: string; readonly widened: readonly string[] };
  /** Sign with the owner's primary key, not the session: the phrase is asked for this command. */
  readonly byOwnerKey?: boolean;
}

/**
 * Чтения и команды раздела «Агенты» через RPC панели. `commandId` создаёт окно.
 */
export interface RoleResourcesChange extends RoleSelection {
  readonly roleId: string;
  readonly expected: RoleSelection;
}

export interface RoleVersionInput {
  readonly roleId: string;
  readonly expectedVersion: number;
}

export interface RoleEdit extends RoleVersionInput, RoleTexts {
  readonly selected: RoleSelection;
  readonly strict?: boolean;
  readonly builtins?: readonly string[];
  readonly bridge?: readonly string[];
}

export type TrialCheck = { readonly ok: true; readonly hash: string; readonly fingerprint: string; readonly trialId?: string | undefined; readonly warnings?: TrialWarnings | undefined }
  | Extract<RosterAnswer, { ok: false }>;

export interface RosterPort {
  trialOptions?(roleId: string, profileId?: string): Promise<TrialOptions>;
  validateTrial?(input: TrialForm, commandId: string): Promise<TrialCheck>;
  startTrial?(input: TrialRequest, commandId: string): Promise<RosterAnswer>;
  trial?(trialId: string): Promise<TrialStatus>;
  activeTrial?(): Promise<ActiveTrial | null>;
  options(): Promise<RosterOptions>;
  /** null: no source. */
  roles(): Promise<readonly RoleView[] | null>;
  agents(): Promise<readonly AgentView[]>;
  /** null: the catalogue of the node was not read. */
  models(): Promise<readonly ModelChoice[] | null>;
  /** Hosts with a current environment record (the `environment` of the diagnostics, P3C-10); null: not read. */
  hosts(): Promise<readonly string[] | null>;
  roleResources?(roleId: string, projectId?: string): Promise<RoleResources>;
  roleDetails?(roleId: string, projectId?: string): Promise<RoleDetails>;
  saveRole?(input: RoleEdit, commandId: string): Promise<RosterAnswer>;
  copyRole?(input: RoleVersionInput, commandId: string): Promise<RosterAnswer>;
  setRoleResources?(input: RoleResourcesChange, commandId: string): Promise<RosterAnswer>;
  createRole(input: NewRole, commandId: string): Promise<RosterAnswer>;
  createAgent(input: NewAgent, commandId: string): Promise<RosterAnswer>;
  saveDraft(input: DraftChange, expectedRev: number, commandId: string): Promise<RosterAnswer>;
  publish(input: PublishInput, commandId: string): Promise<RosterAnswer>;
  setArchived(input: { readonly profileId: string; readonly expectedRev: number; readonly archived: boolean }, commandId: string): Promise<RosterAnswer>;
}
