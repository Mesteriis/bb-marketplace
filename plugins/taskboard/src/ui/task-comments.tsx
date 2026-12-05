import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CommentDraft, JiraIssueComment, WriteLogEntry } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

const OUTCOME_TEXT: Record<WriteLogEntry["outcome"], string> = {
  submitted: "Comment posted",
  failed: "Jira rejected the comment",
  unknown: "Jira did not confirm the comment",
  marked_posted: "Marked as posted",
  discarded: "Draft discarded",
  declined: "Approval declined or expired",
  mismatch: "Approval answer did not match",
};
const PATH_TEXT: Record<WriteLogEntry["path"], string> = { form: "approved in the BB form", panel_or_rpc: "recorded in Taskboard, not tied to the BB form" };

/**
 * Jira comments of one task, read live when opened. Nothing here sends a
 * comment: the agent proposes one in its thread and the BB approval form there
 * is the only way it reaches Jira. This panel lists waiting drafts, lets the
 * owner discard one or mark a doubtful one as posted, and shows the journal of
 * what was sent.
 */
export function TaskComments({ taskId, api, notify }: { taskId: string; api: TaskboardApi; notify: Notify }) {
  const [comments, setComments] = useState<{ items: JiraIssueComment[]; total: number } | null>(null);
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [log, setLog] = useState<WriteLogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  // The host may hand over a new notify on every render; loading must not depend on its identity.
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  const load = useCallback(async () => {
    try {
      if (api.listJiraComments) { const result = await api.listJiraComments(taskId); setComments({ items: result.comments, total: result.total }); }
      if (api.listCommentDrafts) setDrafts((await api.listCommentDrafts(taskId)).filter((draft) => draft.state !== "submitted"));
      if (api.listWriteLog) setLog(await api.listWriteLog(taskId));
    } catch (error) { notifyRef.current("error", messageOf(error)); }
  }, [api, taskId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); }
    catch (error) { notifyRef.current("error", messageOf(error)); }
    finally { setBusy(false); await load(); }
  };

  if (!api.listJiraComments) return null;
  return <div className="flex flex-col gap-2 border-t border-border pt-3" aria-label="Jira comments">
    <div className="flex items-center justify-between">
      <span className="text-xs font-medium text-muted-foreground">Comments{comments !== null ? " (" + comments.total + ")" : ""}</span>
      <Button variant="ghost" size="sm" onClick={() => void load()}>Refresh</Button>
    </div>
    {drafts.map((draft) => <div key={draft.id} className="flex flex-col gap-1 rounded border border-border p-2 text-xs" aria-label="Comment draft">
      <p className="whitespace-pre-wrap break-words">{draft.body}</p>
      {draft.state === "pending" && <p className="text-muted-foreground">Waiting for your approval in the agent's thread. It is not sent.</p>}
      {draft.state === "failed" && <p className="text-muted-foreground">Jira rejected this comment.</p>}
      {draft.state === "unknown" && <p className="text-muted-foreground">This comment may already be in Jira. Check Jira, then mark it posted.</p>}
      <div className="flex gap-2">
        {draft.state === "unknown" && api.resolveComment && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.resolveComment!({ draftId: draft.id }))}>Mark posted</Button>}
        {api.discardComment && draft.state !== "submitting" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.discardComment!(draft.id))}>Discard</Button>}
      </div>
    </div>)}
    {comments !== null && comments.items.length === 0 && <p className="text-xs text-muted-foreground">No comments yet.</p>}
    {comments?.items.map((comment) => <div key={comment.id} className="rounded border border-border p-2 text-xs">
      <p className="text-muted-foreground">{comment.author} · {comment.createdAt}</p>
      <p className="whitespace-pre-wrap break-words">{comment.body}</p>
    </div>)}
    {log.length > 0 && <div aria-label="Sent to Jira" className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
      <span className="font-medium text-muted-foreground">Sent to Jira</span>
      {log.map((entry) => <p key={entry.id} className="text-muted-foreground">{entry.atIso} · {OUTCOME_TEXT[entry.outcome]} · {entry.length} characters · {PATH_TEXT[entry.path]}</p>)}
    </div>}
  </div>;
}
