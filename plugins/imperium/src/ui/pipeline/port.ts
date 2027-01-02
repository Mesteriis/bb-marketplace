import type { ReviewFinding } from "../../core/domain/review-finding.ts";
import type { readRunView } from "../../core/application/view/pipeline-read.ts";
import type { CheckDigest } from "../../core/domain/check-digest.ts";
import type { QualityReport } from "../../core/domain/quality-report.ts";
import type { SchemeDiff } from "../../core/domain/project-scheme.ts";
import type { SchemeConflict } from "../../core/domain/scheme-proposal.ts";
import type { ChangeBudget } from "../../core/domain/card-scope.ts";
import type { RequirementChoice } from "../../core/domain/requirement-choice.ts";
import type { PipelineChange } from "../../core/domain/pipeline-change.ts";
import type { RunRequirements } from "../../core/domain/requirement-proof.ts";
import type { AttemptRoleObservation } from "../../core/domain/role-observation.ts";
import type { AttemptRoleVersion } from "../../core/domain/role-versions.ts";
import type { PipelineForecastsView } from "../../core/application/forecast/pipeline-view.ts";
import type { CardInteraction, InteractionAnswer, InteractionAnswerResult } from "../../core/application/transports/card-interactions.ts";
import type { AttemptView } from "../../core/application/view/pipeline-attempts.ts";
import type { MeasuredAttempt, RunUsage, UsageTotals } from "../../core/application/view/pipeline-usage.ts";
import type { PanelCommand } from "../owner/command-sender.ts";
import type { QualityStep } from "../../core/domain/pipeline-checks.ts";
export type QualityView = Omit<QualityReport, "base" | "head">;
export type Model = { providerId: string; modelId: string };
export type Role = { roleId: string; roleTitle: string; model: Model; needsModel?: boolean };
export type Stage = {
  key: string;
  title: string;
  kind: "agent" | "plan" | "fanout" | "owner";
  decision?: "new-project" | "existing-project";
  live?: Role & { returns: number; cardMinutes: number };
  source?: string;
  roles: Role[];
  permissionMode: "full" | "auto" | "accept-edits";
  parallel: number;
  produces: string | null;
  verify: (QualityStep | { kind: "commands" } | ({ kind: "agent" } & Role))[];
  waitOwner: boolean;
  returns: number;
  cardMinutes: number;
  readonly changeBudget?: ChangeBudget;
};
export type PipelineRow = {
  pipelineId: string;
  name: string;
  state: "active" | "archived";
  version: number;
  stageCount: number;
  builtinNewer?: boolean;
  activeRuns: number;
};
export type BuiltinGap = {
  reason: "catalog_unavailable" | "model_unavailable" | "rights_outside_template" | "storage_unavailable";
  missing: string[];
};
export type PipelineCatalog = { pipelines: PipelineRow[]; builtin: BuiltinGap | null; builtinGaps?: (BuiltinGap & { pipelineId: string })[] };
export type Definition = Omit<PipelineRow, "stageCount" | "activeRuns"> & {
  versions: number[];
  stages: Stage[];
  limits: { cards: number; runHours: number };
};
export type RunRow = {
  source?: "owner" | "chat" | "cli" | "review";
  thread?: {nodeId:string;threadId:string} | null;
  review?: { runId: string; cardId: string } | null;
  reference?: string;
  runId: string;
  title: string;
  projectId: string;
  projectName: string;
  pipelineId: string;
  pipelineName: string;
  version: number;
  state: "backlog" | "running" | "paused" | "waiting_owner" | "stopped" | "done";
  stageKey: string;
  stageTitle: string;
  finishStarted?: true;
  finishStartedDone?: true;
  finishStartedBlocked?: string;
  waitingCards?: number;
  productChoice?: true;
  accepted: number;
  total: number;
  now: { kind: "planned" | "working" | "waiting_slot" | "rework" | "checking" | "waiting_owner" | "paused" | "stopped" | "done"; cardNo?: number };
};
export type Action = "choose" | "accept_merge" | "accept_keep" | "return" | "repeat" | "resume" | "stop" | "open_thread" | "show_as_is" | "allow_protected" | "return_protected";
export type Waiting = {
  since: number;
  reason:
    | "finish_started_done"
    | "finish_started_blocked"
    | "main_thread_closed"
    | "profile_missing"
    | "stage_ready"
    | "step_refused"
    | "introduction_binding_lost"
    | "run_stalled"
    | "change_damaged"
    | "protected_paths"
    | "check_cancelled"
    | "command_unavailable"
    | "cards_waiting"
    | "merge_filter"
    | "result_ready"
    | "returns_exceeded"
    | "report_blocked"
    | "permission_pending"
    | "thread_failed"
    | "silent"
    | "plan_rejected"
    | "limit_cards"
    | "limit_time"
    | "conflict_unresolved"
    | "reconcile_question";
  cardId: string | null;
  params: Record<string, string | number | string[]>;
  actions: Action[];
};
type RunEvidence = Pick<NonNullable<ReturnType<typeof readRunView>>["run"], "projectCheck" | "ruleChecks" | "ruleOffers" | "outsideReview">;

