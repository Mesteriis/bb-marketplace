import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { OperationJob } from "../core/model.ts";
import { displayPath, join, parent } from "../core/path.ts";
import { tempNameFor } from "../core/reconcile.ts";
import { parentSkipNote } from "../core/retry-note.ts";
import { bytes, damaged, date, shortPath, type EndpointView, type JobView, type Problem } from "./model.ts";
import { archiveReasonText } from "./archive-text.ts";
import { ProblemLine } from "./pane.tsx";
import { approvalState, batchRenameText, operationText, reasonText, ru, stateText } from "./strings.ts";

/** A finished batch rename that left items pending: those were returned to their places, not renamed. */
export function returnedPendingNote(job: OperationJob): boolean {
  const finished = job.state === "completed" || job.state === "failed" || job.state === "unknown" || job.state === "cancelled";
  return finished && job.plan.kind === "rename" && job.plan.items.length > 1 && job.items.some(({ outcome }) => outcome === "pending");
}

/**
 * Owner-only: where an unconfirmed item may still hold its temporary name. Only unknown items get a hint: batch renames
 * (a single rename has no temporary names), and copies and moves, whose temporary file lives beside the target (a provider that
 * writes straight to the object, S3, has none; SMB is named by smbTempHint instead).
 */
export function tempNameHint(job: OperationJob): string | null {
  const renames = job.plan.kind === "rename" && job.plan.items.length > 1;
  const writes = job.plan.kind === "copy" || job.plan.kind === "move";
  if (!renames && !writes) return null;
  const paths = job.items.flatMap((item, index) => {
    const planned = job.plan.items[index];
    if (item.outcome !== "unknown" || !planned) return [];
    // S3 writes straight to the object (no temporary file); SMB has its own note (smbTempHint), so it is named once.
    if (writes && (planned.target === null || planned.target.endpoint.startsWith("s3:") || planned.target.endpoint.startsWith("smb:"))) return [];
    const dir = parent(renames ? planned.source!.path : planned.target!.path);
    return dir ? [displayPath(join(dir, tempNameFor(job.id, index)))] : [];
  });
  if (paths.length === 0) return null;
  return writes ? batchRenameText.copyTempNames(paths) : batchRenameText.tempNames(paths);
}

/**
 * Owner-only: a copy or move to SMB whose result is unknown may have left its temporary file beside the target. SMB cannot prove
 * after a lost connection that a temp file is the one this job wrote, so it is never removed for you: the hint names it.
 */
export function smbTempHint(job: OperationJob): string | null {
  if (job.plan.kind !== "copy" && job.plan.kind !== "move") return null;
  const paths = job.items.flatMap((item, index) => {
    const target = job.plan.items[index]?.target;
    const dir = target && target.endpoint.startsWith("smb:") ? parent(target.path) : null;
    return item.outcome === "unknown" && dir ? [displayPath(join(dir, tempNameFor(job.id, index)))] : [];
  });
  return paths.length ? batchRenameText.smbTempNames(paths) : null;
}

const plurals = new Intl.PluralRules("ru");
const pluralIndex = { one: 0, few: 1, many: 2, other: 2, two: 2, zero: 2 } as const;
const cancellable = new Set(["pending", "running", "awaiting_decision", "interrupted"]);
// S17: те же конечные состояния, что принимает ядро повтора.
const retryable = new Set(["completed", "failed", "cancelled", "unknown"]);
// Items a retry can still act on: unfinished, or skipped only because of a directory above them.
const hasUnfinished = (job: OperationJob) => job.items.some(({ outcome, error }) => outcome === "failed" || outcome === "pending"
  || outcome === "unknown" || (outcome === "skipped" && error === parentSkipNote));
/** S17: the result of the last retry request for a job: nothing to retry, or files waiting for a check. */
export type RetryNote = { kind: "nothing" } | { kind: "waiting"; count: number };
const stateIcons = {
  pending: "Clock", approval: "Lock", running: "Play", awaiting_decision: "CircleQuestion",
  completed: "CircleCheck", failed: "AlertTriangle", cancel_requested: "Clock",
  cancelled: "CircleX", interrupted: "Pause", unknown: "CircleQuestion",
};

