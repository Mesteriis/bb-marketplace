import { namedTestFailures, type CheckDigestRenderer } from "../../domain/check-digest.ts";
import { previousCardFailures } from "../../storage/pipeline-command-check.ts";
import { repairCardLimitReached } from "../../domain/pipeline-plan.ts";
import { cleanCheckDigest, cleanCheckOutput, cleanCheckTail } from "../../storage/check-output.ts";
import { checkNote } from "./check-note.ts";
import { schemeProposalRemoved } from "../../storage/project-scheme.ts";
import { performanceFindingText } from "../../domain/quality-performance.ts";
import { blocksPerformance } from "../../domain/quality-report.ts";
import { limitQualityReport } from "../../domain/quality-report-limits.ts";
import { ruleCommands } from "../../storage/project-rules.ts";
import { failedProjectCheck, ruleChecksCurrent, failedWholeCommand, replacedOfferKey, wholeCheckOf, wholeCheckKey, type CheckCommand, type CommandResult, type WholeCheckReport } from "../../storage/pipeline-whole-check.ts";
export { wholeCheckOf, wholeCheckKey, type WholeCheckReport } from "../../storage/pipeline-whole-check.ts";
import type { BranchResult, RequestBranchTarget } from "../../ports/request-branch.ts";
import { currentProjectSetting, shownProjectSetting, usesProjectCheck } from "./project-check-settings.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { requirementBasis } from "../../storage/pipeline-requirement-facts.ts";
import { requirementsVersion } from "../../storage/pipeline-requirements.ts";
import { offeredRequirementSnapshot } from "../../storage/pipeline-requirement-snapshot.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import type { CardFacts } from "./advance.ts";
import { mayReturn } from "./limits.ts";
import { isResearch } from "./research.ts";
import { patchCard, patchRun, readCard, readRun, readVersion, setCardRound, setRunState, type NewCard, type Stamp } from "./store.ts";
import { NOTE_KEY, type PipelineRun, type PipelineVersion } from "./types.ts";

export interface WholeCheckResult {
  readonly checks: readonly CommandResult[];
  readonly tail: string;
  readonly commandTails?: readonly string[];
  readonly projectTail?: string;
  readonly projectTails?: readonly { readonly command: string; readonly tail: string }[];
}

export interface WholeCheckPort {
  allowed(reader: SqlReader, scope: { campaign: string; project: string; task: string }): boolean;
  run(target: RequestBranchTarget, head: string, commands: readonly string[], stopped?: () => boolean,
    project?: { readonly baselineOf?: string; readonly projectCommand?: string; readonly projectCommands?: readonly string[] }): Promise<BranchResult<WholeCheckResult>>;
}

export const FIX_KEY = `${NOTE_KEY}whole-check:`;
const tailKey = (runId: string): string => `${wholeCheckKey(runId)}:tail`;
const asIsKey = (runId: string): string => `${wholeCheckKey(runId)}:as-is`;

export function forgetFailedWholeCheck(tx: Tx, runId: string): void {
  if (wholeCheckOf(tx, runId)?.outcome !== "fail") return;
  metaDelete(tx, wholeCheckKey(runId));
  metaDelete(tx, tailKey(runId));
}

function needsWholeCheck(reader: SqlReader, run: PipelineRun): boolean {
  if (typeof run.wait_params?.checkedCommands === "number" || run.wait_params?.asIsResultHead !== undefined
      || ruleCommands(reader, run.campaign_id).length > 0) return true;
  const commands = reader.get<{ found: number }>(
    "SELECT 1 AS found FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ? " +
      "AND c.kind IN ('work', 'conflict') AND t.phase = 'accepted' AND json_array_length(c.commands_json) > 0 LIMIT 1", [run.campaign_id],
  );
  if (commands === undefined || run.version === null) return false;
  const version = readVersion(reader, run.pipeline_id, run.version);
  return version !== undefined && !isResearch(version);
}

