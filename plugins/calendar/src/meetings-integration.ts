import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createMeetingsClient, type MeetingDetail, type MeetingsRpc } from "./meetings-client.js";
import { reconcileMeeting, type MeetingsReconciliation } from "./event-linking.js";
import { createSqliteMeetingsStore } from "./meetings-store.js";

export type MeetingsIntegrationOptions = Omit<MeetingsReconciliation, "store"> & {
  bb: BbPluginApi;
  everyMs: number;
  schedule(task: () => void, everyMs: number): () => void;
  onError(error: unknown): void;
};

/** Compose server-side RPC access, durable links, periodic reconciliation, and UI reads. */
export function createMeetingsIntegration(options: MeetingsIntegrationOptions) {
  const store = createSqliteMeetingsStore(options.bb.storage.database());
  const client = createMeetingsClient(options.bb.sdk.plugins.callRpc.bind(options.bb.sdk.plugins) as MeetingsRpc);
  let generation = 0;
  const controllers = new Map<string, AbortController>();
  const reconcile = async (meeting: MeetingDetail, current: number) => {
    const controller = new AbortController();
    controllers.set(meeting.id, controller);
    try { return await reconcileMeeting(meeting, { ...options, store, signal: controller.signal, isStopped: () => current !== generation }); }
    finally { if (controllers.get(meeting.id) === controller) controllers.delete(meeting.id); }
  };
  let stop: (() => void) | null = null;
  let running: Promise<void> | null = null;
  const sync = async () => {
    if (running) return running;
    const current = generation;
    running = (async () => { for (const meeting of await client.list()) {
      if (current !== generation) break;
      try { const detail = await client.get(meeting.id); if (current !== generation) break; await reconcile(detail, current); }
      catch (error) { options.onError(error); }
    } })();
    try { await running; } finally { running = null; }
  };
  return {
    sync,
    start() { if (!stop) { stop = options.schedule(() => { void sync().catch(options.onError); }, options.everyMs); void sync().catch(options.onError); } },
    stop() { generation++; for (const controller of controllers.values()) controller.abort(); stop?.(); stop = null; },
    resolve(meetingId: string, resolution: { calendarEventKey: string; calendarId: string; eventId: string | null; originalStart?: string | null }) { controllers.get(meetingId)?.abort(); return store.resolve(meetingId, resolution); },
    listUncertainLinks() { return store.listUncertainLinks(); },
    listLinksForEvent(calendarId: string, eventId: string, originalStart?: string | null) { return store.listLinksForEvent(calendarId, eventId, originalStart); },
    getLink(meetingId: string) { return store.get(meetingId); },
    async getCard(meetingId: string) { return client.get(meetingId); },
    getTranscriptState(meetingId: string) { return client.transcriptState(meetingId); },
    async getTranscript(meetingId: string) { return client.transcript(meetingId); },
  };
}
