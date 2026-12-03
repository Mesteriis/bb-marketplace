import { z } from "zod";
import { entry, id, target } from "../time/contract.ts";
import { maxMinutes } from "./queue.ts";

/** Meetings keys an occurrence by UID or Google event id plus its time; it accepts up to 600 characters. */
export const eventKey = z.string().min(1).max(600);
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const meetingTaskKey = z.string().regex(/^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,9}$/);
export const minutes = z.int().min(1).max(maxMinutes);

const match = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("matched"), source: z.enum(["manual", "series", "issueKey"]), target }).strict(),
  z.object({ kind: z.literal("ambiguous"), candidates: z.array(target) }).strict(),
  z.object({ kind: z.literal("unassigned") }).strict(),
]);

export const queueItem = z.object({
  eventKey: eventKey.nullable(),
  eventKeys: z.array(eventKey),
  /** Event keys and the recording id: any of them names this meeting in bindings, skips and writes. */
  subjects: z.array(eventKey),
  meetingId: id.nullable(),
  series: eventKey.nullable(),
  title: z.string(),
  day: z.iso.date(),
  startedAt: z.iso.datetime(),
  minutes: z.int().positive().nullable(),
  recorded: z.boolean(),
  state: z.enum(["cancelled", "submitted", "skipped", "upcoming", "unassigned", "ambiguous", "recordingUnavailable", "needsReview", "ready"]),
  match,
  entry: z.object({ id, state: entry.shape.state }).strict().nullable(),
}).strict();

/** A binding or skip names a meeting by its event key, or by its recording id when it has no event. */
const subject = eventKey;
const binding = { taskId: id, projectId: id, contractId: id.optional() };
const empty = z.object({}).strict();
const task = z.object({ key: meetingTaskKey, title: z.string().trim().min(1).max(200) }).strict();

export const meetingSchemas = {
  "time.meetingQueue": {
    input: z.object({ month }).strict(),
    output: z.object({
      month, items: z.array(queueItem),
      /** The accounting time zone the queue's days are counted in; starts are shown in it too. */
      timeZone: z.string().optional(),
      /** Why the queue may be incomplete: Meetings unreachable or its calendar failing. Empty when complete. */
      problems: z.array(z.string()),
    }).strict(),
  },
  "time.meetingBind": {
    input: z.object({ scope: z.enum(["meeting", "series"]), subject, ...binding }).strict(),
    output: empty,
  },
  "time.meetingUnbind": { input: z.object({ scope: z.enum(["meeting", "series"]), subject }).strict(), output: empty },
  "time.meetingSkip": { input: z.object({ subject, skipped: z.boolean() }).strict(), output: empty },
  /** Return an occurrence marked as taken off the calendar to the queue. */
  "time.meetingReinstate": { input: z.object({ subject }).strict(), output: empty },
  "time.meetingTasks": { input: z.object({ projectId: id }).strict(), output: z.object({ tasks: z.array(task) }).strict() },
  "time.meetingTaskAdd": {
    input: task.extend({ projectId: id }).strict(), output: z.object({ tasks: z.array(task) }).strict(),
  },
  "time.meetingTaskRemove": {
    input: z.object({ projectId: id, key: meetingTaskKey }).strict(), output: z.object({ tasks: z.array(task) }).strict(),
  },
} as const;

export type QueueItemView = z.infer<typeof queueItem>;
