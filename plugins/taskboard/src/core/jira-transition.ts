// A Jira status change asked for by an agent. Proposing is a read: it resolves
// the transition against what Jira allows now and fixes what the owner will be
// shown. The move itself happens only in performApprovedTransition, which the
// server calls after the owner approves that exact transition (a hash of the
// task, issue, transition and the status it leads to) in the BB form.
import { DomainError } from "./errors.ts";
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
  hash: string;
}

export { transitionContentHash };

/** Resolves a transition by id, or by its name or the status it leads to (no case), among those Jira allows now. */
export async function proposeTransition(input: { taskId: string; transition: string }, deps: SyncDeps): Promise<TransitionProposal> {
  const { issueKey, connectionId } = jiraTaskTarget(input.taskId, deps);
  const task = deps.store.getTask(input.taskId)!;
  const transitions = await jiraClientFor(connectionId, deps).getTransitions(issueKey);
  const wanted = input.transition.trim().toLowerCase();
  const byId = transitions.filter((candidate) => candidate.id === input.transition.trim());
  const byName = transitions.filter((candidate) => candidate.name.toLowerCase() === wanted || candidate.toName.toLowerCase() === wanted);
  const matches = byId.length === 1 ? byId : byName;
  if (matches.length === 0) throw new DomainError("not_found", "Jira offers no such transition for this task");
  if (matches.length > 1) throw new DomainError("invalid", "Several transitions match; use the transition id");
  const match = matches[0]!;
  const from = deps.store.listColumns(task.boardId).find((column) => column.id === task.status)?.name ?? "";
  return { taskId: task.id, issueKey, title: task.title, fromStatus: from, transitionId: match.id, transitionName: match.name, toName: match.toName, hash: transitionContentHash(task.id, issueKey, match.id, match.toName) };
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
export async function performApprovedTransition(input: { taskId: string; transitionId: string; hash: string }, deps: TransitionDeps): Promise<Task> {
  const { issueKey, connectionId } = jiraTaskTarget(input.taskId, deps);
  const record = (outcome: "submitted" | "failed" | "unknown" | "mismatch", length: number) => deps.log.add({
    id: deps.idgen.newId(), atIso: deps.clock.now().toISOString(), taskId: input.taskId, kind: "jira_transition", draftId: input.taskId,
    contentHash: input.hash, length, outcome, path: "form", remoteId: null,
  });
  const current = (await jiraClientFor(connectionId, deps).getTransitions(issueKey)).find((candidate) => candidate.id === input.transitionId);
  if (current === undefined) {
    record("mismatch", 0);
    throw new DomainError("not_found", "Jira no longer offers that transition");
  }
  if (transitionContentHash(input.taskId, issueKey, current.id, current.toName) !== input.hash) {
    record("mismatch", current.toName.length);
    throw new DomainError("invalid", "The approval does not match this transition");
  }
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
    const moved = await applyTransition(connectionId, issueKey, current.id, watched);
    record("submitted", current.toName.length);
    return moved;
  } catch (error) {
    const state = failureState(error, answer);
    record(state, current.toName.length);
    // Jira accepted the move but a local step failed: tell the caller the move happened.
    if (answer === "accepted") throw new DomainError("network", "Jira may have changed the status; check it before any retry");
    throw error;
  }
}
