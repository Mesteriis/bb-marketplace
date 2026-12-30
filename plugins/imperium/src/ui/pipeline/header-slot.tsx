import { createContext, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";

// BB mounts the title bar separately. Only the active board supplies its controls.
export function createHeaderSlot() {
  let content: ReactNode = null;
  const listeners = new Set<() => void>();
  function set(value: ReactNode) {
    content = value;
    listeners.forEach(fn => fn());
  }
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    read: () => content,
    show(value: ReactNode) {
      set(value);
      return () => { if (content === value) set(null); };
    },
  };
}

export const HeaderSlot = createContext<ReturnType<typeof createHeaderSlot> | null>(null);
export const FirstProject = createContext<{bind?: () => void} | null>(null);
export const BoardActive = createContext(true);

export function HeaderActions({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const slot = useContext(HeaderSlot);
  const active = useContext(BoardActive);
  useLayoutEffect(() => {
    if (slot && active) return slot.show(children);
  }, [slot, active, children]);
  return slot ? null : fallback ?? children;
}

export function HeaderOutlet({slot, children}: {slot: ReturnType<typeof createHeaderSlot>; children: ReactNode}) {
  return useSyncExternalStore(slot.subscribe, slot.read) ?? children;
}
