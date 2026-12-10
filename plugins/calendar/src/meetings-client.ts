import { z } from "zod";

const meetingSummarySchema = z.object({ id: z.string(), title: z.string(), status: z.string(), source: z.string().optional(), platform: z.string().optional(), url: z.string().optional(), createdAt: z.number(), startedAt: z.number().nullable(), recordingStartedAt: z.number().nullable(), endedAt: z.number().nullable(), durationSec: z.number() }).passthrough();
const segmentSchema = z.object({ id: z.number().int(), start: z.number(), end: z.number(), speakerKey: z.string(), speaker: z.string(), source: z.string(), text: z.string() }).strict();
const listSchema = z.object({ meetings: z.array(meetingSummarySchema), nextBefore: z.number().nullable() });
const getSchema = z.object({ meeting: meetingSummarySchema.extend({ calendarEventKey: z.string().nullable(), participants: z.array(z.string()), summaryMd: z.string().nullable(), speakerNames: z.record(z.string(), z.string()), transcriptStatus: z.enum(["none", "live", "finalizing", "done", "failed"]).optional(), transcriptProgress: z.number().nullable().optional(), transcriptError: z.string().nullable().optional(), maxDurationMinutes: z.number() }).passthrough() });
const segmentsSchema = z.object({ segments: z.array(segmentSchema), final: z.boolean(), lastId: z.number().int(), total: z.number().int() });

export type MeetingSummary = z.infer<typeof meetingSummarySchema>;
export type MeetingDetail = z.infer<typeof getSchema>["meeting"];
export type TranscriptSegment = z.infer<typeof segmentSchema>;
export type MeetingsRpc = <T>(args: { pluginId: string; method: string; input: unknown; outputSchema: z.ZodType<T> }) => Promise<T>;

/** Read-only bridge to meetings. Transcript data is fetched only by the explicit transcript action. */
export function createMeetingsClient(callRpc: MeetingsRpc) {
  return {
    async list() {
      const meetings: MeetingSummary[] = [];
      let before: number | null = null;
      do {
        const page: z.infer<typeof listSchema> = await callRpc({ pluginId: "meetings", method: "meetings.list", input: { filter: "all", limit: 200, before }, outputSchema: listSchema });
        meetings.push(...page.meetings);
        if (page.nextBefore === null || page.nextBefore === before) return meetings;
        before = page.nextBefore;
      } while (true);
    },
    async get(id: string) {
      const { meeting } = await callRpc({ pluginId: "meetings", method: "meetings.get", input: { id }, outputSchema: getSchema });
      return meeting;
    },
    async transcriptState(id: string) {
      const { meeting } = await callRpc({ pluginId: "meetings", method: "meetings.get", input: { id }, outputSchema: getSchema });
      const state = meeting.transcriptStatus === "done" ? "ready" : meeting.transcriptStatus === "failed" ? "error" : meeting.transcriptStatus === "live" || meeting.transcriptStatus === "finalizing" ? "preparing" : "unavailable";
      return {state, progress: meeting.transcriptProgress ?? null, error: meeting.transcriptError ?? null} as const;
    },
    async transcript(id: string): Promise<TranscriptSegment[]> {
      const all: TranscriptSegment[] = [];
      let afterId = -1;
      for (;;) {
        const page = await callRpc({ pluginId: "meetings", method: "meetings.segments", input: { id, afterId, limit: 5000 }, outputSchema: segmentsSchema });
        all.push(...page.segments);
        if (page.segments.length < 5000 || page.lastId <= afterId) return all;
        afterId = page.lastId;
      }
    },
  };
}