export type Run = RunRow & RunEvidence & {
  mainThread: { nodeId: string; threadId: string } | null;
  prompt: string | null;
  startedAt: number | null;
  endedAt: number | null;
  limits: Definition["limits"];
  rev: number;
  branch: string;
  text: string;
  permissionMode: Stage["permissionMode"];
  projectChoice?: { readonly brief: string; readonly objections: readonly string[]; readonly productPath?: string; readonly compare?: string | null; readonly trial?: string | null } | null;
  links?: { readonly parentRunId: string | null; readonly childRunId: string | null };
  decision?: { readonly choice: "use" | "fork" | "absorb" | "own" | "decline"; readonly note: string | null } | null;
  resultHead: string | null;
  result: null | "merged" | "branch_kept";
  mergeUnconfirmed?: boolean;
  mergeAfterDecision?: boolean;
  previousCardFailures?: readonly { no: number; title: string; names: readonly string[]; reviewed: boolean }[];
  schemeProposal?: { readonly diff: SchemeDiff; readonly ids: readonly string[]; readonly conflicts: readonly SchemeConflict[];
    readonly reasons?: Readonly<Record<string, string>> };
  waiting: Waiting | null;
  note: string | null;
  leftovers: readonly { cardId: string; no: number; path: string; files: number }[];
};
export type StageMark = Pick<Stage, "key" | "title" | "kind" | "parallel"> & {
  note: string | null;
  roleTitle: string;
  state: "done" | "current" | "ahead" | "skipped";
};
export type UsageAttempt = AttemptView & Partial<Pick<MeasuredAttempt, "reading" | "unusual" | "comparison" | "roleTitle">>;
export type Card = {
  scopeNotice?: string;
  schemeNotice?: string;
  schemeUnchecked?: string;
  attempts?: readonly UsageAttempt[];
  usage?: UsageTotals | null;
  modelOverride?: Model | null;
  modelOffer?: Model;
  modelOfferRefusal?: "profile_unavailable" | "verifier_same_model";
  threadHistory?: readonly string[];
  waitingForSlot: boolean;
  heldForFinishStarted?: true;
  waitingForMain?: true | "branch_unavailable" | "thread_list_unavailable";
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  cardId: string;
  rev: number;
  no: number;
  title: string;
  what: string;
  kind: "work" | "conflict" | "summary";
  stageKey: string;
  label: string | null;
  state: "new" | "work" | "commands" | "quality" | "review" | "test" | "rework" | "merging" | "accepted" | "waiting_owner" | "cancelled";
  round: number;
  returns: { used: number; limit: number };
  holder: {
    kind: "author" | "reviewer" | "tester" | "commands" | "quality" | "merge";
    roleTitle: string | null;
    model: Model | null;
    threadRef: { nodeId: string; threadId: string } | null;
  } | null;
  after: string[];
  blocks: string[];
  waiting: Waiting | null;
  /** Провайдер, чей лимит держит пуски и тем самым эту карточку. */
  heldBy: string | null;
  steps: {
    taskId?:string; step?:number; checkRunId?:string; verifyTaskId?:string; attemptId?:string;
    threadRef?:{nodeId:string;threadId:string}|null;
    startedAt: number | null;
    endedAt: number | null;
    kind: "author" | "commands" | "quality" | "review" | "test" | "architecture";
    round: number;
    state: "queued" | "running" | "pass" | "fail" | "unmeasured";
    text: string | null;
    quality?: QualityView;
    previousFailures?: readonly string[];
    commands?: { criterionId?:string; command: string; exitCode: number | null; timedOut: boolean; tail: string; durationMs: number; digest?: CheckDigest }[];
  }[];
};
export type ProofCommit = {sha:string; parent:string|null; subject:string; files:string[]; truncated:boolean};
export type LiveShotRead = (runId: string, shotId: string) => Promise<{ id: string; png: string; sha256: string }>;
export type Snapshot = {
  productQuestion?: { id: string; rev: number; head: string; groups: RequirementChoice[];
    baseline?: readonly { id: string; title: string; check: string | null; expected: string | null }[];
    assumptions?: readonly string[] } | null;
  requirementAssumptions?: readonly string[];
  changes?: readonly PipelineChange[];
  changeIntakeIssue?: { code: "thread_history_unavailable"; threadId: string } | null;
  requirements?:RunRequirements; now: number; receivedAt?: number; run: Run; stages: StageMark[]; cards: Card[]; attempts?: readonly UsageAttempt[]; usage?: RunUsage | null };
