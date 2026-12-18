// How the popover's thread list holds still: the steady list per reading, the
// pointer/focus hold, and the minimum height that never shrinks.
import { type FocusEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Status } from "../lib/contract";
import { emptyList, listRows, nextList } from "../lib/thread-list";

export type ThreadEntry = NonNullable<Status["latest"]>["threads"][number];

/**
 * The thread list as drawn: the reading's threads held steady by the list
 * rules, advanced once per reading. `frozen` is read when a reading
 * arrives; letting go takes effect at the next one.
 */
export function useSteadyThreads(latest: Status["latest"], frozen: boolean) {
  const previous = useRef(emptyList<ThreadEntry>());
  const frozenNow = useRef(frozen);
  frozenNow.current = frozen;
  const list = useMemo(
    () => nextList(previous.current, latest?.threads ?? [], performance.now(), frozenNow.current),
    [latest],
  );
  useEffect(() => {
    previous.current = list;
  }, [list]);
  return listRows(list);
}

/** How long the list stays frozen after the pointer leaves it, so a pointer grazing its edge does not let it jump. */
const LEAVE_GRACE_MS = 800;

/**
 * Whether the pointer, or keyboard focus, is in the list. Mouse clicks focus
 * the popover's first button on open; only focus the user can see (keyboard
 * focus) counts.
 */
export function useListHold() {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (leave.current !== null) clearTimeout(leave.current);
  }, []);
  const handlers = {
    onPointerEnter: () => {
      if (leave.current !== null) clearTimeout(leave.current);
      leave.current = null;
      setPointer(true);
    },
    onPointerLeave: () => {
      if (leave.current !== null) clearTimeout(leave.current);
      leave.current = setTimeout(() => {
        leave.current = null;
        setPointer(false);
      }, LEAVE_GRACE_MS);
    },
    onFocus: (event: FocusEvent) => setFocus(event.target instanceof HTMLElement && event.target.matches(":focus-visible")),
    onBlur: (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocus(false);
    },
  };
  /** Lets go at once, for when the list is taken off screen: an unmounted list fires no leave or blur. */
  const release = useCallback(() => {
    if (leave.current !== null) clearTimeout(leave.current);
    leave.current = null;
    setPointer(false);
    setFocus(false);
  }, []);
  return { held: pointer || focus, handlers, release };
}

/**
 * Keeps an element from shrinking while it is mounted: its min-height
 * follows the tallest it has been. A new `reset` lets it shrink once, for a
 * change the user asked for.
 */
export function useNoShrink(reset: unknown) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (element === null) return;
    element.style.minHeight = "";
    let tallest = 0;
    const observer = new ResizeObserver(() => {
      const height = element.offsetHeight;
      if (height <= tallest) return;
      tallest = height;
      element.style.minHeight = `${height}px`;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, reset]);
  return setElement;
}
