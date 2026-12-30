import type { RequirementsRevision } from "./pipeline-requirements.ts";

export type RequirementState = "fulfilled" | "unchecked" | "failed";
export type RequirementGap = "work_pending" | "waiting_owner" | "host_unavailable" | "proof_missing" | "facts_unavailable";
export type RequirementReason = RequirementGap | "candidate_failed" | "negative_verdict" | "work_stopped"
  | "command_passed" | "manual_passed" | "not_checked_on_candidate";

/** Только ссылки на факты, доступные через заявку. Ключ просмотра коммита берётся из снимка. */
export type RequirementEvidence = (
  | { readonly kind: "command"; readonly taskId: string; readonly round: number; readonly step: number;
      readonly checkRunId: string; readonly criterionId: string }
  | { readonly kind: "verdict"; readonly verifyTaskId: string; readonly attemptId: string;
      readonly threadRef: { readonly nodeId: string; readonly threadId: string };
      readonly at?: number | null;
      readonly tester?: { readonly providerId: string | null; readonly model: string | null } }
  | { readonly kind: "whole_check"; readonly checkRunId: string; readonly criterionId: string;
      readonly command: string; readonly exitCode: number | null; readonly timedOut: boolean }
) & { readonly proofKey: string; readonly sha: string | null };

export interface RequirementOutcome {
  readonly state: RequirementState;
  readonly reason: RequirementReason;
}

export interface PreviousRequirementFailure {
  readonly head: string | null;
  readonly reason: "candidate_failed" | "negative_verdict" | "work_stopped";
  readonly observation: string | null;
  readonly cardIds: readonly string[];
}

export interface RequirementRow extends RequirementOutcome {
  readonly id: string;
  readonly title: string;
  readonly check: string | null;
  readonly expected: string | null;
  readonly observation: string | null;
  readonly cardIds: readonly string[];
  readonly focusCardId: string | null;
  readonly evidence: readonly RequirementEvidence[];
  readonly previousFailure?: PreviousRequirementFailure;
}

export type RequirementCounts = Readonly<Record<RequirementState, number>>;

/** Поле requirements в ответе view.run. */
export type RunRequirements =
  | { readonly status: "legacy" | "pending" | "unavailable" }
  | {
    readonly status: "available";
    readonly mode: "live" | "snapshot";
    readonly revision: RequirementsRevision;
    readonly checkedHead: string | null;
    readonly resultHead: string | null;
    readonly counts: RequirementCounts;
    readonly rows: readonly RequirementRow[];
  };

type RequirementProof =
  | { readonly kind: "negative_verdict" }
  | { readonly kind: "manual"; readonly head: string | null }
  | { readonly kind: "command"; readonly state: "pass" | "prepared"; readonly head: string;
      readonly exitCode: number | null; readonly timedOut: boolean; readonly saved: boolean };

type CommandProof = Extract<RequirementProof, { kind: "command" }>;

/** Вход содержит только применимые к принятому плану источники текущих кругов. */
export interface RequirementFacts {
  readonly candidateHead: string | null;
  readonly allWorkReady: boolean;
  readonly stopped: boolean;
  readonly proofs: readonly RequirementProof[];
  readonly gap: RequirementGap;
}

const commandOn = (proof: RequirementProof, head: string | null): proof is CommandProof =>
  proof.kind === "command" && proof.head === head && proof.saved && !proof.timedOut && proof.exitCode !== null;

export function requirementOutcome({ candidateHead, allWorkReady, stopped, proofs, gap }: RequirementFacts): RequirementOutcome {
  const commands = proofs.filter((proof): proof is CommandProof => commandOn(proof, candidateHead));
  if (commands.some((proof) => proof.exitCode !== 0)) return { state: "failed", reason: "candidate_failed" };
  if (proofs.some((proof) => proof.kind === "negative_verdict")) return { state: "failed", reason: "negative_verdict" };
  if (stopped) return { state: "failed", reason: "work_stopped" };
  if (allWorkReady && candidateHead !== null) {
    if (commands.length) return { state: "fulfilled", reason: "command_passed" };
    if (proofs.some((proof) => proof.kind === "manual" && proof.head === candidateHead)) return { state: "fulfilled", reason: "manual_passed" };
  }
  return { state: "unchecked", reason: gap === "proof_missing" && proofs.length ? "not_checked_on_candidate" : gap };
}

export function requirementCounts(rows: readonly Pick<RequirementOutcome, "state">[]): RequirementCounts {
  const counts = { fulfilled: 0, unchecked: 0, failed: 0 };
  for (const { state } of rows) counts[state]++;
  return counts;
}
