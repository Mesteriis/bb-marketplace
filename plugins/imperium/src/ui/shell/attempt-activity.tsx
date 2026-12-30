import { useCallback, useEffect, useRef } from "react";

/** Signals carry no snapshot. Merge a burst, but invalidate even an ongoing read, which may have started before the signal. */
export function useAttemptActivity(connection: string, changed: () => void, unfinished: () => boolean) {
  const previous = useRef(connection);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const schedule = useCallback(() => {
    dirty.current = true;
    if (timer.current !== undefined || document.hidden) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (document.hidden) return;
      dirty.current = false;
      changed();
    }, 100);
  }, [changed]);
  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") schedule();
    previous.current = connection;
    if (connection === "connected") return;
    const fallback = setInterval(() => {
      if (!document.hidden && unfinished()) schedule();
    }, 30_000);
    return () => clearInterval(fallback);
  }, [connection, schedule, unfinished]);
  useEffect(() => {
    const back = () => { if (!document.hidden && dirty.current) schedule(); };
    document.addEventListener("visibilitychange", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [schedule]);
  return schedule;
}
