import { useEffect, useRef, useState } from "react";
import type { WriteLogEntry } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

const THING: Record<WriteLogEntry["kind"], string> = { jira_comment: "Comment", worklog: "Time log", jira_transition: "Status change" };
const OUTCOME: Record<WriteLogEntry["outcome"], string> = {
  submitted: "sent",
  failed: "rejected by Jira",
  unknown: "not confirmed by Jira",
  marked_posted: "marked as sent",
  discarded: "draft discarded",
  declined: "approval declined or expired",
  mismatch: "approval answer did not match",
};
const PATH: Record<WriteLogEntry["path"], string> = { form: "via the BB form", panel_or_rpc: "recorded in Taskboard, not tied to the BB form" };

/** The journal of what Taskboard sent out for one task: when, what kind, how long, how it was allowed. Never the text. */
export function WriteLogList({ taskId, api, notify }: { taskId: string; api: TaskboardApi; notify: Notify }) {
  const [entries, setEntries] = useState<WriteLogEntry[]>([]);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);
  useEffect(() => {
    let live = true;
    if (!api.listWriteLog) return;
    api.listWriteLog(taskId).then((rows) => { if (live) setEntries(rows); }, (error) => notifyRef.current("error", messageOf(error)));
    return () => { live = false; };
  }, [api, taskId]);
  if (entries.length === 0) return null;
  return <div aria-label="Sent from Taskboard" className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
    <span className="font-medium text-muted-foreground">Sent from Taskboard</span>
    {entries.map((entry) => <p key={entry.id} className="text-muted-foreground">{entry.atIso} · {THING[entry.kind]} {OUTCOME[entry.outcome]} · {entry.kind === "jira_transition" ? "status move" : entry.length + " characters"} · {PATH[entry.path]}</p>)}
  </div>;
}
