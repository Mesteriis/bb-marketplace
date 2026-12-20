// A Jira status change asked for by an agent. Proposing is a read: it resolves
// the transition against what Jira allows now and fixes what the owner will be
// shown. The move itself happens only in performApprovedTransition, which the
// server calls after the owner approves that exact transition (a hash of the
// task, issue, transition and the status it leads to) in the BB form.
import { DomainError } from "./errors.ts";
import type { JiraTransitionView } from "./jira.ts";
import { jiraTaskTarget } from "./jira-comments.ts";
import type { Task } from "./model.ts";
import type { WriteLog } from "./ports.ts";
import { transitionContentHash } from "./transition-hash.ts";
import { applyTransition, jiraClientFor, type SyncDeps } from "./sync.ts";

export interface TransitionDeps extends SyncDeps {
  log: WriteLog;
}

export interface TransitionProposal {
  taskId: string;
  issueKey: string;
  title: string;
  fromStatus: string;
  transitionId: string;
  transitionName: string;
  toName: string;
  resolution?: { id: string; name: string };
  hash: string;
}

export { transitionContentHash };

function selectedResolution(move: JiraTransitionView, resolutionId?: string) {
  if (resolutionId === undefined) {
    if (move.resolution?.required) throw new DomainError("invalid", "This Jira transition requires a resolutionId");
    return undefined;
  }
  const matches = move.resolution?.allowedValues.filter(option => option.id === resolutionId);
  if (matches?.length !== 1) throw new DomainError("invalid", "Jira does not offer that resolution for this transition");
  return matches[0]!;
}

/** Resolves a transition by id, or by its name or the status it leads to (no case), among those Jira allows now. */
export async function proposeTransition(input: { taskId: string; transition: string; resolutionId?: string }, deps: SyncDeps): Promise<TransitionProposal> {
  const { issueKey, connectionId } = jiraTaskTarget(input.taskId, deps);
  const task = deps.store.getTask(input.taskId)!;
  const transitions = await jiraClientFor(connectionId, deps).getTransitions(issueKey, true);
  const wanted = input.transition.trim().toLowerCase();
  const byId = transitions.filter((candidate) => candidate.id === input.transition.trim());
  const byName = transitions.filter((candidate) => candidate.name.toLowerCase() === wanted || candidate.toName.toLowerCase() === wanted);
  const matches = byId.length === 1 ? byId : byName;
  if (matches.length === 0) throw new DomainError("not_found", "Jira offers no such transition for this task");
  if (matches.length > 1) throw new DomainError("invalid", "Several transitions match; use the transition id");
  const match = matches[0]!;
  const resolution = selectedResolution(match, input.resolutionId);
  const from = deps.store.listColumns(task.boardId).find((column) => column.id === task.status)?.name ?? "";
  return { taskId: task.id, issueKey, title: task.title, fromStatus: from, transitionId: match.id, transitionName: match.name,
    toName: match.toName, ...(resolution ? { resolution } : {}), hash: transitionContentHash(task.id, issueKey, match.id, match.toName, resolution) };
}

/** What Jira answered to the POST: "accepted" (2xx), "refused" (any other status), or nothing (undefined). */
type PostAnswer = "accepted" | "refused" | undefined;

function failureState(error: unknown, answer: PostAnswer): "failed" | "unknown" {
  // Jira accepted the move, so any later error is local and says nothing about whether it happened.
  if (answer === "accepted") return "unknown";
  if (error instanceof DomainError && (error.kind === "auth" || error.kind === "not_found" || error.kind === "invalid" || error.kind === "conflict")) return "failed";
  return "unknown";
}

/**
 * Makes the approved transition. Call it only from the handler of the owner's
 * approval form. The transition must still lead to the status the owner saw: if
 * the workflow changed, nothing is sent.
 */
export async function performApprovedTransition(input: { taskId: string; transitionId: string; hash: string; resolutionId?: string; signal?: AbortSignal }, deps: TransitionDeps): Promise<Task> {
  const { issueKey, connectionId } = jiraTaskTarget(input.taskId, deps);
  const record = (outcome: "submitted" | "failed" | "unknown" | "mismatch", length: number) => deps.log.add({
    id: deps.idgen.newId(), atIso: deps.clock.now().toISOString(), taskId: input.taskId, kind: "jira_transition", draftId: input.taskId,
    contentHash: input.hash, length, outcome, path: "form", remoteId: null,
  });
  let length = 0;
  let verified = false;
  let answer: PostAnswer;
  const watched: SyncDeps = {
    ...deps,
    writeLog: undefined,
    fetchFn: async (url, init) => {
      const response = await (deps.fetchFn ?? fetch)(url, init);
      if ((init.method ?? "GET") === "POST") answer = response.ok ? "accepted" : "refused";
      return response;
    },
  };
  try {
    const moved = await applyTransition(connectionId, issueKey, input.transitionId, watched, (task, current) => {
      length = current.toName.length;
      const resolution = selectedResolution(current, input.resolutionId);
      if (input.signal?.aborted || task.id !== input.taskId ||
          transitionContentHash(task.id, issueKey, current.id, current.toName, resolution) !== input.hash) {
        throw new DomainError("invalid", "The approval does not match this transition or expired");
      }
      verified = true;
      return resolution?.id;
    });
    record("submitted", length);
    return moved;
  } catch (error) {
    const state = verified ? failureState(error, answer) : "mismatch";
    record(state, length);
    // Jira accepted the move but a local step failed: tell the caller the move happened.
    if (answer === "accepted") throw new DomainError("network", "Jira may have changed the status; check it before any retry");
    throw error;
  }
}
