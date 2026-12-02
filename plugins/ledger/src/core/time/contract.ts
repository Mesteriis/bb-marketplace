import { z } from "zod";

export const id = z.string().trim().min(1).max(200);
export const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const seconds = z.number().int().min(1).max(31_536_000);
const comment = z.string().max(4000);
const jiraIssue = z.object({ instance: id, issueKey: id }).strict();
export const target = z.object({ projectId: id, contractId: id, taskId: id, jira: jiraIssue.nullable() }).strict();
const draftInput = { id, taskId: id, projectId: id.optional(), contractId: id.optional(), comment };
export const entry = z.object({
  id, target, startedAt: instant, seconds: seconds.nullable(), comment,
  source: z.enum(["manual", "timer", "meeting"]),
  sourceId: id.nullable(),
  state: z.enum(["running", "draft", "unknown", "submitted"]),
  remoteId: id.nullable(),
}).strict();

export const remoteWorklog = jiraIssue.extend({
  remoteId: id, correlationId: id.nullable(), updatedAt: z.number().int().nonnegative(),
  startedAt: instant, seconds,
}).strict();

export const calendarEntry = z.object({
  day, startedAt: instant.nullable(), seconds: seconds.nullable(),
  origin: z.enum(["ledger", "jira", "mactower"]), state: entry.shape.state,
  target: target.nullable(), localId: id.nullable(), remoteId: id.nullable(), jira: jiraIssue.nullable(),
  needsReview: z.boolean(), assignmentTargets: z.array(target).optional(),
}).strict();

export const timeSchemas = {
  "time.manual": { input: z.object({ ...draftInput, startedAt: instant, seconds }).strict(), output: entry },
  "time.timerStart": { input: z.object(draftInput).strict(), output: entry },
  "time.timerStop": { input: z.object({ id }).strict(), output: entry },
  /**
   * Write a meeting as a draft: a recording (`meetingId`) or a calendar event
   * (`eventKey`). Minutes default to the recording rounded up, or to the
   * schedule, which needs `confirmed`. Each meeting is written once.
   */
  "time.meeting": {
    input: z.object({
      ...draftInput, comment: comment.default(""), meetingId: id.optional(), eventKey: z.string().min(1).max(600).optional(),
      minutes: z.int().min(1).max(1440).optional(), confirmed: z.boolean().optional(),
    }).strict().refine(value => value.meetingId !== undefined || value.eventKey !== undefined,
      { message: "Укажите запись или событие календаря." }),
    output: entry,
  },
  "time.submit": { input: z.object({ id }).strict(), output: entry },
  "time.recover": { input: z.object({ id }).strict(), output: entry },
  "time.assign": {
    input: jiraIssue.extend({ remoteId: id, taskId: id, projectId: id, contractId: id.optional(), day }).strict(),
    output: target,
  },
  "time.calendar": {
    input: z.object({ view: z.enum(["today", "month"]), anchor: day.optional() }).strict(),
    output: z.object({
      from: day, through: day, entries: z.array(calendarEntry),
      totalSeconds: z.number().int().nonnegative(), readyToClose: z.boolean(), jiraComplete: z.boolean().optional(),
      /** Jira instances behind `jiraComplete: false`; absent when the cause cannot be attributed to instances. */
      // Registry labels, not identifiers: a stored instance name outside the identifier format must not break the answer.
      jiraIncomplete: z.array(z.string().min(1).max(500)).optional(),
    }).strict(),
  },
} as const;

export type Target = z.infer<typeof target>;
export type Entry = z.infer<typeof entry>;
export type CalendarEntry = z.infer<typeof calendarEntry>;
export type RemoteWorklog = z.infer<typeof remoteWorklog>;
export type JiraIssue = z.infer<typeof jiraIssue>;
export type Window = { from: string; through: string };
export type JiraPosition =
  | { status: "current"; worklog: RemoteWorklog }
  | { status: "missing" | "unconfigured" };

export type JiraTime = {
  /** All active worklogs in the civil date window, including work entered outside BB. */
  list(window: Window, signal?: AbortSignal): Promise<RemoteWorklog[]>;
  /**
   * Like `list`, but one failing instance does not hide the others: its
   * worklogs are absent and the instance is named in `unavailable`.
   */
  listPartial?(window: Window, signal?: AbortSignal): Promise<{ worklogs: RemoteWorklog[]; unavailable: string[] }>;
  /** Read a known identity beyond the calendar window. A failed request rejects. */
  lookup?(instance: string, remoteId: string, signal?: AbortSignal): Promise<JiraPosition>;
  /** Persist the correlation ID in Jira with the worklog, in the same write. */
  submit(draft: {
    id: string; jira: JiraIssue; startedAt: string; seconds: number; comment: string;
  }, signal?: AbortSignal): Promise<RemoteWorklog>;
};
export type ResolveTarget = (query: { day: string; taskId?: string; jira?: JiraIssue }) => readonly Target[];