export type Changes = { seq: number; runs: string[]; pipelines: boolean; list: boolean };
export type Draft = Omit<PanelCommand, "commandId">;
export type Answer =
  { ok: true; id?: string; mergeAuthor?: string } | { ok: false; code: string; params?: Record<string, unknown> };
export type ProjectGroup = { id: string; name: string; archivedAt: number | null; projectIds: readonly string[] };
export type WorkspaceGroups = { available: boolean; installed: boolean; groups: readonly ProjectGroup[] };

export type RequestDeletionRow = {
  id: string; project: string | null; projectTitle: string; title: string; cards: number; state: string; createdAt: number;
};
export type RequestDeletionQuery = { ids?: readonly string[]; projectId?: string; projectIds?: readonly string[] };
export type RequestDeletionPreview = { rows: RequestDeletionRow[]; fingerprint: string };
export interface RequestDeletionPort {
  preview(query: RequestDeletionQuery): Promise<RequestDeletionPreview>;
  apply(ids: readonly string[], fingerprint: string): Promise<{ deleted: number }>;
}

export interface PipelinePort {
  deletion?: RequestDeletionPort;
  roleAttempt?(taskId: string, attemptId: string): Promise<{ observation: AttemptRoleObservation; version: AttemptRoleVersion | undefined } | null>;
  forecasts?(runIds: string[], detailRunId?: string): Promise<PipelineForecastsView>;
  cardInteractions?(runId: string, cardId: string, checking?: string[]): Promise<CardInteraction[]>;
  reviewFindings?(runId: string, cardId: string): Promise<readonly ReviewFinding[]>;
  answerInteraction?(answer: InteractionAnswer): Promise<InteractionAnswerResult>;
  groups?(): Promise<WorkspaceGroups>;
  cards?(projectId?: string, projectIds?: readonly string[]): Promise<ProjectView>;
  subscribe(fn: (reset?: boolean) => void): () => void;
  changes(since: number | null): Promise<Changes>;
  runs(projectId?: string, projectIds?: readonly string[]): Promise<RunRow[]>;
  commit?(runId:string, proofKey:string):Promise<ProofCommit>;
  liveShot?: LiveShotRead;
  run(runId: string): Promise<Snapshot>;
  pipelines(): Promise<PipelineCatalog>;
  pipeline(pipelineId: string, version?: number, builtin?: boolean): Promise<Definition>;
  send(command: Draft): Promise<Answer>;
}

type Origin = Pick<RunRow, "runId" | "projectId" | "projectName"> & { runTitle: string };
export type ProjectCard = Omit<Card, "steps" | "what" | "blocks"> & Origin & { runState?: RunRow["state"]; runRev?: number; runSeq?: number };
export type Idea = Pick<RunRow, "runId" | "projectId" | "projectName" | "title" | "pipelineId" | "pipelineName"> & {
  rev: number; text: string; createdAt: number; source: "owner" | "chat" | "cli" | "review";
  thread: { nodeId: string; threadId: string } | null;
  review?: { runId: string; cardId: string } | null;
  reference?: string;
};
export type ProjectView = {
  cards: ProjectCard[];
  paused?: (Origin & { rev: number } & Pick<RunRow, "finishStartedDone" | "finishStartedBlocked">)[];
  doneTotal?: number;
  otherQuestions?: number;
  ideas: Idea[];
  questions: (Origin & { rev: number; waiting: Waiting })[];
  now: number;
};
