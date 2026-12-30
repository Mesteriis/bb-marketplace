import { blockPrecedence, type BlockState } from "./current-work.ts";

export function escalationPlan(facts: {
  task: BlockState; dispatch: { state: string }; sourceKind: "spawn" | "send"; outboxId?: string; attemptId?: string; code?: string;
}) {
  const escalated = { availability: "unknown", block_reason: "unknown_attempt_state" };
  const key = facts.sourceKind === "send" ? `send.reconciliation_required:${facts.outboxId}` : `${facts.code ?? "dispatch.unknown_attempt_state"}:${facts.attemptId}`;
  return {
    escalate: facts.dispatch.state === "unknown",
    task: blockPrecedence(facts.task, escalated) === "replace" ? "set_unknown" : "keep",
    attempt: "unknown", question: { key },
  } as const;
}

export function clearPlan(blocks: { spawn: boolean; sends: readonly string[] }, cleared: { kind: "spawn" | "send"; outboxId?: string }) {
  if (cleared.kind === "spawn") return { restore: blocks.spawn && blocks.sends.length === 0 };
  return { restore: !blocks.spawn && blocks.sends.length === 1 && blocks.sends[0] === cleared.outboxId };
}

export function reconcileStartAction(facts: { dispatch: { state: string }; intent: { kind: string; state: string } | null }) {
  const intent = facts.intent;
  if (intent?.state === "unknown" && intent.kind === "send") return "reconcile_send";
  if (facts.dispatch.state === "unknown") return "reconcile";
  if (facts.dispatch.state === "bound" && intent?.state === "unknown" && intent.kind === "spawn") return "close_intent_done";
  return "none";
}

export function nextDue(facts: { settleAt?: number; now: number; guardEveryMs: number; lastGuardAt: number; sendUnknown: readonly string[] }) {
  return { reconcileAt: facts.settleAt, runGuard: facts.now - facts.lastGuardAt >= facts.guardEveryMs, reconcileSend: facts.sendUnknown };
}

interface ThreadRef {
  readonly nodeId: string;
  readonly threadId: string;
}

export function bindingWinner(facts: {
  fromEvent: { threadRef: ThreadRef };
  fromResponse: { threadRef: ThreadRef; isRepeat: boolean } | null;
}) {
  const x = facts.fromEvent.threadRef;
  const response = facts.fromResponse;
  if (!response) return { bindTo: x, escalate: null };
  const y = response.threadRef;
  if (x.nodeId === y.nodeId && x.threadId === y.threadId) return { bindTo: y, escalate: null };
  return response.isRepeat ? { bindTo: y, escalate: x } : { bindTo: x, escalate: y };
}
