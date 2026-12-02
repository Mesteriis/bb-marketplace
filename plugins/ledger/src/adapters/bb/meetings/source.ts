import type { BbPluginApi } from "@get-bb/plugin-sdk";

type CallInput = Parameters<BbPluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"];
import { z } from "zod";
import type { Recording } from "../../../core/meetings/queue.ts";
import type { CalendarHealth, UpcomingEvent } from "./store.ts";

/** The Meetings plugin, read through its public RPC contract only. */
const meetingsPlugin = "meetings";
const TIMEOUT_MS = 10_000;
/** A guard, not a limit of the month: pages of 200 meetings read back to the month's start at most. */
const MAX_PAGES = 500;

/** Why Meetings could not answer, in words for the owner. */
export class MeetingsUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeetingsUnavailable";
  }

  /** Words for the owner about a failed call to Meetings. */
  static explain(error: unknown) {
    if (error instanceof MeetingsUnavailable) return error.message;
    if (error instanceof DOMException && error.name === "TimeoutError") return "Плагин встреч не ответил вовремя.";
    const message = error instanceof Error ? error.message.trim() : "";
    return message && message.length <= 300 ? `Плагин встреч недоступен: ${message}` : "Плагин встреч недоступен.";
  }
}

const summary = z.object({
  id: z.string().min(1).max(200), title: z.string(), createdAt: z.number(),
  recordingStartedAt: z.number().nullable(), endedAt: z.number().nullable(), durationSec: z.number(),
});
const page = z.object({ meetings: z.array(summary), nextBefore: z.number().nullable() });
const detail = z.object({
  meeting: z.object({
    title: z.string().optional(), recordingStartedAt: z.number().nullable(), endedAt: z.number().nullable(),
    durationSec: z.number(), calendarEventKey: z.string().min(1).max(600).nullable().optional(),
  }),
});
const calendar = z.object({
  configured: z.boolean(), feeds: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  upcoming: z.array(z.object({
    key: z.string().min(1).max(600), title: z.string(), startsAt: z.number(), endsAt: z.number().nullable(),
    meetingId: z.string().min(1).max(200).nullable(),
  })),
});
/** Meetings caps its upcoming list at this many events. */
export const upcomingLimit = 100;

export type MeetingDetail = { recording: Omit<Recording, "eventKey"> | null; eventKey: string | null };

export type MeetingsSource = {
  calendar(signal?: AbortSignal): Promise<{ events: UpcomingEvent[]; health: CalendarHealth; problem: string | null }>;
  /**
   * Finished recordings whose meeting was created at or after `since` (epoch ms).
   * `complete` is false when the page guard stopped the reading; `problem` says so.
   */
  recordings(since: number, signal?: AbortSignal): Promise<{
    recordings: Omit<Recording, "eventKey">[]; complete: boolean; problem: string | null;
  }>;
  get(meetingId: string, signal?: AbortSignal): Promise<MeetingDetail>;
};

/** A finished recording, or null when Meetings has nothing to bill. */
function finished(value: z.infer<typeof detail>["meeting"] & { id: string }) {
  const { recordingStartedAt, endedAt, durationSec } = value;
  return recordingStartedAt !== null && endedAt !== null && endedAt > recordingStartedAt && durationSec > 0
    ? { id: value.id, title: value.title ?? "", recordingStartedAt, endedAt, durationSec } : null;
}

export function meetingsSource(plugins: BbPluginApi["sdk"]["plugins"], { maxPages = MAX_PAGES } = {}): MeetingsSource {
  async function call<T>(method: string, input: CallInput, outputSchema: z.ZodType<T>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await plugins.callRpc({ pluginId: meetingsPlugin, method, input, outputSchema,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    } catch (error) {
      signal?.throwIfAborted();
      throw new MeetingsUnavailable(MeetingsUnavailable.explain(error));
    }
  }
  return {
    async calendar(signal) {
      const status = await call("calendar.status", null, calendar, signal);
      return {
        events: status.upcoming.map(({ key, title, startsAt, endsAt, meetingId }) => ({ key, title, startsAt, endsAt, meetingId })),
        health: {
          truncated: status.upcoming.length >= upcomingLimit,
          healthy: status.configured && status.lastError === null, feeds: status.feeds,
        },
        problem: status.lastError ? `Календарь встреч не обновился: ${status.lastError.slice(0, 300)}` : null,
      };
    },
    async recordings(since, signal) {
      const recordings: Omit<Recording, "eventKey">[] = [];
      let before: number | null = null;
      for (let index = 0; index < maxPages; index++) {
        const { meetings, nextBefore }: z.infer<typeof page> = await call("meetings.list", { filter: "past", limit: 200, before }, page, signal);
        for (const meeting of meetings) {
          const recording = finished(meeting);
          if (recording && meeting.createdAt >= since) recordings.push(recording);
        }
        // Pages run from new to old: once a page reaches before `since`, the rest is older.
        if (nextBefore === null || meetings.some(meeting => meeting.createdAt < since)) {
          return { recordings, complete: true, problem: null };
        }
        before = nextBefore;
      }
      return { recordings, complete: false,
        problem: "Плагин встреч: список встреч слишком длинный, записи старше прочитанных не показаны." };
    },
    async get(meetingId, signal) {
      const { meeting } = await call("meetings.get", { id: meetingId }, detail, signal);
      return { recording: finished({ ...meeting, id: meetingId }), eventKey: meeting.calendarEventKey ?? null };
    },
  };
}
