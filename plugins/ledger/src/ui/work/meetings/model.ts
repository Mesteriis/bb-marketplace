import type { QueueItemView } from "../../../core/meetings/contract.ts";
import type { Target } from "../../../core/time/contract.ts";

export type MeetingAction =
  | "write" | "confirmWrite" | "chooseTask" | "chooseCandidate" | "skip" | "unskip" | "reinstate" | "submitEntry" | "recoverEntry";

const states: Record<QueueItemView["state"], string> = {
  ready: "Готова", needsReview: "Нужна проверка", unassigned: "Нет задачи", ambiguous: "Несколько задач",
  recordingUnavailable: "Запись недоступна", upcoming: "Впереди", submitted: "Учтена", skipped: "Пропущена",
  cancelled: "Снята с календаря",
};
const sources = { manual: "привязка встречи", series: "привязка серии", issueKey: "ключ в названии" } as const;

export const stateLabel = (state: QueueItemView["state"]) => states[state];

export function matchLabel(item: Pick<QueueItemView, "match">) {
  return item.match.kind === "matched" ? sources[item.match.source] : "";
}

/** Waiting for the owner: shown first and counted on the tab. */
export const waitingStates: readonly QueueItemView["state"][] = ["ready", "needsReview", "unassigned", "ambiguous"];
/** Done with: muted and hidden unless the owner asks to see them. */
export const settledStates: readonly QueueItemView["state"][] = ["submitted", "skipped"];

/** What the owner can do with a meeting in its state; `note` explains a state without actions. */
export function meetingActions(item: QueueItemView, canEdit: boolean): { actions: MeetingAction[]; note?: string } {
  const note = item.state === "recordingUnavailable"
    ? "Запись встречи недоступна: плагин встреч её не отдал. Списать её можно, когда запись снова будет доступна."
    : item.state === "upcoming" ? "Встреча ещё не закончилась." : undefined;
  if (!canEdit) return { actions: [], note };
  switch (item.state) {
    case "ready": return { actions: ["write", "chooseTask", "skip"] };
    case "needsReview": return { actions: ["confirmWrite", "chooseTask", "skip"] };
    case "unassigned": return { actions: ["chooseTask", "skip"] };
    case "ambiguous": return { actions: ["chooseCandidate", "chooseTask", "skip"] };
    case "recordingUnavailable": return { actions: ["skip"], note };
    case "skipped": return { actions: ["unskip"] };
    case "cancelled": return { actions: ["reinstate"] };
    case "submitted":
      return { actions: item.entry?.state === "draft" ? ["submitEntry"] : item.entry?.state === "unknown" ? ["recoverEntry"] : [] };
    default: return { actions: [], note };
  }
}

/** The subject a binding or skip of this one meeting is stored under. */
export const meetingSubject = (item: Pick<QueueItemView, "eventKey" | "meetingId" | "subjects">) =>
  item.eventKey ?? item.meetingId ?? item.subjects[0];

/**
 * Input of `time.meeting`. A recording is written by its id; a calendar event without a recording only with
 * the owner's confirmation of the minutes, which the server requires as well.
 */
export function meetingWriteInput(item: QueueItemView, { id, minutes, target, confirmed }: {
  id: string; minutes: number; target: Target; confirmed?: boolean;
}) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("Укажите длительность от 1 до 1440 минут.");
  const task = { id, taskId: target.taskId, projectId: target.projectId, contractId: target.contractId };
  if (item.recorded && item.meetingId) return { ...task, meetingId: item.meetingId, minutes };
  if (!confirmed) throw new Error("Подтвердите длительность встречи без записи.");
  if (!item.eventKey) throw new Error("У встречи нет события календаря.");
  return { ...task, eventKey: item.eventKey, minutes, confirmed: true };
}
