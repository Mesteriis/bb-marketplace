import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { approvalPayloadSchema, durationText, type ApprovalDecision, type ApprovalPayload } from "../core/index.ts";

function WorklogReview({ rows }: Extract<ApprovalPayload, { kind: "worklog_batch" }>) {
  const total = rows.reduce((seconds, row) => seconds + row.durationSeconds, 0);
  return <>
    <strong>Log {rows.length} entries to Jira · {durationText(total)}</strong>
    <ol aria-label="Time entries" tabIndex={0} className="flex flex-col gap-2 overflow-y-auto" style={{ maxHeight: "min(42vh, 24rem)", overflowWrap: "anywhere" }}>
      {rows.map((row, index) => <li key={index} className="rounded bg-muted p-2">
        <p><strong>{index + 1}. <bdi>{row.target}</bdi> · {durationText(row.durationSeconds)}</strong></p>
        <time dateTime={row.startedAtIso}>{row.startedAtIso.replace("T", " ")}</time>
        <p className="text-xs text-muted-foreground"><bdi>{row.taskTitle}</bdi></p>
        <p className="whitespace-pre-wrap" dir="auto">{row.body || "(no comment)"}</p>
      </li>)}
    </ol>
    <p className="text-xs text-muted-foreground">Approval sends all listed entries in order. If a submission fails, earlier entries may already be logged.</p>
  </>;
}

/**
 * The owner's approval form for a write to an external system. It shows the
 * exact stored text; approving answers with the draft id and the hash it was
 * shown, which the server compares with the stored draft before sending.
 */
export function WriteApproval({ payload, submit, cancel }: { payload: unknown; submit: (value: ApprovalDecision) => Promise<void>; cancel: () => Promise<void> }) {
  const parsed = approvalPayloadSchema.safeParse(payload);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function settle(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try { await action(); }
    catch { inFlight.current = false; setFailed(true); setBusy(false); }
  }

  return <section aria-label="Approval" className="flex flex-col gap-2 rounded border border-border p-3 text-sm">
    {!parsed.success ? <p role="alert">This approval request is invalid.</p> :
      parsed.data.kind === "worklog_batch" ? <WorklogReview {...parsed.data} /> : <>
      <strong>{parsed.data.kind === "worklog" ? "Approve time log" : parsed.data.kind === "jira_transition" ? "Approve Jira status change" : "Approve Jira comment"}</strong>
      <p>{parsed.data.headline}: <bdi>{parsed.data.target}</bdi> {parsed.data.taskTitle}</p>
      <p className="whitespace-pre-wrap break-words rounded bg-muted p-2" aria-label="Text to send">{parsed.data.body === "" ? "(no comment)" : parsed.data.body}</p>
      <p className="text-xs text-muted-foreground">It is done exactly as shown, once, only if you approve.</p>
    </>}
    {failed && <p role="alert">BB could not submit the decision. Try again.</p>}
    <div className="flex gap-2">
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void settle(cancel)}>Cancel</Button>
      <Button size="sm" disabled={busy || !parsed.success} onClick={() => { if (parsed.success) void settle(() => submit({ draftId: parsed.data.draftId, hash: parsed.data.hash })); }}>Approve and send</Button>
    </div>
  </section>;
}
