// "Updates": what changed that the owner may want to look at. Derived from the
// tasks themselves: Jira tasks assigned since the last look, and Jira tasks past
// their due date or due within two days. No background process and no outside
// call; it is computed when the panel asks.
import type { BoardDeps } from "./board.ts";
import type { Task } from "./model.ts";
import type { StateStore } from "./ports.ts";

export const FEED_KINDS = ["overdue", "due_soon", "new_assignment"] as const;
export type FeedKind = (typeof FEED_KINDS)[number];

export interface FeedItem {
  kind: FeedKind;
  taskId: string;
  boardId: string;
  key: string;
  title: string;
  dueDate: string | null;
  /** When it was assigned (new assignments only). */
  atIso: string | null;
}

export interface FeedDeps extends BoardDeps {
  state: StateStore;
}

const SEEN_KEY = "feed.seenAt";
const DAY_MS = 86_400_000;
const DUE_SOON_DAYS = 2;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function day(iso: string): string {
  return iso.slice(0, 10);
}

function plusDays(date: string, days: number): string {
  return new Date(Date.parse(date + "T00:00:00.000Z") + days * DAY_MS).toISOString().slice(0, 10);
}

export function buildFeed(input: { tasks: readonly Task[]; doneStatusIds: ReadonlySet<string>; nowIso: string; seenAtIso: string | null }): FeedItem[] {
  const today = day(input.nowIso);
  const soonLimit = plusDays(today, DUE_SOON_DAYS);
  const overdue: FeedItem[] = [];
  const soon: FeedItem[] = [];
  const fresh: FeedItem[] = [];
  for (const task of input.tasks) {
    if (task.origin !== "jira" || task.originKey === null || task.inScope === false) continue;
    const item = (kind: FeedKind, dueDate: string | null, atIso: string | null): FeedItem => ({ kind, taskId: task.id, boardId: task.boardId, key: task.originKey!, title: task.title, dueDate, atIso });
    if (input.seenAtIso !== null && task.createdAt > input.seenAtIso) fresh.push(item("new_assignment", null, task.createdAt));
    const due = task.jiraFields?.dueDate;
    if (due === null || due === undefined || !DATE.test(due) || input.doneStatusIds.has(task.status)) continue;
    if (due < today) overdue.push(item("overdue", due, null));
    else if (due <= soonLimit) soon.push(item("due_soon", due, null));
  }
  const byDue = (a: FeedItem, b: FeedItem) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "");
  fresh.sort((a, b) => (b.atIso ?? "").localeCompare(a.atIso ?? ""));
  return [...overdue.sort(byDue), ...soon.sort(byDue), ...fresh];
}

/** The feed across every board. The first look only starts the clock: nothing counts as new yet. */
export function getFeed(deps: FeedDeps): FeedItem[] {
  const nowIso = deps.clock.now().toISOString();
  const seenAtIso = deps.state.get(SEEN_KEY);
  if (seenAtIso === null) deps.state.set(SEEN_KEY, nowIso);
  const tasks: Task[] = [];
  const done = new Set<string>();
  for (const board of deps.store.listBoards()) {
    tasks.push(...deps.store.listTasks(board.id));
    const columns = deps.store.listColumns(board.id);
    const last = columns.reduce<(typeof columns)[number] | undefined>((best, column) => (best === undefined || column.order > best.order ? column : best), undefined);
    if (last !== undefined) done.add(last.id);
  }
  return buildFeed({ tasks, doneStatusIds: done, nowIso, seenAtIso });
}

/** The owner has looked: assignments up to now stop counting as new. */
export function markFeedSeen(deps: FeedDeps): void {
  deps.state.set(SEEN_KEY, deps.clock.now().toISOString());
}
