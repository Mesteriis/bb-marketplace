import { isFinishStartedPause } from "../../domain/pipeline-launch.ts";
import { queueGraph } from "../../storage/code-graph.ts";
import { acceptProposedScheme, beginSchemeProposal } from "../../storage/project-scheme.ts";
import { queueMapRefresh, mapRefreshMayRun, runningMapRefresh } from "../../storage/project-map-refresh.ts";
import { waitForProjectMapCheck } from "../../storage/project-map-brief.ts";
import { INTRODUCTION_PIPELINE, isIntroduction } from "../../domain/introduction.ts";
import { activeIntroductionPlan, readIntroductionOptions, type IntroductionRecord } from "./introduction.ts";
import { allowProtectedPaths } from "./card-scope.ts";
import { forgetStall, restartStall } from "./stall.ts";
// К8 (T1575): порт записей прогона поверх хранилища конвейера.
import type { PipelineRunsPort, RunStamp } from "../../ports/pipeline-runs.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { researchSurvey } from "./research.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { answer, control, replacement, targetRefusal } from "./control.ts";
import { readCardFacts } from "./facts.ts";
import { opponentStage } from "./research.ts";
import { answerFailure, restartSilence } from "./watch.ts";
import { metaDelete, metaSet } from "../dispatch/meta-marks.ts";
import { mainResetKey } from "../../storage/main-thread-intents.ts";
import { stageNoteKey } from "../../storage/pipeline-stage-note.ts";
import { coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { requirementsVersion } from "../../storage/pipeline-requirements.ts";
import { noteMergeAfterDecision } from "../../storage/pipeline-merge.ts";
import { bindAcceptedRequirementSnapshot, readPlanWorkOrigin, savePlanWorkOrigin } from "../../storage/pipeline-requirement-snapshot.ts";
import { addCard, closeRun, createRun, markMerging, patchCard, patchRun, readCard, readCards, readPipeline, reviseRun, readRun, readVersion, setCardRound, setCardWhat, setRunState, setRunStage, startRun } from "./store.ts";
import type { PipelineRun } from "./types.ts";
import { requiresProjectChoice } from "./store.ts";
import { touchRun } from "./store.ts";
import { forgetFailedWholeCheck, forgetWholeAsIs, grantWholeAsIs, wholeOfferState } from "./whole-check.ts";
import { stopPipelineRun } from "./stop-run.ts";
import { clearCheckStarts } from "./check-attempts.ts";
import { schemeAuthor } from "./scheme-design.ts";
import { repeatLiveRepair } from "./live-repair.ts";

function pinSchemeAtStart(tx: Tx, campaignId: string, now: number): void {
  const run = readRun(tx, campaignId);
  if (!run || run.version === null) return;
  const version = readVersion(tx, run.pipeline_id, run.version);
  if (!version?.stages.some(stage => schemeAuthor(stage, "work", null))) return;
  const project = tx.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [campaignId])?.project_id;
  if (project) beginSchemeProposal(tx, campaignId, project, now);
}

const HOUR = 3_600_000;

/** Вопросы заявки, которые решает «Продолжить» (contract.md, `Waiting.actions`); остальные — другие команды. */
const RESUMABLE: ReadonlySet<string> = new Set(["limit_time", "limit_cards", "stage_ready", "profile_missing", "step_refused", "main_thread_closed"]);

/** Из `waiting_owner` продолжить можно, когда вопроса нет либо он из решаемых; после стадии — только названной. */
const resumable = ({ wait_reason, wait_params }: PipelineRun): boolean =>
  wait_reason === null || (RESUMABLE.has(wait_reason) && (wait_reason !== "stage_ready" || typeof wait_params?.stageKey === "string"));

/** Предел карточек поднимается ещё на столько же, сколько даёт версия. */
const moreCards = (tx: Tx, run: PipelineRun): NonNullable<PipelineRun["limits"]> =>
  ({ ...run.limits!, cards: run.limits!.cards + readVersion(tx, run.pipeline_id, run.version!)!.limits.cards });

