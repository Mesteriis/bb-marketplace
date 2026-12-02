import { groupMeetings, subjectsOf, type MeetingGroup, type Recording } from "../../../core/meetings/queue.ts";
import type { MeetingStore } from "./store.ts";

const day = 24 * 60 * 60_000;

/**
 * Finds the meeting a subject (event key or recording id) belongs to, from the
 * saved calendar and the recordings seen before, the same way the queue does.
 */
export function meetingGroups(store: MeetingStore) {
  function around(at: number, fresh?: Recording): MeetingGroup[] {
    const recordings = store.recordingsBetween(at - day, at + day).filter(row => row.id !== fresh?.id);
    return groupMeetings(store.events(at - day, at + day), fresh ? [...recordings, fresh] : recordings);
  }
  function groupOf(subject: string, fresh?: Recording): MeetingGroup | undefined {
    const at = store.event(subject)?.startsAt ?? fresh?.recordingStartedAt ?? store.recording(subject)?.recordingStartedAt;
    return at === undefined ? undefined : around(at, fresh).find(group => subjectsOf(group).includes(subject));
  }
  return {
    groupOf,
    /** The subject with every other identifier of its meeting: twins and recording. */
    related(subject: string): string[] {
      const group = groupOf(subject);
      return [...new Set([subject, ...(group ? subjectsOf(group) : [])])];
    },
  };
}
