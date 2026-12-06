// Ports: what the core needs from its host. Each host supplies adapters.
import type { Board, Column, Connection, Task } from "./model.ts";
import type { TaskRun, TimeEntry, WorklogRecord } from "./lifecycle.ts";
import type { CommentDraft } from "./jira-comments.ts";
import type { WriteLogEntry } from "./write-approval.ts";
import type { HumanStep } from "./human-steps.ts";

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  newId(): string;
}

/** Synchronous persistence. The BB adapter is better-sqlite3; a Tauri host
 * could be a Rust command returning rows. */
export interface TaskStore {
  transaction<T>(fn: () => T): T;

  listBoards(): Board[];
  getBoard(id: string): Board | null;
  saveBoard(board: Board): void;
  /** Cascades to the board's columns and tasks. */
  deleteBoard(id: string): void;

  listColumns(boardId: string): Column[];
  /** Replaces the board's columns (idempotent within a transaction). */
  saveColumns(boardId: string, columns: Column[]): void;

  listTasks(boardId: string): Task[];
  getTask(id: string): Task | null;
  saveTask(task: Task): void;
  deleteTask(id: string): void;

  listConnections(): Connection[];
  getConnection(id: string): Connection | null;
  saveConnection(connection: Connection): void;
  deleteConnection(id: string): void;
}

/** Stores one secret (API token / personal access token) per connection. The
 * core never persists the plain secret; it is read back only while a request
 * is built. */
export interface CredentialStore {
  put(connectionId: string, secret: string): void;
  get(connectionId: string): string | null;
  delete(connectionId: string): void;
}

// ---- Take-into-work lifecycle ports ----

/** One span of time during which a run's agent thread was working. */
export interface ActivityInterval {
  startedAtIso: string;
  /** null while the thread is still working. */
  endedAtIso: string | null;
}

/** Persists task runs, pending time entries and worklogs across restarts. */
export interface LifecycleStore {
  saveRun(run: TaskRun): void;
  deleteRun(id: string): void;
  getRun(id: string): TaskRun | null;
  listRunsForTask(taskId: string): TaskRun[];
  getRunByThread(threadId: string): TaskRun | null;
  saveTimeEntry(entry: TimeEntry): void;
  getTimeEntry(id: string): TimeEntry | null;
  getTimeEntryByRun(runId: string): TimeEntry | null;
  listPendingTimeEntries(): TimeEntry[];
  saveWorklog(worklog: WorklogRecord): void;
  listWorklogsForTask(taskId: string): WorklogRecord[];
  /** Worklogs whose start lies in [fromIso, toIso), for every task. */
  listWorklogsBetween(fromIso: string, toIso: string): WorklogRecord[];
  /** Atomically marks a run completed and inserts its (unique) time entry. */
  claimCompletion(runId: string, completed: TaskRun, entry: TimeEntry): { claimed: boolean; existingEntry: TimeEntry | null };
  /** Durable pending -> submitting claim, persisting the exact submitted values. */
  claimSubmission(entryId: string, durationSeconds: number, comment: string): boolean;
  failSubmission(entryId: string, state: "failed" | "unknown"): void;
  /** Atomically persists the worklog and marks the entry submitted. */
  completeSubmission(entryId: string, submitted: TimeEntry, worklog: WorklogRecord): void;
  recoverSubmittingEntries(): number;
  recoverProvisioningRuns(): number;
  listTimeEntriesByTask(taskId: string): TimeEntry[];
  /** Starts a working interval; a no-op while one is already open for the run. */
  openActivity(runId: string, startedAtIso: string): void;
  /** Ends the run's open interval; a no-op when none is open. */
  closeActivity(runId: string, endedAtIso: string): void;
  listActivity(runId: string): ActivityInterval[];
  /** Runs that currently have an open working interval. */
  listOpenActivityRunIds(): string[];
}

/** Asks the host whether a thread is working right now. */
export interface ThreadActivityProbe {
  /** undefined when the status cannot be determined. */
  isWorking(threadId: string): Promise<boolean | undefined>;
}

/** Lists projects the owner can take work into. */
export interface ProjectProvider {
  listProjects(): Promise<{ id: string; name: string }[]>;
}

/** Creates a worktree/branch and a new agent thread in one step. */
export interface RunSpawner {
  spawn(input: {
    projectId: string;
    branchName: string;
    title: string;
    prompt: string;
    metadata: Record<string, string>;
  }): Promise<{ threadId: string; environmentId: string | null; branchName: string | null }>;
  /** Reconciles a possibly-spawned thread by runId: an object when found, null
   * when provably absent, undefined when it cannot be determined. */
  reconcile(runId: string, projectId: string): Promise<{ threadId: string; environmentId: string | null; branchName: string | null } | null | undefined>;
}

/** Submits a remote worklog (Jira Cloud/Server). Local tasks store locally. */
export interface WorklogSink {
  submitRemoteWorklog(input: {
    connectionId: string;
    issueKey: string;
    durationSeconds: number;
    comment: string;
    startedAtIso: string;
  }): Promise<{ id: string }>;
}

/** Persists comment drafts that wait for the owner to post them to Jira. */
export interface CommentDraftStore {
  saveDraft(draft: CommentDraft): void;
  getDraft(id: string): CommentDraft | null;
  listDraftsByTask(taskId: string): CommentDraft[];
  /** Durable pending|failed -> submitting claim before any POST; false when already claimed or finished. */
  claimDraft(id: string): boolean;
  finishDraft(id: string, state: "submitted" | "failed" | "unknown", remoteId: string | null, atIso: string): void;
  deleteDraft(id: string): void;
  /** A restart cannot know whether an in-flight POST went through: submitting becomes unknown. */
  recoverSubmittingDrafts(): number;
}

/** Append-only journal of writes to external systems. */
export interface WriteLog {
  add(entry: WriteLogEntry): void;
  listByTask(taskId: string): WriteLogEntry[];
}

/** Persists the steps agents asked the owner to do. */
export interface HumanStepStore {
  save(step: HumanStep): void;
  get(taskId: string): HumanStep | null;
  countWaitingByThread(threadId: string): number;
  /** Durable waiting -> done claim; false when the step is not waiting. */
  claimDone(taskId: string, atIso: string, note: string | null): boolean;
  setNotified(taskId: string): void;
}

/** Puts a message in a BB thread (agent-only text that wakes an idle thread). */
export interface ThreadMessenger {
  send(threadId: string, text: string): Promise<void>;
}

/** Small key-value state of the plugin (for example when the owner last looked at the updates). */
export interface StateStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}
