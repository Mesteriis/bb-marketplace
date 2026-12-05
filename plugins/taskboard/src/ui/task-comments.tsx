import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CommentDraft, JiraIssueComment } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

/** Jira comments of one task: read live when opened; a comment is sent only by the owner's click. */
export function TaskComments({ taskId, api, notify }: { taskId: string; api: TaskboardApi; notify: Notify }) {
  const [comments, setComments] = useState<{ items: JiraIssueComment[]; total: number } | null>(null);
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // The host may hand over a new notify on every render; loading must not depend on its identity.
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  const load = useCallback(async () => {
    try {
      if (api.listJiraComments) { const result = await api.listJiraComments(taskId); setComments({ items: result.comments, total: result.total }); }
      if (api.listCommentDrafts) setDrafts((await api.listCommentDrafts(taskId)).filter((draft) => draft.state !== "submitted"));
    } catch (error) { notifyRef.current("error", messageOf(error)); }
  }, [api, taskId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try { await work(); if (done !== undefined) notifyRef.current("success", done); }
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
      {draft.state === "unknown" && <p className="text-muted-foreground">This comment may already be in Jira. Check Jira, then mark it posted.</p>}
      {draft.state === "failed" && <p className="text-muted-foreground">Jira rejected this comment.</p>}
      <div className="flex gap-2">
        {(draft.state === "pending" || draft.state === "failed") && api.postComment && <Button size="sm" disabled={busy} onClick={() => void act(() => api.postComment!(draft.id), "Comment posted")}>Post to Jira</Button>}
        {draft.state === "unknown" && api.resolveComment && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.resolveComment!({ draftId: draft.id }))}>Mark posted</Button>}
        {api.discardComment && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.discardComment!(draft.id))}>Discard</Button>}
      </div>
    </div>)}
    {comments !== null && comments.items.length === 0 && <p className="text-xs text-muted-foreground">No comments yet.</p>}
    {comments?.items.map((comment) => <div key={comment.id} className="rounded border border-border p-2 text-xs">
      <p className="text-muted-foreground">{comment.author} · {comment.createdAt}</p>
      <p className="whitespace-pre-wrap break-words">{comment.body}</p>
    </div>)}
    {api.prepareComment && api.postComment && <div className="flex flex-col gap-1">
      <textarea aria-label="New comment" className="rounded-md border border-input bg-transparent px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" rows={3} value={text} onChange={(event) => setText(event.target.value)} />
      <Button size="sm" variant="outline" disabled={busy || text.trim() === ""} onClick={() => void act(async () => { const draft = await api.prepareComment!({ taskId, body: text }); setText(""); await api.postComment!(draft.id); }, "Comment posted")}>Add comment</Button>
    </div>}
  </div>;
}
