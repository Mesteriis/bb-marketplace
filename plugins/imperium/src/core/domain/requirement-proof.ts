import type { EvidenceLevel, LiveRow } from "./live.ts";
import type { RequirementNeighbor } from "./requirement-observation.ts";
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
  readonly reasonText?: string;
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
  readonly level?: EvidenceLevel;
  readonly live?: LiveRow;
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
      readonly exitCode: number | null; readonly timedOut: boolean; readonly saved: boolean; readonly neighbor?: RequirementNeighbor };

type CommandProof = Extract<RequirementProof, { kind: "command" }>;

/** Вход содержит только применимые к принятому плану источники текущих кругов. */
export interface RequirementFacts {
  readonly candidateHead: string | null;
  readonly allWorkReady: boolean;
  readonly stopped: boolean;
  readonly proofs: readonly RequirementProof[];
  readonly gap: RequirementGap;
  readonly level?: EvidenceLevel;
  readonly live?: LiveRow;
}

const commandOn = (proof: RequirementProof, head: string | null): proof is CommandProof =>
  proof.kind === "command" && proof.head === head && proof.saved && !proof.timedOut && proof.exitCode !== null;

export const isLiveLevel = (level: EvidenceLevel | undefined): level is "запуск" | "окно" => level === "запуск" || level === "окно";

function absentProof(reasonText: string): RequirementOutcome {
  return { state: "unchecked", reason: "proof_missing", reasonText };
}

function liveOutcome(level: "запуск" | "окно", row: LiveRow | undefined): RequirementOutcome {
  if (!row) return absentProof("Нет отчёта живой приёмки на общей версии");
  if (row.state === "unchecked") return absentProof(row.reason ?? "Приёмщик не выполнил проверку");
  if (row.state === "fail") return { state: "failed", reason: "candidate_failed", reasonText: "Приёмщик наблюдал ошибку" };
  if (level === "окно" && !row.shot) return absentProof("В отчёте приёмщика нет снимка окна");
  return { state: "fulfilled", reason: "manual_passed", reasonText: "Подтверждено живой приёмкой" };
}

export function requirementOutcome({ candidateHead, allWorkReady, stopped, proofs, gap, level, live }: RequirementFacts): RequirementOutcome {
  const commands = proofs.filter((proof): proof is CommandProof => commandOn(proof, candidateHead));
  if (commands.some((proof) => proof.exitCode !== 0)) return { state: "failed", reason: "candidate_failed" };
  if (proofs.some((proof) => proof.kind === "negative_verdict")) return { state: "failed", reason: "negative_verdict" };
  if (stopped) return { state: "failed", reason: "work_stopped" };
  if (allWorkReady && candidateHead !== null) {
    if (isLiveLevel(level)) return liveOutcome(level, live);
    if (level === "связка" && !commands.some(({ neighbor }) => neighbor !== undefined)) {
      return absentProof(gap === "proof_missing" ? "Нет проверки с настоящим соседом" : "Связка не проверена на общей версии");
    }
    if (commands.length) return { state: "fulfilled", reason: "command_passed" };
    if (level === undefined && proofs.some((proof) => proof.kind === "manual" && proof.head === candidateHead)) return { state: "fulfilled", reason: "manual_passed" };
  }
  if (allWorkReady && isLiveLevel(level) && gap === "proof_missing") return liveOutcome(level, undefined);
  return { state: "unchecked", reason: gap === "proof_missing" && proofs.length ? "not_checked_on_candidate" : gap };
}

export function requirementCounts(rows: readonly Pick<RequirementOutcome, "state">[]): RequirementCounts {
  const counts = { fulfilled: 0, unchecked: 0, failed: 0 };
  for (const { state } of rows) counts[state]++;
  return counts;
}
