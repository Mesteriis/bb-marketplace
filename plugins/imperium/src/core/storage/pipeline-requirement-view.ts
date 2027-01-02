import type { LiveRow } from "../domain/live.ts";
import { readCurrentLive } from "./live-store.ts";
import type { RequirementProof } from "../domain/requirement-observation.ts";
import { isLiveLevel, requirementCounts, requirementOutcome, type RequirementEvidence, type RequirementFacts, type RequirementGap,
  type RequirementRow, type RunRequirements } from "../domain/requirement-proof.ts";
import type { RequirementItem } from "../domain/pipeline-requirements.ts";
import { sha256Hex } from "./hash-chain.ts";
import { acceptanceGroup, acceptedWork, readRequirementData, requirementBasis, reviewsOf, stepsOf, type RequirementData, type Work } from "./pipeline-requirement-facts.ts";
import { offeredRequirementSnapshot, readRequirementFailures } from "./pipeline-requirement-snapshot.ts";
import type { Recorded } from "./pipeline-requirement-verdict.ts";
import { requirementsVersion } from "./pipeline-requirements.ts";
import { wholeCheckOf, type CheckCommand, type WholeCheckReport } from "./pipeline-whole-check.ts";
import type { SqlReader } from "./sql-port.ts";

type Available = Extract<RunRequirements, { status: "available" }>;
type Proof = RequirementFacts["proofs"][number];
interface Verdict {
  readonly review: Work;
  readonly record: Recorded;
  readonly proof: RequirementProof;
}

function currentVerdict(data: RequirementData, work: Work, review: Work): Recorded | undefined {
  const record = data.verdicts.get(review.taskId);
  if (!record || record.verifyTaskId !== review.taskId || record.runId !== data.runId || record.attemptId !== review.attempt) return undefined;
  if (record.subjectTaskId !== work.taskId || record.round !== work.round) return undefined;
  const { planTaskId, planRound, planHead } = data.plan.origin;
  if (record.plan.taskId === planTaskId && record.plan.round === planRound && record.plan.head === planHead) return record;
}

function testerVerdicts(data: RequirementData, work: Work, id: string): Verdict[] {
  const steps = stepsOf(data, work);
  return reviewsOf(data, work).flatMap((review) => {
    const step = review.step === null ? undefined : steps[review.step];
    if (step?.kind !== "agent" || step.role !== "imperium-tester" || review.verdict === null) return [];
    const record = currentVerdict(data, work, review);
    const proof = record?.proofs.find((one) => one.id === id);
    if (!record || !proof || (proof.state === "fail" && record.head !== work.head)) return [];
    return [{ review, record, proof }];
  });
}

function verdictEvidence({ review, record }: Verdict): RequirementEvidence | undefined {
  if (!review.thread || !review.node) return undefined;
  return { kind: "verdict", proofKey: JSON.stringify(["verdict", review.taskId, record.attemptId]), verifyTaskId: review.taskId,
    attemptId: record.attemptId, threadRef: { nodeId: review.node, threadId: review.thread }, sha: record.head, at: review.verdictAt,
    tester: { providerId: review.provider, model: review.model } };
}

interface MeasuredCommand extends CheckCommand {
  readonly criterionId: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly displayCommand?: string;
}

function measuredCommands(report: WholeCheckReport | undefined, usePassport: boolean): MeasuredCommand[] {
  if (!report) return [];
  const checks = report.checks.flatMap((one, index) => one.previousFailures?.length ? [] : [{ ...one, criterionId: String(index + 1) }]);
  const project = report.projectCheck;
  if (!usePassport || !project?.sourceRefs?.length || project.candidate.head !== report.candidateHead
    || (project.outcome !== "pass" && project.outcome !== "fail") || checks.some(one => one.command === project.command)) return checks;
  return [...checks, { command: project.command, displayCommand: "Команда проекта", criterionId: "project",
    sourceRefs: project.sourceRefs, exitCode: project.candidate.exitCode, timedOut: false }];
}

function wholeEvidence(report: WholeCheckReport, { criterionId, exitCode, timedOut, displayCommand }: MeasuredCommand): RequirementEvidence {
  const checkRunId = JSON.stringify([report.runId, report.candidateHead, report.basis]);
  const key = criterionId === "project" ? criterionId : Number(criterionId) - 1;
  return { kind: "whole_check", proofKey: JSON.stringify(["whole_check", checkRunId, key]), checkRunId,
    criterionId, sha: report.candidateHead, command: displayCommand ?? "Команда проверки", exitCode, timedOut };
}

