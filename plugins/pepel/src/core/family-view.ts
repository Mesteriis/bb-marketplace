/**
 * Which families are active and how they stand: the one derivation the admission decision and the
 * limit status share, so the shares shown are the shares enforced. A family is a main thread and
 * every subthread under it; it is active while it has a running subthread or one that Pepel holds.
 * Pure; no host code.
 */
import { familyShares, PRIORITY_WEIGHT, type Priority } from "./family-shares";

export interface FamilyLoad {
  runningByRoot: Map<string, number>;
  /** Threads Pepel holds, by family; a thread that is running or named in `skipId` is left out. */
  waitingByRoot: Map<string, number>;
}

export function familyLoad(input: {
  /** The subthreads that count as running. */
  running: readonly { id: string }[];
  /** Places a running subthread takes; without it every one takes one. */
  weightOf?(threadId: string): number;
  waiting: readonly string[];
  /** Every running thread; a waiting thread among them has already started. */
  runningIds: ReadonlySet<string>;
  skipId?: string;
  /** undefined: the root is unknown and the thread takes no part in shares. */
  rootOf(threadId: string): string | undefined;
}): FamilyLoad {
  const runningByRoot = new Map<string, number>();
  for (const entry of input.running) {
    const root = input.rootOf(entry.id);
    if (root !== undefined) runningByRoot.set(root, (runningByRoot.get(root) ?? 0) + (input.weightOf?.(entry.id) ?? 1));
  }
  const waitingByRoot = new Map<string, number>();
  for (const id of input.waiting) {
    if (id === input.skipId || input.runningIds.has(id)) continue;
    const root = input.rootOf(id);
    if (root !== undefined) waitingByRoot.set(root, (waitingByRoot.get(root) ?? 0) + 1);
  }
  return { runningByRoot, waitingByRoot };
}

export interface FamilyRow {
  threadId: string;
  title: string | null;
  priority: Priority;
  /** Places the family's running subthreads take (a heavy one takes two), counted against `share`. */
  running: number;
  share: number;
  waiting: number;
  /** The root itself runs a turn now (it is one of the running main threads). */
  mainRunning: boolean;
  /** The root is known to have no parent, so its priority can be set. */
  settable: boolean;
}

const label = (row: FamilyRow): string => row.title ?? row.threadId;

/**
 * Every running main thread and every active family once, with its numbers; a main thread that is
 * not an active family has zeros. Ordered by priority (high first), then title.
 */
export function buildFamilies(input: {
  limit: number | null;
  running: readonly { id: string }[];
  /** Places a running subthread takes; without it every one takes one. */
  weightOf?(threadId: string): number;
  /** Running main threads. */
  mains: readonly { id: string }[];
  waiting: readonly string[];
  runningIds: ReadonlySet<string>;
  rootOf(threadId: string): string | undefined;
  priorityOf(root: string): Priority;
  /** The thread is known to have no parent. */
  isMainThread(threadId: string): boolean;
  titleOf(threadId: string): string | null;
}): FamilyRow[] {
  const { runningByRoot, waitingByRoot } = familyLoad(input);
  const active = [...new Set([...runningByRoot.keys(), ...waitingByRoot.keys()])];
  const shares = familyShares(
    input.limit ?? 0,
    active.map((root) => ({ root, priority: input.priorityOf(root) })),
  );
  const mainIds = new Set(input.mains.map((main) => main.id));
  const roots = new Set<string>([...active, ...mainIds]);
  const rows: FamilyRow[] = [...roots].map((root) => ({
    threadId: root,
    title: input.titleOf(root),
    priority: input.priorityOf(root),
    running: runningByRoot.get(root) ?? 0,
    share: shares.get(root) ?? 0,
    waiting: waitingByRoot.get(root) ?? 0,
    mainRunning: mainIds.has(root),
    settable: input.isMainThread(root),
  }));
  return rows.sort(
    (a, b) =>
      PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority] ||
      (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0) ||
      (a.threadId < b.threadId ? -1 : 1),
  );
}
