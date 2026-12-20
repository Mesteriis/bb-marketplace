import { sha256Hex } from "./sha256.ts";
import { worklogContentHash, type WorklogDeps } from "./worklog-approval.ts";
import { MAX_WORKLOG_BATCH, type ApprovalPayload } from "./write-approval.ts";

export function durationText(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && hours + " h", minutes && minutes + " min", seconds % 60 && seconds % 60 + " s"].filter(Boolean).join(" ");
}

/** Snapshot both the content and the Jira destination. Never accept rows from the caller. */
function reviewItem(id: string, threadId: string, deps: WorklogDeps) {
  const entry = deps.lifecycle.getTimeEntry(id);
  if (!entry || entry.state !== "pending" || entry.origin !== "agent" ||
      entry.threadId !== threadId || !entry.startedAtIso) return null;
  const task = deps.store.getTask(entry.taskId);
  if (!task || task.origin !== "jira" || !task.originKey) return null;
  const connectionId = deps.store.getBoard(task.boardId)?.connectionId;
  if (!connectionId) return null;
  const row = {
    target: task.originKey, taskTitle: task.title, startedAtIso: entry.startedAtIso,
    durationSeconds: entry.durationSeconds, body: entry.comment,
  };
  const hash = worklogContentHash(entry);
  const binding = sha256Hex(JSON.stringify([threadId, connectionId, task.boardId, hash, row]));
  return { entry, row, hash, binding, connectionId };
}

type ReviewItem = NonNullable<ReturnType<typeof reviewItem>>;

export function stillMatches(item: ReviewItem, threadId: string, deps: WorklogDeps): boolean {
  return reviewItem(item.entry.id, threadId, deps)?.binding === item.binding;
}

export function prepareWorklogReview(ids: string[], threadId: string, deps: WorklogDeps) {
  if (ids.length < 2 || ids.length > MAX_WORKLOG_BATCH || new Set(ids).size !== ids.length) return null;
  const items: ReviewItem[] = [];
  for (const id of ids) {
    const item = reviewItem(id, threadId, deps);
    if (!item || (items.length && items[0]!.connectionId !== item.connectionId)) return null;
    items.push(item);
  }
  const payload: ApprovalPayload = {
    kind: "worklog_batch", draftId: ids[0]!,
    hash: sha256Hex(JSON.stringify(["worklog_batch", ...items.map(item => item.binding)])),
    rows: items.map(item => item.row),
  };
  return { items, payload };
}
