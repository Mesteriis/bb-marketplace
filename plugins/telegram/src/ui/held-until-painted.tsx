import { cloneElement, useEffect, useRef, useState, type ReactElement } from "react";
import { flushSync } from "react-dom";

type Panel = ReactElement<{ stale?: boolean; openRequest?: number; sidePanel?: { target: HTMLElement | null } }>;

/**
 * Keeps the previous chat's side panel on screen, marked stale, until the next chat has been painted,
 * then replaces it in one update. The panel is about a hundred elements nobody waits for while a chat
 * opens, and an empty one would blink. A panel the user asked for, or one with nothing on screen to
 * keep, mounts at once.
 *
 * `useDeferredValue` and transitions do not fit: React starts that render without waiting for a paint.
 * A frame callback runs before the paint and a task queued from it after; the panel is rendered inside
 * that task, so it does not wait behind whatever renders next. A hidden tab gets no frames, so it
 * catches up when shown.
 */
export function HeldUntilPainted({ id, children }: { id: string; children: Panel | false | "" | null | undefined }) {
  const [shown, setShown] = useState(id);
  const held = useRef<Panel | undefined>(undefined);
  const next = children || undefined;
  const previous = held.current;
  const target = next?.props.sidePanel?.target;
  const wait = id !== shown && !!target && previous?.props.sidePanel?.target === target && next.props.openRequest === undefined;
  if (!wait) {
    held.current = next;
    if (shown !== id) setShown(id);
  }

  useEffect(() => {
    if (!wait) return;
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { task = setTimeout(() => flushSync(() => setShown(id))); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(task);
    };
  }, [id, wait]);

  return wait && previous ? cloneElement(previous, { stale: true }) : next ?? null;
}
