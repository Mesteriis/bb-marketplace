// Порт правой панели (P4-06). Настоящие чтения подставляет P4-06b (`ui/rpc/right-pane.ts`); решений в срезе S1 нет.
// Типы закрытые — по карточке; строки разделов готовит чтение, своих правил у вкладки нет.
import type { AttemptRoleVersion } from "../../core/domain/role-versions.ts";
import type { AttemptRoleObservation } from "../../core/domain/role-observation.ts";
import type { BlockReason, ExecutionState } from "../../core/i18n/index.ts";

export interface SectionRow {
  readonly id: string;
  readonly title: string;
  readonly note: string | null;
}

export interface AttemptRow {
  readonly attemptId: string;
  readonly attemptNo: number;
  readonly roleVersion?: AttemptRoleVersion;
  readonly roleObservation?: AttemptRoleObservation;
  readonly executionState: ExecutionState;
  /** «Stopped», but the host has not confirmed it: the thread may still work (D1121). */
  readonly stopUnproven?: boolean;
  /** «Infrastructure failure» that is the owner's own withdrawal of the launch. */
  readonly withdrawn?: boolean;
  /** null: nobody is assigned; "unknown": the source does not say who ran this attempt. */
  readonly assignee: { readonly profileId: string; readonly name: string } | "unknown" | null;
  readonly nodeId: string;
  /** null: the server decides where it runs. */
  readonly hostId: string | null;
  readonly replaced: boolean;
  readonly threadRef: { readonly nodeId: string; readonly threadId: string } | null;
  /** The thread is on this node, so BB here can open it (D1193). Absent: another node's, or the own node is unread. */
  readonly ownThread?: true;
}

/** A report of the executor (level `claimed`). */
export interface ReportRow {
  readonly id: string;
  readonly summary: string | null;
  readonly result: string;
  readonly executor: string | null;
  readonly at: number;
  /** The text of the report cannot be read from the journal. */
  readonly corrupt: boolean;
  /** A report of an earlier attempt, not of the current one (T1564). */
  readonly previous?: true;
}

/** `null` in a section — «Нет данных»; an empty list — «Пусто». */
export interface TaskDetails {
  readonly taskId: string;
  readonly rev: number;
  readonly title: string;
  readonly attempts: readonly AttemptRow[];
  /** The open questions that hold this task; null: the queue has not been read. */
  readonly questions: readonly AttentionItem[] | null;
  /** The queue of the project was cut: a question of this task may be missing. */
  readonly questionsCut: boolean;
  readonly questionsError?: "projection_invalid";
  readonly reports: readonly ReportRow[] | null;
  readonly requirements: readonly SectionRow[] | null;
  readonly context: readonly SectionRow[] | null;
  readonly history: EventPage | null;
  readonly checks: readonly SectionRow[] | null;
  readonly artifacts: readonly SectionRow[] | null;
  /** How many records of the task could not be read. */
  readonly corrupt: number;
  /** Some list holds more rows than are shown. */
  readonly truncated: boolean;
}

export interface Candidate {
  readonly nodeId: string;
  readonly threadId: string;
}

export interface AttentionItem {
  readonly id: string;
  readonly dedupeKey: string;
  readonly rev: number;
  readonly kind: "question" | "reconcile" | "pipeline";
  readonly text: string;
  readonly options: readonly { readonly id: string; readonly label: string; readonly consequence: string }[];
  readonly recommendedOptionId: string | null;
  readonly blockedTaskIds: readonly string[];
  readonly dangerous: boolean;
  readonly source: string;
  readonly reconcile: {
    readonly intentId: string;
    readonly intentKind: "spawn" | "send";
    readonly openedSeq: number;
    readonly candidates: readonly Candidate[];
    readonly advisory: boolean;
  } | null;
  /** A question of a pipeline run: it is answered in the run's window. */
  readonly pipeline?: {
    readonly runId: string;
    readonly cardId: string | null;
    readonly reason: string;
  };
}

export interface Overview {
  readonly confirmed: number;
  readonly total: number;
  readonly blockers: readonly { readonly taskId: string; readonly title: string; readonly blockReason: BlockReason }[];
}

export interface EventRow {
  /** Local order of the journal; the source's clock never reorders. */
  readonly seq: number;
  readonly originNodeId: string;
  readonly clustered: boolean;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly action: string;
  readonly reason: string | null;
  readonly sourceTs: number | null;
  readonly receivedTs: number | null;
  readonly confidence: string;
  readonly ownerLevel?: "advisory" | "owner_secret";
}

/**
 * BB's side of an executor's thread (T1553): `open` shows it beside the panel; `waits` — the agent is blocked on the
 * owner there. A hook: each shown thread calls it.
 */
export type UseExecutorThread = (threadId: string) => { readonly waits: boolean; open(): void };

export interface EventPage {
  readonly rows: readonly EventRow[];
  /** Journal records that could not be read. */
  readonly corrupt: number;
  /** Older records exist and are not shown. */
  readonly more: boolean;
}

export interface AttentionPage {
  readonly items: readonly AttentionItem[];
  readonly more: boolean;
}

/** A refused read: the code of the server's answer, or of its absence. The tab words it. */
export class ReadRefusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export type Decision = "bind" | "forged" | "cancel" | "retry" | "delivered";

/** Body of `reconcile.resolve` (P3D-03b); `thread_ref` only with `bind`. */
export interface ResolveBody {
  readonly intent_id: string;
  readonly decision: Decision;
  readonly thread_ref?: Candidate;
}

export type CommandReply = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** A port without `overview`, `answer` or `resolve` shows the queue and offers nothing to do with it. */
export interface RightPanePort {
  task(taskId: string): Promise<TaskDetails>;
  attention(projectId: string | null): Promise<AttentionPage>;
  overview?(projectId: string | null): Promise<Overview>;
  events(projectId: string | null): Promise<EventPage>;
  answer?(itemId: string, optionId: string, expectedRev: number): Promise<CommandReply>;
  resolve?(expectedRev: number, body: ResolveBody): Promise<CommandReply>;
}