function measuredProof(report: WholeCheckReport, check: MeasuredCommand, state: "pass" | "prepared",
  neighbor?: RequirementProof["neighbor"]): { proof: Proof; evidence: RequirementEvidence } {
  const { exitCode, timedOut } = check;
  const proof: Proof = { kind: "command", state, head: report.candidateHead, exitCode, timedOut, saved: true };
  return { proof: neighbor === undefined ? proof : { ...proof, neighbor }, evidence: wholeEvidence(report, check) };
}

function outcomeProof(verdict: Verdict, report: WholeCheckReport | undefined,
  commands: readonly MeasuredCommand[]): { proof?: Proof; evidence?: RequirementEvidence } {
  const { record, proof, review } = verdict;
  if (proof.state === "fail" && review.verdict === "fail") return { proof: { kind: "negative_verdict" } };
  if (review.verdict !== "pass" || (proof.state !== "pass" && proof.state !== "prepared")) return {};
  if (proof.command === undefined) return { proof: { kind: "manual", head: record.head } };
  const candidate: Proof = { kind: "command", state: proof.state, head: record.head, exitCode: null, timedOut: false, saved: false };
  if (!report || report.runId !== record.runId) return { proof: candidate };
  const hash = record.commands.find((one) => one.number === proof.command)?.hash;
  const check = commands.find(({ command, sourceRefs }) => sha256Hex(command) === hash
    && sourceRefs.some(ref => ref.taskId === record.subjectTaskId && ref.round === record.round && ref.commandNo === proof.command));
  return check ? measuredProof(report, check, proof.state, proof.neighbor) : { proof: candidate };
}

function coveringChecks(report: WholeCheckReport, commands: readonly MeasuredCommand[], cards: readonly Work[]) {
  const rounds = new Map(cards.map(({ taskId, round }) => [taskId, round]));
  return commands.filter(({ sourceRefs }) => sourceRefs.some(ref => rounds.get(ref.taskId) === ref.round))
    .map(check => measuredProof(report, check, "pass"));
}

function cardCommandEvidence(reader: SqlReader, data: RequirementData, { record, proof }: Verdict): RequirementEvidence[] {
  const hash = record.commands.find((command) => command.number === proof.command)?.hash;
  if (!hash) return [];
  return data.checks.flatMap((check) => {
    if (check.taskId !== record.subjectTaskId || check.head !== record.head || !check.checkRunId) return [];
    const outputs = reader.all<{ criterionId: string; command: string }>(
      "SELECT criterion_id AS criterionId,command FROM check_command_output WHERE run_id = ? ORDER BY criterion_id", [check.checkRunId]);
    return outputs.filter(({ command }) => sha256Hex(command) === hash).map(({ criterionId }) => ({
      kind: "command", proofKey: JSON.stringify(["command", record.subjectTaskId, check.round, check.step, check.checkRunId, criterionId]),
      taskId: record.subjectTaskId, round: check.round, step: check.step, checkRunId: check.checkRunId!, criterionId, sha: check.head,
    }));
  });
}

function gapOf(cards: readonly Work[], allReady: boolean): RequirementGap {
  if (cards.some(({ waiting }) => waiting === "command_unavailable" || waiting === "thread_failed")) return "host_unavailable";
  if (cards.some(({ waiting }) => waiting !== null)) return "waiting_owner";
  return allReady ? "proof_missing" : "work_pending";
}

interface ProjectionChecks {
  readonly whole: WholeCheckReport | undefined;
  readonly legacy: readonly MeasuredCommand[];
  readonly leveled: readonly MeasuredCommand[];
  readonly live: ReadonlyMap<string, LiveRow>;
}

