import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { meetingSchemas } from "../../../core/meetings/contract.ts";
import { buildQueue, type Claim, type Recording } from "../../../core/meetings/queue.ts";
import type { ResolveTarget } from "../../../core/time/contract.ts";
import { createTimeStore } from "../time/store.ts";
import { meetingsSource, MeetingsUnavailable, type MeetingsSource } from "./source.ts";
import { meetingGroups } from "./groups.ts";
import { blockingMeetings, unassignedMeetings } from "../../../core/meetings/settled.ts";
import { createMeetingStore } from "./store.ts";
import { zoneNow, type ZoneSource } from "../../../core/time/calendar.ts";

export const meetingRpc = defineRpcContract(meetingSchemas);
/** Meetings forgets past events, so Ledger keeps its own snapshot: every hour and whenever the queue is read. */
export const calendarSnapshotSchedule = "0 * * * *";
const day = 24 * 60 * 60_000;
const maxTasks = 200;

export type MeetingRpcDependencies = {
  timeZone: ZoneSource;
  resolve: ResolveTarget;
  /** Throws when the caller may not use the time scope. */
  authorize: () => void;
  now?: () => Date;
  source?: MeetingsSource;
};

function problemOf(error: unknown) {
  if (error instanceof MeetingsUnavailable) return error.message;
  throw error;
}

function monthBounds(month: string) {
  const [year, index] = month.split("-").map(Number);
  // A day of margin on both sides: the accounting time zone decides the day later.
  return { from: Date.UTC(year, index - 1, 1) - day, to: Date.UTC(year, index, 1) + day };
}

export function registerMeetingRpc(bb: BbPluginApi, {
  timeZone, resolve, authorize, now = () => new Date(), source = meetingsSource(bb.sdk.plugins),
}: MeetingRpcDependencies) {
  const storage = bb.storage.database();
  const db = {
    exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const time = createTimeStore(db);
  const store = createMeetingStore(db);
  const groups = meetingGroups(store);

  /** Save the calendar Meetings reports now; returns the problems instead of hiding them. */
  async function refresh(signal?: AbortSignal): Promise<string[]> {
    try {
      const { events, health, problem } = await source.calendar(signal);
      store.snapshot(events, now().getTime(), health);
      return problem ? [problem] : [];
    } catch (error) {
      return [problemOf(error)];
    }
  }

  async function recordings(month: string, signal: AbortSignal, problems: string[]) {
    const { from, to } = monthBounds(month);
    let listed: Awaited<ReturnType<MeetingsSource["recordings"]>>;
    try {
      // Calendar bots are created up to a day ahead; a week of margin keeps late recordings in.
      listed = await source.recordings(from - 7 * day, signal);
    } catch (error) {
      problems.push(problemOf(error));
      return { recordings: [], complete: false };
    }
    if (listed.problem) problems.push(listed.problem);
    const result: Recording[] = [];
    // One failed lookup means Meetings is not answering: do not wait on the others in this pass.
    let lookups = true;
    for (const recording of listed.recordings) {
      if (recording.recordingStartedAt < from || recording.recordingStartedAt >= to) continue;
      let eventKey = store.eventOfMeeting(recording.id)?.key ?? store.recordingEvent(recording.id);
      if (eventKey === undefined && lookups) {
        try {
          eventKey = (await source.get(recording.id, signal)).eventKey;
        } catch (error) {
          problems.push(problemOf(error));
          lookups = false;
        }
      }
      if (eventKey !== undefined) store.rememberRecording({ ...recording, eventKey });
      result.push({ ...recording, eventKey: eventKey ?? null });
    }
    return { recordings: result, complete: listed.complete };
  }

  function claims(): Claim[] {
    const entries = new Map(time.all().filter(row => row.source === "meeting").map(row => [row.id, row]));
    const result = new Map<string, Claim>();
    // Meeting entries written before claims existed name their recording in sourceId.
    for (const entry of entries.values()) {
      if (entry.sourceId) result.set(entry.sourceId, { subject: entry.sourceId, entryId: entry.id, entryState: entry.state });
    }
    for (const { subject, entryId } of store.claims()) {
      const entry = entries.get(entryId);
      if (entry) result.set(subject, { subject, entryId, entryState: entry.state });
    }
    return [...result.values()];
  }

  function tasks(projectId: string) {
    return { tasks: store.tasks(projectId) };
  }

  bb.rpc.register(meetingRpc, {
    async "time.meetingQueue"({ month }, { experimental_signal: signal }) {
      authorize();
      const problems = await refresh(signal);
      const found = await recordings(month, signal, problems);
      authorize();
      signal.throwIfAborted();
      const { from, to } = monthBounds(month);
      const items = buildQueue({
        month, timeZone: zoneNow(timeZone), now: now().getTime(), resolve,
        events: store.events(from, to), recordings: found.recordings, recordingsComplete: found.complete,
        bindings: store.bindings(), skips: store.skips(), claims: claims(),
      });
      return { month, items, timeZone: zoneNow(timeZone), problems: [...new Set(problems)] };
    },
    "time.meetingBind"({ scope, subject, taskId, projectId, contractId }) {
      authorize();
      store.bind({ scope, subject, taskId, projectId, contractId: contractId ?? null });
      return {};
    },
    "time.meetingUnbind"({ scope, subject }) {
      authorize();
      for (const each of scope === "meeting" ? groups.related(subject) : [subject]) store.unbind(scope, each);
      return {};
    },
    "time.meetingSkip"({ subject, skipped }) {
      authorize();
      if (skipped) store.skip(subject, now().getTime());
      else for (const each of groups.related(subject)) store.unskip(each);
      return {};
    },
    "time.meetingReinstate"({ subject }) {
      authorize();
      store.reinstate(groups.related(subject));
      return {};
    },
    "time.meetingTasks"({ projectId }) {
      authorize();
      return tasks(projectId);
    },
    "time.meetingTaskAdd"({ projectId, key, title }) {
      authorize();
      if (store.taskCount(projectId) >= maxTasks && !store.tasks(projectId).some(task => task.key === key)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: `В списке проекта не больше ${maxTasks} задач.` });
      }
      store.addTask(projectId, key, title);
      return tasks(projectId);
    },
    "time.meetingTaskRemove"({ projectId, key }) {
      authorize();
      store.removeTask(projectId, key);
      return tasks(projectId);
    },
  });

  /**
   * Meetings of the month that hold the contract's close, and those without a task (information only), from what Ledger saved, without asking Meetings: month close must not wait
   * on another plugin. Recordings not seen yet count as unreadable rather than blocking.
   */
  function unsettled(month: string, contractId: string) {
    const { from, to } = monthBounds(month);
    const events = store.events(from, to);
    const titles = new Map(events.flatMap(event => event.meetingId ? [[event.meetingId, event.title] as const] : []));
    const recordings = store.recordingsBetween(from, to).map(row => ({ ...row, title: titles.get(row.id) ?? "" }));
    const items = buildQueue({
      month, timeZone: zoneNow(timeZone), now: now().getTime(), resolve,
      events, recordings, recordingsComplete: false, bindings: store.bindings(), skips: store.skips(), claims: claims(),
    });
    return { blocking: blockingMeetings(items, { contractId }), unassigned: unassignedMeetings(items) };
  }

  return { refresh, unsettled };
}
