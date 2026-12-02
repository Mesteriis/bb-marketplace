import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { meetingSchemas } from "../../../core/meetings/contract.ts";
import { buildQueue, type Claim, type Recording } from "../../../core/meetings/queue.ts";
import type { ResolveTarget } from "../../../core/time/contract.ts";
import { createTimeStore } from "../time/store.ts";
import { meetingsSource, MeetingsUnavailable, type MeetingsSource } from "./source.ts";
import { createMeetingStore } from "./store.ts";

export const meetingRpc = defineRpcContract(meetingSchemas);
/** Meetings forgets past events, so Ledger keeps its own snapshot: every hour and whenever the queue is read. */
export const calendarSnapshotSchedule = "0 * * * *";
const day = 24 * 60 * 60_000;
const maxTasks = 200;

export type MeetingRpcDependencies = {
  timeZone: string;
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

  /** Save the calendar Meetings reports now; returns the problems instead of hiding them. */
  async function refresh(signal?: AbortSignal): Promise<string[]> {
    try {
      const { events, truncated, problem } = await source.calendar(signal);
      store.snapshot(events, now().getTime(), truncated);
      return problem ? [problem] : [];
    } catch (error) {
      return [problemOf(error)];
    }
  }

  async function recordings(month: string, signal: AbortSignal, problems: string[]): Promise<Recording[]> {
    const { from, to } = monthBounds(month);
    let found: Omit<Recording, "eventKey">[];
    try {
      // Calendar bots are created up to a day ahead; a week of margin keeps late recordings in.
      found = await source.recordings(from - 7 * day, signal);
    } catch (error) {
      problems.push(problemOf(error));
      return [];
    }
    const result: Recording[] = [];
    for (const recording of found) {
      if (recording.recordingStartedAt < from || recording.recordingStartedAt >= to) continue;
      let eventKey = store.eventOfMeeting(recording.id)?.key ?? store.recordingEvent(recording.id);
      if (eventKey === undefined) {
        try {
          eventKey = (await source.get(recording.id, signal)).eventKey;
          store.rememberRecording(recording.id, eventKey);
        } catch (error) {
          problems.push(problemOf(error));
          eventKey = null;
        }
      }
      result.push({ ...recording, eventKey });
    }
    return result;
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
        month, timeZone, now: now().getTime(), resolve,
        events: store.events(from, to), recordings: found,
        bindings: store.bindings(), skips: store.skips(), claims: claims(),
      });
      return { month, items, problems: [...new Set(problems)] };
    },
    "time.meetingBind"({ scope, subject, taskId, projectId, contractId }) {
      authorize();
      store.bind({ scope, subject, taskId, projectId, contractId: contractId ?? null });
      return {};
    },
    "time.meetingUnbind"({ scope, subject }) {
      authorize();
      store.unbind(scope, subject);
      return {};
    },
    "time.meetingSkip"({ subject, skipped }) {
      authorize();
      if (skipped) store.skip(subject, now().getTime());
      else store.unskip(subject);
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

  return { refresh };
}
