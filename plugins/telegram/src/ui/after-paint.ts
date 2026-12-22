import { useEffect, useState } from "react";

/**
 * False on a component's first render, true once that render has been on screen: for parts the user
 * does not wait for when switching chats. A frame callback runs before the paint, a task queued from
 * it runs after. A hidden tab gets no frames, so the part mounts when the tab is shown.
 */
export function useAfterPaint() {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { task = setTimeout(() => setPainted(true)); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(task);
    };
  }, []);
  return painted;
}