function JobCard({ job, endpoints, compact, onInspect, onSkip, onCancel, onRetry, retryNotes, onConfirmArchive }: {
  job: JobView; endpoints: EndpointView[]; compact?: boolean;
  onInspect: (job: OperationJob) => void; onSkip: (job: OperationJob) => void; onCancel: (job: OperationJob) => void;
  onRetry?: (job: OperationJob) => void; retryNotes?: Record<string, RetryNote>;
  onConfirmArchive?: (job: OperationJob) => void;
}) {
  if (damaged(job)) return <article className="cm-job" aria-label={ru.damaged}>
    <strong>{ru.damaged}</strong><span className="cm-meta">{job.id}</span>
    <time className="cm-meta" dateTime={job.createdAt}>{date(job.createdAt ?? null)}</time>
  </article>;
  const { plan, progress, pendingConflict } = job;
  const endpoint = endpoints.find((entry) => entry.id === (plan.targetEndpoint ?? plan.sourceEndpoint));
  const targetPath = plan.targetDir?.path ?? plan.items[0]?.target?.path;
  const target = targetPath ? displayPath(targetPath) : "";
  const compactTarget = targetPath ? shortPath(targetPath) : "";
  const count = plan.items.length;
  const units = plan.items.every((item) => item.kind === "file") ? ru.fileCount : ru.objectCount;
  const heading = operationText[plan.kind] + " " + count + " " + units[pluralIndex[plurals.select(count)]];
  const total = BigInt(progress.bytesTotal);
  const percent = job.state === "completed" ? 100 : total > 0n
    ? Number(BigInt(progress.bytesDone) * 100n / total)
    : progress.itemsTotal ? Math.floor(progress.itemsDone * 100 / progress.itemsTotal) : 0;
  const state = job.awaitsOwner ? "approval" : job.state;
  const label = state === "approval" ? approvalState : stateText[state];
  const status = <span className="cm-job-tone"><Icon name={stateIcons[state]} aria-hidden="true" />{label}</span>;
  const conflict = job.state === "awaiting_decision" ? pendingConflict : null;

  if (compact) return <article className="cm-job cm-mini-job" aria-label={operationText[plan.kind]} data-state={state}>
    <div className="cm-mini-line">
      <Icon name={plan.initiator.kind === "owner" ? "UserRound" : "Bot"} />
      <span title={target || undefined}>{conflict ? reasonText[conflict.reason] : operationText[plan.kind] + (endpoint ? " → " + endpoint.label : "")}</span>
      {conflict && <Button size="sm" variant="outline" data-conflict-id={conflict.id} onClick={() => onInspect(job)}>{ru.compactResolve}</Button>}
      {job.awaitsOwner && <Button size="sm" variant="outline" onClick={() => onInspect(job)}>{ru.inspectPlan}</Button>}
      {job.state === "running" && <span>{percent}%</span>}
    </div>
    {status}
    {job.state === "running" && <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={percent} className="cm-progress"><span style={{ width: percent + "%" }} /></div>}
  </article>;

  return <article className="cm-job" aria-label={operationText[plan.kind]} data-state={state}>
    <strong><Icon name={plan.initiator.kind === "owner" ? "UserRound" : "Bot"} />
      <span title={target || undefined}>{heading}{endpoint && <> {target ? "→ " : "· "}{endpoint.label}</>}
        {compactTarget && <>:{compactTarget}</>}</span></strong>
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="cm-progress">
      <span style={{ width: percent + "%" }} />
    </div>
    <div className="cm-meta">{status} · {plan.initiator.kind === "owner"
      ? ru.owner : ru.thread + " " + plan.initiator.threadId}</div>
    <div className="cm-meta">{progress.itemsDone} / {progress.itemsTotal}
      {total > 0n && <> · {bytes(progress.bytesDone)} / {bytes(progress.bytesTotal)}</>}</div>
    {pendingConflict && <div className="cm-meta">{reasonText[pendingConflict.reason]}</div>}
    {job.error && <ProblemLine problem={{ code: job.error.code, message: (job.error.reason && archiveReasonText(job.error.code, job.error.reason)) || "" }} />}
    <ItemProblems job={job} />
    {tempNameHint(job) && <div className="cm-meta" role="note">{tempNameHint(job)}</div>}
    {smbTempHint(job) && <div className="cm-meta" role="note">{smbTempHint(job)}</div>}
    {returnedPendingNote(job) && <div className="cm-meta" role="note">{batchRenameText.returnedPending}</div>}
    {retryNotes?.[job.id] && <div className="cm-meta">{retryNotes[job.id].kind === "nothing"
      ? ru.retryNothing : ru.retryWaitsForCheck((retryNotes[job.id] as { count: number }).count)}</div>}
    <div className="cm-actions">
      {conflict && <Button size="sm" data-conflict-id={conflict.id} onClick={() => onInspect(job)}>{ru.resolve}</Button>}
      {conflict && (conflict.allowedResolutions?.includes("skip") ?? true) &&
        <Button size="sm" variant="outline" onClick={() => onSkip(job)}>{ru.skip}</Button>}
      {job.awaitsOwner && <Button size="sm" variant="outline" onClick={() => onInspect(job)}>{ru.inspectPlan}</Button>}
      {cancellable.has(job.state) && !job.awaitsOwner && !conflict &&
        <Button size="sm" variant="outline" onClick={() => onCancel(job)}>{ru.cancelJob}</Button>}
      {onConfirmArchive && job.error?.reason === "archive_copy" && (job.state === "interrupted" || job.state === "pending") && !job.awaitsOwner &&
        <Button size="sm" onClick={() => onConfirmArchive(job)}>{ru.archive.confirmCopy}</Button>}
      {onRetry && retryable.has(job.state) && hasUnfinished(job) && !job.awaitsOwner && !conflict &&
        <Button size="sm" variant="outline" onClick={() => onRetry(job)}>{ru.retryUnfinished}</Button>}
    </div>
  </article>;
}

