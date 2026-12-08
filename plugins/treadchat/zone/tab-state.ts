/**
 * What the owner chose about the zone above the composer, per thread: whether the
 * "Ждут ответа" tab is open and which row it shows. The banner and the button in
 * the composer's action row mount apart and share this module, so either one
 * flips the same state.
 */
import { useSyncExternalStore } from "react";
import { setBounded } from "../ui/bounded";

export interface TabState {
  /** The owner's choice; null until they make one (the zone then opens by itself while something waits). */
  readonly open: boolean | null;
  /** The selected row, `viewId:itemId`; null: the first row of the list. */
  readonly selected: string | null;
}

const NONE: TabState = { open: null, selected: null };
const TAB_LIMIT = 50;
const byThread = new Map<string, TabState>();
const listeners = new Set<() => void>();

function update(threadId: string, patch: Partial<TabState>): void {
  const was = byThread.get(threadId) ?? NONE;
  if ((patch.open === undefined || patch.open === was.open) && (patch.selected === undefined || patch.selected === was.selected)) return;
  const next = { ...was, ...patch };
  setBounded(byThread, threadId, next, TAB_LIMIT);
  for (const listener of [...listeners]) listener();
}

export const setTabOpen = (threadId: string, open: boolean): void => update(threadId, { open });
export const selectRow = (threadId: string, selected: string | null): void => update(threadId, { selected });
export const tabStateOf = (threadId: string): TabState => byThread.get(threadId) ?? NONE;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useTabState(threadId: string | null): TabState {
  return useSyncExternalStore(subscribe, () => (threadId === null ? NONE : tabStateOf(threadId)));
}

/** Test hook: forget every thread's choice. */
export function resetTabState(): void {
  byThread.clear();
}
