// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/focus.ts
/**
 * Which item the side panel shows, per thread.
 *
 * The banner above the composer and the panel tab mount separately but share
 * this module, so a click on a row can switch the item an already-open tab
 * shows instead of opening another tab per item.
 */
import { useSyncExternalStore } from "react";
import { setBounded } from "../ui/bounded";

export interface Focus {
  viewId: number;
  itemId: string | null;
}

/** Threads whose focus is remembered; the least recently set go first. */
const FOCUS_LIMIT = 50;
const focusByThread = new Map<string, Focus>();
const listeners = new Set<() => void>();

export function setFocus(threadId: string, focus: Focus): void {
  setBounded(focusByThread, threadId, focus, FOCUS_LIMIT);
  for (const listener of listeners) listener();
}

export function focusOf(threadId: string): Focus | undefined {
  return focusByThread.get(threadId);
}

export function useFocus(threadId: string): Focus | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => focusByThread.get(threadId),
  );
}