/**
 * «Продолжить» снимает то, из-за чего заявка ждала (contract.md, стык 2): истёкшему сроку даёт часы версии от сейчас, пределу
 * карточек — ещё столько же, после стадии записывает её подтверждённой, с карточек снимает пометку этого вопроса. Без этого
 * следующий такт задал бы тот же вопрос или молчал. Зовётся после перехода в `running`: переход сам сдвигает срок.
 */
function lift(tx: Tx, run: PipelineRun, by: RunStamp): void {
  // «Продолжить» начинает счёт отказов пуска главного треда заново.
  const last = tx.get<{ n: number | null }>("SELECT MAX(rowid) AS n FROM outbox")!.n ?? 0;
  metaSet(tx, mainResetKey(run.campaign_id), String(last), by.now, by.actor);
  const granted = () => readVersion(tx, run.pipeline_id, run.version!)!.limits;
  patchRun(tx, run.campaign_id, {
    ...(run.wait_reason === "limit_time" ? { deadline_at: by.now + granted().runHours * HOUR } : {}),
    ...(run.wait_reason === "limit_cards" ? { limits: moreCards(tx, run) } : {}),
    ...(run.wait_reason === "stage_ready" ? { confirmed_stage_key: String(run.wait_params!.stageKey) } : {}),
    wait_reason: null, wait_params: null, wait_since: null,
  }, by);
  // Отказ шага у карточки — её собственный вопрос: «Продолжить» заявки без карточки на него не отвечает.
  if (run.wait_reason === "step_refused") return;
  for (const card of readCards(tx, run.campaign_id)) {
    if (card.wait_reason !== null && card.wait_reason === run.wait_reason) {
      patchCard(tx, card.task_id, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
    }
  }
}

function confirmNote(tx: Tx, run: PipelineRun, by: RunStamp, note?: string): void {
  const stage = run.wait_params?.stageKey;
  if (run.wait_reason !== "stage_ready" || typeof stage !== "string") return;
  const key = stageNoteKey(run.campaign_id, stage);
  if (note?.trim()) metaSet(tx, key, cleanerOf(tx)?.text(note) ?? note, by.now, by.actor);
  else metaDelete(tx, key);
}

const isMapRefresh = (run: PipelineRun, tx: Tx): boolean =>
  run.pipeline_id === INTRODUCTION_PIPELINE && readIntroductionOptions(tx, run.campaign_id)?.refresh === true;

function resume(tx: Tx, campaignId: string, by: RunStamp, note?: string): "running" | "waiting_owner" | "refused" {
  const run = readRun(tx, campaignId)!;
  if (isMapRefresh(run, tx) && (!mapRefreshMayRun(tx, campaignId) || runningMapRefresh(tx, campaignId))) return "refused";
  if (run.finish_started) {
    patchRun(tx, campaignId, { finish_started: 0 }, by);
    // Вопросы карточек остаются открыты. Такт продолжит остальные доступные карточки.
    if (run.state === "waiting_owner" && !resumable(run)) return "waiting_owner";
    if (run.state === "running" && run.wait_reason !== "run_stalled") return "running";
  }
  if (run.state === "running" && run.wait_reason === "run_stalled") {
    forgetStall(tx, campaignId, by);
    return "running";
  }
  // Закрытый главный тред — сама причина паузы, а не отложенный вопрос: «Продолжить» ведёт прямо в работу.
  if (run.state === "paused" && run.wait_reason !== null && run.wait_reason !== "main_thread_closed" && !isFinishStartedPause(run.wait_reason)) {
    setRunState(tx, campaignId, "waiting_owner", by);
    return "waiting_owner";
  }
  if (run.state === "waiting_owner" && !resumable(run)) return "refused";
  setRunState(tx, campaignId, "running", by);
  confirmNote(tx, run, by, note);
  lift(tx, run, by);
  return "running";
}

/**
 * Карточку «Итог» принимает только решение владельца по заявке (contract.md, стык 3): сдавать её на проверку некому,
 * поэтому перевод и приёмка — один шаг той же транзакции, что закрывает заявку.
 */
function acceptSummary(tx: Tx, campaignId: string, now: number): void {
  const open = tx.all<{ id: string; rev: number }>(
    `SELECT t.id, t.rev FROM pipeline_card c JOIN task t ON t.id = c.task_id
      WHERE c.campaign_id = ? AND c.kind = 'summary' AND t.phase NOT IN ('accepted', 'archived', 'cancelled')`, [campaignId],
  );
  for (const { id, rev } of open) tx.updateByRev({ table: "task", key: { column: "id", value: id }, rev, set: { phase: "accepted", updated_at: now } });
}

/** Снимает названный вопрос заявки. Ответ мог прийти на паузе: иначе «Продолжить» вернул бы вопрос, которого уже нет. */
function release(tx: Tx, campaignId: string, reason: "cards_waiting" | "step_refused", by: RunStamp): void {
  const run = readRun(tx, campaignId)!;
  if (run.wait_reason !== reason) return;
  patchRun(tx, campaignId, { wait_reason: null, wait_params: null, wait_since: null }, by);
  if (run.state === "waiting_owner") setRunState(tx, campaignId, "running", by);
}

export const pipelineRunsPort: PipelineRunsPort<Tx> = {
  pipelineState: (tx, id) => readPipeline(tx, id)?.state,
  create: createRun,
  revise: reviseRun,
  run: readRun,
  requiresProjectChoice,
  wholeOfferReady(tx, campaignId) {
    const run = readRun(tx, campaignId);
    return run !== undefined && wholeOfferState(tx, run) !== "stale";
  },
  showAsIs(tx, campaignId, taskId, by) {
    const run = readRun(tx, campaignId);
    if (run?.result_head !== null || run.wait_reason === "result_ready") return false;
    if (!grantWholeAsIs(tx, campaignId, taskId, by)) return false;
    release(tx, campaignId, "cards_waiting", by);
    return true;
  },
  start(tx, campaignId, by, author) {
    const started = startRun(tx, campaignId, by, author);
    if (started) {
      waitForProjectMapCheck(tx, campaignId, by.now);
      pinSchemeAtStart(tx, campaignId, by.now);
    }
    return started;
  },
  explain: (tx, campaignId, prompt, by) => void patchRun(tx, campaignId, { prompt }, by),
  finishStarted(tx, campaignId, by) {
    forgetStall(tx, campaignId, by);
    patchRun(tx, campaignId, { finish_started: 1 }, by);
  },
  editWhileFinishing(tx, campaignId, by) {
    patchRun(tx, campaignId, { finish_started: 0 }, by);
    release(tx, campaignId, "cards_waiting", by);
  },
  pause(tx, campaignId, by) {
    forgetStall(tx, campaignId, by);
    setRunState(tx, campaignId, "paused", by);
  },
  resume,
  waitsForSurvey(tx, campaignId) {
    const run = readRun(tx, campaignId);
    if (run?.state !== "waiting_owner" || run.wait_reason !== "stage_ready" || run.version === null) return false;
    const version = readVersion(tx, run.pipeline_id, run.version);
    return version !== undefined && researchSurvey(version, version.stages.find((stage) => stage.key === run.stage_key));
  },
  // Повтор уже записанного решения ничего не меняет.
  finish(tx, campaignId, result, by, shownHead, commandId) {
    const run = readRun(tx, campaignId);
    if (run === undefined || (run.state === "done" && run.result === result)) return;
    if (result === "merged") {
      queueMapRefresh(tx, campaignId, by);
      const projectId = tx.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [campaignId])?.project_id;
      if (projectId != null) queueGraph(tx, projectId, null, by.now);
    }
    if (result === "merged" && (run.state === "stopped" || run.result === "branch_kept")) {
      noteMergeAfterDecision(tx, campaignId, by.now);
      if (run.state === "stopped") patchRun(tx, campaignId, { result: "merged", wait_reason: null, wait_params: null, wait_since: null }, by);
      else touchRun(tx, campaignId);
      markMerging(tx, campaignId, null);
      return;
    }
    if (requirementsVersion(tx, campaignId) === 1 &&
      !bindAcceptedRequirementSnapshot(tx, campaignId, shownHead ?? run.result_head, by.now, commandId)) throw new Error("requirement_snapshot_missing");
    const conflicts = result === "merged" ? acceptProposedScheme(tx, campaignId, by.now) : undefined;
    patchRun(tx, campaignId, { result, wait_reason: null, wait_params: null, wait_since: null, ...(shownHead === undefined ? {} : { result_head: shownHead }) }, by);
    forgetStall(tx, campaignId, by);
    closeRun(tx, campaignId, by);
    markMerging(tx, campaignId, null);
    acceptSummary(tx, campaignId, by.now);
    return conflicts;
  },
  stop: stopPipelineRun,
  control(tx, campaignId, { kind, stage_key, note }) {
    const run = readRun(tx, campaignId)!;
    const version = readVersion(tx, run.pipeline_id, run.version!)!;
    // Идут ли ходы тредов, здесь неважно: решение о возврате от этого не зависит.
    const cards = readCardFacts(tx, campaignId, new Set());
    if (kind === "repeat" && run.state === "waiting_owner" && run.wait_reason === "returns_exceeded" && run.wait_params?.cause === "live") {
      const code = targetRefusal(version, run.stage_key, stage_key);
      return code === null ? repeatLiveRepair(tx, run, cards, stage_key, note) : { ok: false, code };
    }
    return control({ version, current: run.stage_key, cards, kind, target: stage_key, note,
      planOrigin: coveredRequirementPlan(tx, campaignId)?.origin });
  },
  answer(tx, campaignId, taskId, note) {
    const card = readCardFacts(tx, campaignId, new Set()).find((one) => one.task_id === taskId);
    if (card?.wait_params?.productChoice === 1) return { ok: false, code: "card_not_waiting" };
    if (card?.wait_reason === "run_stalled" || card?.wait_reason === "protected_paths") return answer(card, note);
    const run = readRun(tx, campaignId);
    const version = run?.version == null ? undefined : readVersion(tx, run.pipeline_id, run.version);
    if (version && opponentStage(version, version.stages.find((stage) => stage.key === card?.stage_key))) {
      return { ok: false, code: "card_not_waiting" };
    }
    return answer(card, note);
  },
  allowProtectedPaths,
  answered(tx, campaignId, by) {
    release(tx, campaignId, "cards_waiting", by);
  },
  addControlCard(tx, campaignId, taskId, action, by) {
    const of = action.kind === "renew" ? readCard(tx, action.of)! : undefined;
    addCard(tx, {
      task_id: taskId, campaign_id: campaignId, stage_key: of?.stage_key ?? (action as { stage_key: string }).stage_key, kind: of?.kind ?? "work",
      plan_key: action.kind === "extra" ? action.plan_key : of!.plan_key, role: of?.role ?? null, label: of?.label ?? null, what: action.what,
      commands: action.kind === "extra" ? action.commands : of!.commands, subject_task_id: of?.subject_task_id ?? null, step: null, round: action.round,
    }, by);
    const origin = of && readPlanWorkOrigin(tx, of.task_id);
    if (action.kind === "renew" && action.continuesStarted) {
      tx.run("UPDATE pipeline_card SET continues_started = 1 WHERE task_id = ?", [taskId]);
    }
    if (origin && !savePlanWorkOrigin(tx, taskId, origin, by.now)) throw new Error("plan_work_origin_changed");
    // Новый круг продолжает прежнюю работу: по ветке поручение велит начать с её вливания (стык 8).
    if (of?.head_branch) patchCard(tx, taskId, { head_branch: of.head_branch }, by);
    return (action.kind === "extra" ? action.commands : of!.commands) ?? [];
  },
  replacement(tx, campaignId, taskId) {
    const cards = readCardFacts(tx, campaignId, new Set());
    const started = new Set(cards.filter(card => card.kind === "work" && card.started).map(card => card.task_id));
    return replacement(cards, taskId).map(action => action.kind === "renew" && started.has(action.of)
      ? { ...action, continuesStarted: true } : action);
  },
  markCard(tx, action, by) {
    if (action.kind === "note") return void setCardWhat(tx, action.task_id, action.what, by);
    if (action.kind === "unmark") {
      const card = readCard(tx, action.task_id)!;
      if (card.kind === "summary") forgetFailedWholeCheck(tx, card.campaign_id);
      if (card.wait_reason === "step_refused") clearCheckStarts(tx, card.campaign_id, card.kind === "summary" ? undefined : card.task_id);
      answerFailure(tx, card, by.now);
      if (card.wait_reason === "run_stalled") restartStall(tx, card.campaign_id);
      // Ответ на «карточек сверх предела» поднимает предел заявки, иначе вопрос вернётся (стык 2).
      if (card.wait_reason === "limit_cards") patchRun(tx, card.campaign_id, { limits: moreCards(tx, readRun(tx, card.campaign_id)!) }, by);
      return void patchCard(tx, action.task_id, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
    }
    if (action.kind === "listen") return restartSilence(tx, action.task_id, by);
    if (action.kind === "remerge") return void patchCard(tx, action.task_id, { merge: null }, by);
    if (action.kind === "forgive") return void patchCard(tx, action.task_id, { returns: 0 }, by);
    // Возврат автору — дело шага: он видит пометку на сданной карточке и возвращает, не проверяя заново.
    if (action.kind === "send_back") return void patchCard(tx, action.task_id, { ...(action.keepReturns ? {} : { returns: 0 }), return_cause: { reason: "owner_note" } }, by);
    setCardRound(tx, action.task_id, readCard(tx, action.task_id)!.round + 1, by);
  },
  returned(tx, campaignId, stageKey, by) {
    const run = readRun(tx, campaignId)!;
    const { stages } = readVersion(tx, run.pipeline_id, run.version!)!;
    const at = stages.findIndex((stage) => stage.key === stageKey);
    // Переделываемое владелец подтверждает заново.
    const confirmed = stages.findIndex((stage) => stage.key === run.confirmed_stage_key);
    forgetFailedWholeCheck(tx, campaignId);
    forgetWholeAsIs(tx, campaignId);
    patchRun(tx, campaignId, {
      finish_started: 0, stage_key: stageKey, ...(confirmed >= at ? { confirmed_stage_key: stages[at - 1]?.key ?? null } : {}),
      wait_reason: null, wait_params: null, wait_since: null, result_head: null,
    }, by);
    if (run.state === "waiting_owner") setRunState(tx, campaignId, "running", by);
    // Срок, на котором заявка встала, поднимается, как по «Продолжить»; после перехода: тот сам сдвигает его на простой.
    if (run.wait_reason === "limit_time") patchRun(tx, campaignId, { deadline_at: by.now + readVersion(tx, run.pipeline_id, run.version!)!.limits.runHours * HOUR }, by);
  },
  retried(tx, campaignId, stageKey, by) {
    const run = readRun(tx, campaignId)!;
    const refused = targetRefusal(readVersion(tx, run.pipeline_id, run.version!)!, run.stage_key, stageKey);
    if (refused === null) {
      forgetFailedWholeCheck(tx, campaignId);
      if (run.wait_reason === "step_refused") clearCheckStarts(tx, campaignId);
      release(tx, campaignId, "step_refused", by);
    }
    return refused;
  },
};

/** У владельца нет решения о слиянии. Запись результата и закрытие образуют одну транзакцию. */
export function finishIntroduction(tx: Tx, input: {
  readonly runId: string; readonly projectId: string; readonly expectedRev: number; readonly by: RunStamp;
}, record?: IntroductionRecord): void {
  const { runId, projectId, expectedRev, by } = input;
  const run = readRun(tx, runId);
  if (run?.state !== "running" || run.rev !== expectedRev || run.version === null) return;
  const version = readVersion(tx, run.pipeline_id, run.version);
  const last = version?.stages.at(-1);
  const options = readIntroductionOptions(tx, runId);
  if (version === undefined || !isIntroduction(version) || last?.kind !== "owner" || last.decision !== "existing-project" || options === undefined) return;
  const latest = activeIntroductionPlan(tx, runId);
  if (latest === undefined) return;
  record?.(tx, { runId, projectId, options, planRound: latest.round, now: by.now, by: by.actor });
  if (!options.refresh) queueGraph(tx, projectId, null, by.now);
  setRunStage(tx, runId, last.key, by);
  pipelineRunsPort.finish(tx, runId, "branch_kept", by);
}
