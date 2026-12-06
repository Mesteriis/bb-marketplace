import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RunThreadState, TaskRunStatus } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

const TEXT: Record<RunThreadState, string> = {
  working: "The agent is working",
  waiting: "The agent is waiting",
  failed: "The agent's turn failed",
  archived: "The agent's thread is archived",
  unknown: "The agent's thread status is unknown",
};

/** The state of the agent thread of an active run. Read-only: it never completes or moves the task. */
export function RunStatusBlock({ taskId, api, notify }: { taskId: string; api: TaskboardApi; notify: Notify }) {
  const [status, setStatus] = useState<TaskRunStatus | null>(null);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);
  const load = useCallback(async () => {
    if (!api.getRunStatus) return;
    try { setStatus(await api.getRunStatus(taskId)); } catch (error) { notifyRef.current("error", messageOf(error)); }
  }, [api, taskId]);
  useEffect(() => { void load(); }, [load]);
  if (status === null) return null;
  return <div className="flex flex-col gap-1 rounded border border-border p-2 text-xs" aria-label="Agent status">
    <div className="flex items-center justify-between">
      <span className="font-medium">{TEXT[status.thread]}{status.branchName !== null ? " · " + status.branchName : ""}</span>
      <Button variant="ghost" size="sm" onClick={() => void load()}>Refresh</Button>
    </div>
    {status.hint !== null && <p className="text-muted-foreground">{status.hint}</p>}
  </div>;
}