/** Запись RESULT.md связывает показанный SHA с проверкой либо с решением владельца. */
export function wholeOfferState(reader: SqlReader, run: PipelineRun): "unneeded" | "stale" | "bound" {
  if (run.wait_reason === "result_ready" && run.wait_params?.schemeRemoved !== 1 && schemeProposalRemoved(reader, run.campaign_id)) return "stale";
  if (!currentPassportOffer(reader, run)) return "stale";
  const marked = requirementsVersion(reader, run.campaign_id) === 1;
  if (!marked && !needsWholeCheck(reader, run)) return "unneeded";
  const { wait_params: params, result_head: head } = run;
  if (params === null || head === null) return "stale";
  const evidence = boundEvidence(reader, run.campaign_id, head, params);
  if (!evidence) return "stale";
  if (!marked) return "bound";
  const snapshot = offeredRequirementSnapshot(reader, run.campaign_id, head);
  return snapshot?.checkedHead === evidence.checkedHead && snapshot.basis === evidence.basis
    && snapshot.basis === requirementBasis(reader, run.campaign_id) ? "bound" : "stale";
}

function runPassportSetting(reader: SqlReader, run: PipelineRun): string | undefined {
  const version = run.version === null ? undefined : readVersion(reader, run.pipeline_id, run.version);
  if (!version || !usesProjectCheck(version)) return undefined;
  const project = reader.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [run.campaign_id])?.project_id;
  return project ? currentProjectSetting(reader, project) : undefined;
}

function currentPassportOffer(reader: SqlReader, run: PipelineRun): boolean {
  const current = runPassportSetting(reader, run);
  if (current === undefined) return true;
  const bound = run.wait_params?.checkedResultHead !== undefined || run.wait_params?.asIsResultHead !== undefined;
  const shown = run.wait_params?.projectSetting ?? (bound ? shownProjectSetting(wholeCheckOf(reader, run.campaign_id)) : "auto");
  return current === shown;
}

function boundEvidence(reader: SqlReader, runId: string, head: string, params: NonNullable<PipelineRun["wait_params"]>) {
  const proof = wholeCheckOf(reader, runId);
  if (params.asIsResultHead !== undefined) {
    const choice = wholeAsIs(reader, runId);
    if (choice && asIsMatches(choice, head, params) && asIsRulesCurrent(reader, runId, choice, proof)) return { checkedHead: null, basis: choice.basis };
    return undefined;
  }
  if (!ruleChecksCurrent(reader, runId, proof)) return undefined;
  if (params.checkedResultHead === head && proof?.outcome === "pass" && params.checkedHead === proof.candidateHead) {
    return { checkedHead: proof.candidateHead, basis: proof.basis };
  }
}

interface WholeAsIs {
  readonly candidateHead: string;
  readonly warning: string;
  readonly basis?: string;
  readonly projectSetting?: string;
  readonly rules?: string;
}

export function wholeAsIs(reader: SqlReader, runId: string): WholeAsIs | undefined {
  const raw = metaGet(reader, asIsKey(runId));
  return raw === undefined ? undefined : JSON.parse(raw) as WholeAsIs;
}

function asIsMatches(choice: WholeAsIs, head: string, params: NonNullable<PipelineRun["wait_params"]>): boolean {
  return params.asIsResultHead === head && params.wholeCheckHead === choice.candidateHead && params.wholeCheckWarning === choice.warning;
}

export function asIsRulesCurrent(reader: SqlReader, runId: string, choice: WholeAsIs, proof: WholeCheckReport | undefined): boolean {
  const groups = ruleCommands(reader, runId);
  if (!groups.length) return choice.rules === undefined;
  if (choice.rules !== sha256Hex(JSON.stringify(groups))) return false;
  return proof?.candidateHead !== choice.candidateHead || ruleChecksCurrent(reader, runId, proof);
}

export function forgetWholeAsIs(tx: Tx, runId: string): void {
  metaDelete(tx, asIsKey(runId));
}

function asIsTerms(params: PipelineRun["wait_params"]): WholeAsIs | undefined {
  const { wholeCheckHead: candidateHead, wholeCheckWarning: warning, wholeCheckBasis: basis } = params ?? {};
  if (typeof candidateHead === "string" && typeof warning === "string") {
    return { candidateHead, warning, ...(typeof basis === "string" ? { basis } : {}) };
  }
}