export type QueueProps = {
  jobs: JobView[]; endpoints: EndpointView[]; error: Problem | null; loading: boolean;
  onInspect: (job: OperationJob) => void; onSkip: (job: OperationJob) => void; onCancel: (job: OperationJob) => void;
  /** S17: the last retry result, by job id. */
  retryNotes?: Record<string, RetryNote>;
  /** S17: optional, so a host without the retry wiring still renders the queue. */
  onRetry?: (job: OperationJob) => void;
  /** S14a: opens the question that lets a job wait for the copy of its archive go on. */
  onConfirmArchive?: (job: OperationJob) => void;
};
export function Queue({ compact, open, selection, id, collapse, ...props }: QueueProps & {
  compact?: boolean; open: boolean; id: string; collapse?: () => void; selection: { count: number; size: string; destination: string; fullDestination: string };
}) {
  const active = props.jobs.find((job) => !damaged(job) && (job.state === "running" || job.awaitsOwner));
  const conflict = props.jobs.find((job) => !damaged(job) && job.state === "awaiting_decision");
  const displayed = compact && !open ? [active, conflict].filter((job): job is JobView => !!job) : props.jobs;
  return <aside id={id} className="cm-queue" aria-label={ru.queue} data-open={open}>
    <h2><Icon name="ListTodo" /> {ru.queue}<span className="cm-count">{props.jobs.length}</span>
      {collapse && <Button size="sm" variant="ghost" aria-label={ru.collapseQueue} aria-controls={id} data-close-queue onClick={collapse}><Icon name="PanelRight" /></Button>}
    </h2>
    <div className="cm-jobs">
      {props.error && <ProblemLine problem={props.error} />}
      {props.loading && <div className="cm-empty">{ru.busy}</div>}
      {!props.loading && props.jobs.length === 0 && <div className="cm-empty">{ru.emptyQueue}</div>}
      {displayed.map((job) => <JobCard key={job.id} {...props} job={job} compact={compact && !open} />)}
    </div>
    {!compact && <div className="cm-selection">
      <strong>{ru.selection}</strong>
      <div><span>{ru.items}</span><span>{selection.count}</span></div>
      <div><span>{ru.size}</span><span>{selection.size}</span></div>
      <div><span>{ru.target}</span><span title={selection.fullDestination}>{selection.destination}</span></div>
    </div>}
  </aside>;
}

const ITEM_LINES = 50;

/** The pair of a failed item as a line with the entry name; the first 50, then how many more there are. */
function ItemProblems({ job }: { job: OperationJob }) {
  const lines: { index: number; text: string }[] = [];
  let more = 0;
  job.items.forEach((item, index) => {
    const text = item.code && item.reason ? archiveReasonText(item.code, item.reason) : null;
    if (!text) return;
    if (lines.length < ITEM_LINES) lines.push({ index, text });
    else more++;
  });
  return <>
    {lines.map(({ index, text }) => {
      const name = job.plan.items[index]?.source?.path.segments.at(-1);
      return <div key={index} className="cm-meta" role="note">{name ? displayPath({ segments: [name] }).replace(/^\//, "") + ": " : ""}{text}</div>;
    })}
    {more > 0 && <div className="cm-meta" role="note">{ru.moreItems(more)}</div>}
  </>;
}