function projectRow(reader: SqlReader, data: RequirementData, item: RequirementItem, context: ProjectionChecks): RequirementRow {
  const { whole: report, legacy, leveled } = context;
  const level = item.level;
  const positions = data.plan.positions.filter(({ covers }) => covers.includes(item.id));
  const sources = positions.flatMap(({ key }) => data.works.get(key) ?? []);
  const groups = sources.map((card) => acceptanceGroup(data, card));
  const cards = groups.flat();
  const allReady = sources.length > 0 && sources.length === positions.length && groups.every((group) => acceptedWork(data, group));
  const changedAt = data.changedAt.get(item.id);
  const verdicts = sources.flatMap((card) => testerVerdicts(data, card, item.id))
    .filter(({ review }) => changedAt === undefined || (review.verdictAt !== null && review.verdictAt > changedAt));
  const checked = verdicts.map((one) => outcomeProof(one, report, level === undefined ? legacy : leveled));
  const checks = level === "тест" && report ? [...checked, ...coveringChecks(report, leveled, cards)] : checked;
  const proofs = checks.flatMap(({ proof }) => proof ?? []);
  const evidence = [...checks.flatMap((one) => one.evidence ?? []), ...verdicts.flatMap((one) => {
    const link = verdictEvidence(one);
    return [...cardCommandEvidence(reader, data, one), ...(link ? [link] : [])];
  })];
  const gap = proofs.some((proof) => proof.kind === "command" && proof.timedOut) ? "host_unavailable" : gapOf(cards, allReady);
  const live = isLiveLevel(level) ? context.live.get(item.id) : undefined;
  const outcome = requirementOutcome({ candidateHead: report?.candidateHead ?? null, allWorkReady: allReady,
    stopped: cards.some(({ phase }) => phase === "cancelled"), proofs, gap, ...(level ? { level } : {}), ...(live ? { live } : {}) });
  const observation = isLiveLevel(level) ? live?.saw ?? null
    : verdicts.find((verdict, index) => outcome.state === "failed" ? checked[index]?.proof?.kind === "negative_verdict"
      : (verdict.proof.state === "pass" || verdict.proof.state === "prepared") && (level !== "связка" || verdict.proof.neighbor))?.proof.observed ?? null;
  return { id: item.id, title: item.title, check: item.check, expected: item.expected, observation,
    ...(level ? { level } : {}), ...(live ? { live } : {}),
    cardIds: cards.map(({ taskId }) => taskId), focusCardId: (cards.find(({ phase }) => phase !== "accepted") ?? cards[0])?.taskId ?? null,
    evidence: [...new Map(evidence.map((one) => [one.proofKey, one])).values()], ...outcome };
}

/** Отчёт текущего приёмщика. Хранилище подаёт только проверенные и очищенные строки. */
export interface RequirementLiveReport {
  readonly head: string;
  readonly basis: string;
  readonly rows: readonly LiveRow[];
}

export function requirementProjection(reader: SqlReader, runId: string, mode: "live" | "as_is" = "live", live?: RequirementLiveReport):
  { basis: string; view: Available } | undefined {
  const data = readRequirementData(reader, runId);
  if (!data) return undefined;
  const saved = mode === "as_is" ? undefined : wholeCheckOf(reader, runId);
  const report = saved?.basis === data.basis ? saved : undefined;
  const liveRows = live && report?.candidateHead === live.head && data.basis === live.basis ? live.rows : [];
  const waived = new Map((mode === "as_is" && live?.basis === data.basis ? live.rows : [])
    .filter(row => row.state === "unchecked").map(row => [row.id, row]));
  const legacy = measuredCommands(report, false);
  const context = { whole: report, legacy, leveled: data.plan.items.some(item => item.level) ? measuredCommands(report, true) : legacy,
    live: new Map(liveRows.map(row => [row.id, row])) };
  const previous = readRequirementFailures(reader, runId, data.basis, data.plan.revision);
  const rows = data.plan.items.map((item) => {
    const projected = projectRow(reader, data, item, context);
    const unchecked = isLiveLevel(item.level) ? waived.get(item.id) : undefined;
    const row: RequirementRow = unchecked ? { ...projected, state: "unchecked", reason: "proof_missing", reasonText: unchecked.reason, live: unchecked } : projected;
    const previousFailure = previous[item.id];
    return previousFailure ? { ...row, previousFailure } : row;
  });
  return { basis: data.basis, view: { status: "available", mode: "live", revision: data.plan.revision,
    checkedHead: report?.candidateHead ?? null, resultHead: null, counts: requirementCounts(rows), rows } };
}

interface Run {
  readonly campaign_id: string;
  readonly state: string;
  readonly wait_reason: string | null;
  readonly result_head: string | null;
}

export function readRunRequirements(reader: SqlReader, run: Run): RunRequirements {
  if (requirementsVersion(reader, run.campaign_id) !== 1) return { status: "legacy" };
  if (run.wait_reason === "result_ready" || run.state === "done") {
    const done = run.state === "done";
    const snapshot = offeredRequirementSnapshot(reader, run.campaign_id, run.result_head, done);
    if (!snapshot || (!done && snapshot.basis !== requirementBasis(reader, run.campaign_id))) return { status: "unavailable" };
    return snapshot.view;
  }
  return requirementProjection(reader, run.campaign_id, "live", readCurrentLive(reader, run.campaign_id))?.view ?? { status: "pending" };
}
