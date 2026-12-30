// Acceptance of what was shown (D1142). A report of the executor does not change the revision of the task: the task is read
// again before the send and compared with what the owner saw; the server compares the mark of it once more (T1566).
import { useEffect, useRef, useState } from "react";
import type { StepPort } from "../ports.ts";
import { taskSeen, type TaskSeen } from "./task-facts.ts";

/** What the owner looks at when he accepts, as one string. */
export const shownOf = ({ target, phase, attemptId, criteria, check, runNo, report, claim, previousClaim, reviewConfirmed }: TaskSeen): string =>
  JSON.stringify([target, phase, attemptId, criteria, check, runNo, report, claim, previousClaim, reviewConfirmed]);

export interface AcceptCheck {
  /** The read before the send is on its way. */
  readonly reading: boolean;
  /** Why the last press sent nothing: what is there is not what was shown, or it was not read. */
  readonly stopped: "changed" | "unread" | null;
  /** `send` is called only when the task reads as `shown`; leaving the screen before the answer sends nothing. */
  readonly confirm: (shown: TaskSeen, send: () => void) => void;
}

export function useAcceptCheck(port: StepPort, taskId: string, reload: () => void): AcceptCheck {
  const [state, setState] = useState<"reading" | AcceptCheck["stopped"]>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const confirm = (shown: TaskSeen, send: () => void) => {
    if (busy.current) return;
    busy.current = true;
    setState("reading");
    const settle = (fresh: TaskSeen | null) => {
      busy.current = false;
      if (!mounted.current) return;
      if (fresh !== null && shownOf(fresh) === shownOf(shown)) {
        setState(null);
        return send();
      }
      setState(fresh === null ? "unread" : "changed");
      reload();
    };
    new Promise<unknown>((resolve) => resolve(port.task(taskId))).then((details) => settle(taskSeen(details)), () => settle(null));
  };
  return { reading: state === "reading", stopped: state === "reading" ? null : state, confirm };
}