function asIsQuestion(reader: SqlReader, runId: string, taskId: string): WholeAsIs | undefined {
  const card = readCard(reader, taskId);
  if (card?.campaign_id !== runId || card.kind !== "summary" || card.asked_round !== card.round) return undefined;
  if (!["returns_exceeded", "limit_cards", "step_refused"].some((reason) => reason === card.wait_reason)) return undefined;
  const task = reader.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [taskId]);
  if (task === undefined || ["cancelled", "archived", "accepted"].includes(task.phase)) return undefined;
  return asIsTerms(card.wait_params);
}

/** У согласия свой след. Сохранённый провал остаётся провалом и не подтверждает требования. */
export function grantWholeAsIs(tx: Tx, runId: string, taskId: string, by: Stamp): boolean {
  const choice = asIsQuestion(tx, runId, taskId);
  if (choice === undefined || choice.basis !== requirementBasis(tx, runId)) return false;
  const report = wholeCheckOf(tx, runId);
  const run = readRun(tx, runId);
  const setting = report?.candidateHead === choice.candidateHead ? shownProjectSetting(report) : run && runPassportSetting(tx, run);
  const groups = ruleCommands(tx, runId);
  const rules = groups.length ? { rules: sha256Hex(JSON.stringify(groups)) } : {};
  if (report?.candidateHead === choice.candidateHead && !ruleChecksCurrent(tx, runId, report)) return false;
  metaSet(tx, asIsKey(runId), JSON.stringify({ ...choice, ...rules, ...(setting === undefined ? {} : { projectSetting: setting }) }), by.now, by.actor);
  if (report?.outcome === "pass") metaDelete(tx, wholeCheckKey(runId));
  return patchCard(tx, taskId, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
}

export function wholeFailureWarning(report: WholeCheckReport): string {
  const failed = report.checks.find(failedWholeCommand);
  const project = failedProjectCheck(report);
  if (failed === undefined && project) return `Общая проверка не пройдена: ${project.command}, код ${project.candidate.exitCode}`;
  if (failed === undefined && report.architecture?.failed) return report.architecture.note;
  if (failed === undefined) return report.quality?.report.findings.some(blocksPerformance)
    ? "В общей проверке повторились ошибки команды замера" : "Не удалось подтвердить результат общей проверки";
  const command = failed.displayCommand ?? failed.command;
  if (failed.timedOut) return `Общая проверка не выполнена: истёк срок выполнения команды ${command}`;
  return `Общая проверка не пройдена: ${command}, код ${failed.exitCode}`;
}

export function wholeUnavailableWarning(code: string): string {
  const reasons: Readonly<Record<string, string>> = {
    AdapterUnavailable: "команда не запустилась или машина не ответила",
    check_unavailable: "запуск команд проверки недоступен",
    permission_denied: "нет разрешения на запуск проверки",
    copy_head_changed: "команда сменила вершину копии",
  };
  return `Общая проверка не выполнена: ${reasons[code] ?? `сбой запуска (${code})`}`;
}

export function safeWholeReport(tx: Tx, proof: WholeCheckReport): WholeCheckReport {
  const clean = cleanerOf(tx);
  const checks = proof.checks.map(({ digest: input, changedPaths, previousFailures, ...one }) => {
    const digest = cleanCheckDigest(tx, input);
    return { ...one, ...(digest === undefined ? {} : { digest }),
      ...(previousFailures ? { previousFailures: previousFailures.map(name => cleanCheckOutput(tx, name)) } : {}),
      ...(changedPaths ? { changedPaths: changedPaths.map(path => cleanCheckOutput(tx, path).slice(0, 256)) } : {}),
      ...(proof.basis === undefined ? {} : { displayCommand: clean?.record(one.command) ?? one.command }) };
  });
  const quality = proof.quality && { ...proof.quality, report: limitQualityReport(proof.quality.report, 500) };
  const architecture = proof.architecture;
  return { ...proof, checks, ...(quality ? { quality: clean?.record(quality) ?? quality } : {}),
    ...(architecture ? { architecture: { ...architecture, note: clean?.text(architecture.note) ?? architecture.note } } : {}) };
}

export function saveCheckedResult(tx: Tx, proof: WholeCheckReport, tail: string, now: number): void {
  const safe = safeWholeReport(tx, proof);
  const clean = cleanerOf(tx);
  const excerpt = safe.checks.some(({ digest }) => digest !== undefined) ? cleanCheckTail(tx, tail) : (clean?.text(tail) ?? tail).slice(-4000);
  const marked = proof.outcome === "fail" ? { ...safe, tailHash: sha256Hex(excerpt) } : safe;
  metaSet(tx, wholeCheckKey(proof.runId), JSON.stringify(marked), now, "pipeline");
  const key = tailKey(proof.runId);
  if (proof.outcome === "pass") metaDelete(tx, key);
  else metaSet(tx, key, excerpt, now, "pipeline");
}

export function brokenWholeTail(reader: SqlReader, report: WholeCheckReport | undefined): boolean {
  if (report?.outcome !== "fail") return false;
  const tail = metaGet(reader, tailKey(report.runId));
  return tail === undefined || (report.tailHash !== undefined && sha256Hex(tail) !== report.tailHash);
}

function savedFailure(reader: SqlReader, report: WholeCheckReport, render?: CheckDigestRenderer) {
  const failed = report.checks.find(failedWholeCommand);
  if (failed === undefined) {
    const project = failedProjectCheck(report);
    const kind = project === report.projectCheck ? "команды проекта" : "команды правила проекта";
    return project ? { command: project.command, sourceRefs: project.sourceRefs ?? [],
      what: `Исправьте сбой ${kind} на коммите ${report.candidateHead}.\nКоманда: ${project.command}\n\n${[project.reason, project.candidate.summary].filter(Boolean).join("\n")}`.slice(0, 4000) } : undefined;
  }
  const tail = metaGet(reader, tailKey(report.runId)) ?? "";
  const reason = failed.timedOut ? "Истёк срок выполнения." : `Код выхода: ${failed.exitCode}.`;
  const intro = `Исправьте сбой общей проверки заявки на коммите ${report.candidateHead}.\n`;
  const detail = render !== undefined && failed.digest !== undefined
    ? checkNote(render, { ...failed, command: failed.displayCommand ?? failed.command, tail, durationMs: failed.durationMs ?? 0 }, failed.digest, 4000 - intro.length)
    : `Команда: ${failed.command}\n${reason}\n\n${tail}`;
  const what = intro + detail;
  return { ...failed, what };
}

/** Доработка идёт теми же шагами, что и дополнительная карточка стадии по замечанию владельца. */
export function wholeRepair(
  reader: SqlReader, report: WholeCheckReport, version: PipelineVersion, run: PipelineRun, cards: readonly CardFacts[], render?: CheckDigestRenderer,
): Omit<NewCard, "task_id" | "campaign_id"> | string {
  const failure = savedFailure(reader, report, render);
  const issues = report.quality?.report.findings.filter(blocksPerformance) ?? [];
  const architecture = report.architecture?.failed ? report.architecture.note : undefined;
  if (failure === undefined && issues.length === 0 && architecture === undefined) return "whole_check_stage_unavailable";
  const source = failure?.sourceRefs.length ? cards.find(({ task_id }) => task_id === failure.sourceRefs[0]?.taskId)
    : cards.filter((card) => card.phase === "accepted" && card.kind === "work"
        && version.stages.some((stage) => stage.kind === "fanout" && stage.key === card.stage_key)).at(-1);
  const stage = version.stages.find(({ key }) => key === source?.stage_key);
  if (stage?.kind !== "fanout") return "whole_check_stage_unavailable";
  const fixes = new Set(cards.filter((card) => card.stage_key === stage.key && card.plan_key?.startsWith(FIX_KEY)).map((card) => card.plan_key));
  const plan_key = `${FIX_KEY}${report.candidateHead}`;
  if (!mayReturn(fixes.size, stage.returns) || fixes.has(plan_key)) return "returns_exceeded";
  if (repairCardLimitReached(cards, run.limits!.cards)) return "limit_cards";
  return {
    stage_key: stage.key, kind: "work", plan_key, role: source!.role, label: null,
    what: failure?.what ?? architecture ?? [`Устраните повторяющиеся ошибки команды замера на коммите ${report.candidateHead}.`,
      ...issues.slice(0, 19).map(({ performance }) => performanceFindingText(performance!))].join("\n"),
    commands: failure ? [failure.command] : [], subject_task_id: null, step: null, round: 1,
  };
}

export function resetCheckedOffer(tx: Tx, run: PipelineRun, by: Stamp, preserveEvidence = false): boolean {
  const current = readRun(tx, run.campaign_id);
  if (current?.rev !== run.rev || current.state !== "waiting_owner" || current.merging_head !== null) return false;
  if (current.result_head !== null) {
    metaSet(tx, replacedOfferKey(run.campaign_id), JSON.stringify({ rev: current.rev, head: current.result_head }), by.now, "pipeline");
  }
  const marked = requirementsVersion(tx, run.campaign_id) === 1;
  if (marked && !preserveEvidence) metaDelete(tx, wholeCheckKey(run.campaign_id));
  const summary = tx.get<{ id: string; round: number }>(
    "SELECT c.task_id AS id,c.round FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ? " +
      "AND c.kind = 'summary' AND c.asked_round = c.round AND t.phase NOT IN ('cancelled', 'archived', 'accepted') ORDER BY c.round DESC, c.rowid LIMIT 1", [run.campaign_id],
  );
  if (summary !== undefined) {
    if (marked) setCardRound(tx, summary.id, summary.round + 1, by);
    else patchCard(tx, summary.id, { asked_round: null }, by);
  }
  if (!preserveEvidence) forgetWholeAsIs(tx, run.campaign_id);
  patchRun(tx, run.campaign_id, { wait_reason: null, wait_params: null, wait_since: null, result_head: null }, by);
  return setRunState(tx, run.campaign_id, "running", by);
}

function origins(cards: readonly CardFacts[]) {
  return cards.filter(({ kind, phase, commands }) => (kind === "work" || kind === "conflict") && phase === "accepted" && commands?.length);
}

export function wholeCommands(cards: readonly CardFacts[]): CheckCommand[] {
  const commands = new Map<string, Array<CheckCommand["sourceRefs"][number]>>();
  for (const card of origins(cards)) {
    card.commands!.forEach((command, index) => {
      const ref = { taskId: card.task_id, round: card.round, commandNo: index + 1 };
      const known = commands.get(command);
      if (known === undefined) commands.set(command, [ref]);
      else known.push(ref);
    });
  }
  return Array.from(commands, ([command, sourceRefs]) => ({ command, sourceRefs }));
}

export function storedCheck(reader: SqlReader, runId: string, commands: readonly CheckCommand[]): WholeCheckReport | undefined {
  const saved = wholeCheckOf(reader, runId);
  if (brokenWholeTail(reader, saved)) return undefined;
  const plan = saved?.checks.map(({ command, sourceRefs }) => ({ command, sourceRefs }));
  return JSON.stringify(plan) === JSON.stringify(commands) ? saved : undefined;
}

function retainedFailures(reader: SqlReader, check: CheckCommand & CommandResult): readonly string[] {
  if (check.missing) return [];
  const names = namedTestFailures(check.digest, check);
  if (!names.length || !check.sourceRefs.length) return [];
  const onlyPrevious = check.sourceRefs.every(({ taskId, round }) => {
    const head = readCard(reader, taskId)?.head_commit ?? null;
    const known = previousCardFailures(reader, taskId, round, head)
      .filter(item => item.command === check.command && item.tool === check.digest?.tool);
    return names.every(name => known.some(item => item.old.includes(name)));
  });
  return onlyPrevious ? names : [];
}

export function checkReport(runId: string, candidateHead: string, commands: readonly CheckCommand[], results: readonly CommandResult[], reader?: SqlReader): WholeCheckReport | undefined {
  if (results.length !== commands.length || results.some(({ exitCode, timedOut }) => exitCode === null && !timedOut)) return undefined;
  const checks = commands.map((command, index) => {
    const check = { ...command, ...results[index]! };
    const previousFailures = reader === undefined ? [] : retainedFailures(reader, check);
    return previousFailures.length ? { ...check, previousFailures } : check;
  });
  return { runId, candidateHead, outcome: checks.some(failedWholeCommand) ? "fail" : "pass", checks };
}
