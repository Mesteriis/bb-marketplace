import { hasOpenProposal, damagedChange } from "../../core/storage/applied-pipeline-change.ts";
// К8 (T1575): принятие итога. «Принять и влить» идёт так: допуск и подтверждение без записи, отметка начатого слияния,
// слияние на машине репозитория, затем команда с его исходом — отказ слияния пишется отказом команды, а не «ok». Пока
// отметка стоит, исход неизвестен: перед любой следующей командой заявки и на такте вершина сверяется по репозиторию.
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { recordSchemeConflictIdeas } from "../../core/application/scheme-conflict-ideas.ts";
import { draftContract } from "../../core/planning/contract.ts";
import { addRequirement } from "../../core/planning/requirements.ts";
import { BRANCH_KEPT, branchMissing, failedMerge, hostUnavailable, settled, shownChanged, type Accepted, type Settled } from "../../core/application/ops/pipeline-accept.ts";
import { RUN_ACCEPT_PAYLOAD } from "../../core/application/ops/pipeline-run.ts";
import { operationError } from "../../core/application/errors.ts";
import { refusalParams, type RepoRefusal } from "../../core/application/projects/repo-facts.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import { failed, type Result } from "../../core/application/result.ts";
import { pipelineRunsPort } from "../../core/orchestration/pipeline/run-port.ts";
import { markMerging, patchRun, readMergingRuns, readRun, requiresProjectChoice, touchRun } from "../../core/orchestration/pipeline/store.ts";
import { resetCheckedOffer, wholeOfferState } from "../../core/orchestration/pipeline/whole-check.ts";
import { requirementsVersion } from "../../core/storage/pipeline-requirements.ts";
import { acceptedRequirementCommand, markRequirementClaim } from "../../core/storage/pipeline-requirement-snapshot.ts";
import { mergeUntil, rememberMergeDeadline } from "../../core/storage/pipeline-merge.ts";
import { MERGE_CALL_MS, MERGE_WAIT_MS } from "./result-merge-window.ts";
import type { PipelineRun } from "../../core/orchestration/pipeline/types.ts";
import type { Tx } from "../../core/storage/unit-of-work.ts";
import { openResultRepo, type OpenResultRepo, type ResultRepo } from "./pipeline-result-repo.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { passes } from "./presence-gate.ts";
import type { Prepared } from "./rpc.ts";

const Scoped = z.object({ name: z.string().optional(), scope: z.object({ campaign: z.string() }) });
const Accept = z.object({
  command_id: z.string(), name: z.literal("pipeline.run.accept"), scope: z.object({ campaign: z.string() }), payload: RUN_ACCEPT_PAYLOAD,
  expected_rev: z.number().optional(),
});
type Command = z.output<typeof Accept>;
type Execute = (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean) => Result | Promise<Result>;

/** Что помнит этот запуск плагина. */
interface Flow {
  readonly open: OpenResultRepo;
  /** Исход слияния на время своей команды. */
  readonly observed: Map<string, Settled>;
  /** Влитое этим запуском: чем отвечать повтору. */
  readonly done: Map<string, Accepted>;
  /** Заявки, чьё слияние идёт прямо сейчас: такт их не сверяет. */
  readonly merging: Set<string>;
}

/** После перезапуска автора и хуки уже закрытой заявки назвать нечем. */
const MERGED_UNKNOWN: Accepted = { result: "merged", hooks_skipped: false, author: "" };

const refused = (error: NonNullable<Result["error"]>): Result => ({ status: "rejected", entity_refs: [], event_id: null, error });
const repoUnavailable = (repo: RepoRefusal) => operationError("repo_facts_unavailable", refusalParams(repo), { retryable: true });
const unknownOutcome = (): Result => failed("unknown", operationError("outcome_unknown", {}, { retryable: true }));
const mergePending = (): Result => refused(operationError("merge_pending", {}, { retryable: true }));
/** Поле `result` сверх формы команды: окно читает из него, чем кончился итог. */
const answered = (result: Result, body: object): Result => ({ ...result, result: body }) as Result;
const stamp = (context: TransportsContext) => ({ actor: "owner", now: context.clock.now() });
const write = (context: TransportsContext, work: (tx: Tx) => void) => context.storage.uow.run(work);
const runOf = (context: TransportsContext, campaign: string) => context.storage.uow.read((reader) => readRun(reader, campaign));

function finishMerged(context: TransportsContext, tx: Tx, campaign: string): void {
  const by = stamp(context);
  const conflicts = pipelineRunsPort.finish(tx, campaign, "merged", by);
  recordSchemeConflictIdeas(tx, { nodeId: context.nodeId, runs: pipelineRunsPort, contract: { draft: draftContract, addRequirement }, newId: randomUUID },
    campaign, conflicts, by.now);
}

const changeDamaged = (context: TransportsContext, campaign: string) =>
  context.storage.uow.read(reader => damagedChange(reader, campaign)) !== undefined;

/**
 * Есть ли начатое слияние без исхода, которое надо выяснить до команды. Без отметки команда идёт сразу.
 */
function unresolved(context: TransportsContext, campaign: string): boolean {
  const claimed = runOf(context, campaign)?.merging_head;
  return claimed !== undefined && claimed !== null;
}

/**
 * Начатое слияние без записанного исхода выясняется по репозиторию и пишется правдой: влитая заявка закрывается, невлитая
 * остаётся как есть. Ответ — отказ: выяснить нечем, и следующее действие не выполняется.
 */
async function settle(flow: Flow, context: TransportsContext, campaign: string): Promise<Result | undefined> {
  if (context.stopping?.()) return unknownOutcome();
  const { claimed, until } = context.storage.uow.read((reader) => ({
    claimed: readRun(reader, campaign)?.merging_head,
    until: mergeUntil(reader, campaign),
  }));
  if (claimed === undefined || claimed === null || changeDamaged(context, campaign)) return undefined;
  const writing = flow.merging.has(campaign);
  const repo = await flow.open(context, campaign);
  if (context.stopping?.()) return unknownOutcome();
  if (changeDamaged(context, campaign)) return undefined;
  const checkedAt = context.clock.now();
  const state = repo !== undefined && "merged" in repo ? await repo.merged(claimed) : undefined;
  if (context.stopping?.()) return unknownOutcome();
  if (!state?.ok) return until !== undefined && checkedAt < until ? mergePending() : refused(hostUnavailable());
  const { merged, author, hooksSkipped } = state.value;
  // Отрицательное чтение не окончательно, пока наш вызов может записать слияние.
  if (!merged && until !== undefined && checkedAt < until) return mergePending();
  if (!merged && until === undefined && (writing || flow.merging.has(campaign))) return unknownOutcome();
  const written = context.storage.uow.run((tx) => {
    if (context.stopping?.()) return false;
    const current = readRun(tx, campaign);
    if (current === undefined || damagedChange(tx, campaign)) return false;
    const sameClaim = current.merging_head === claimed && mergeUntil(tx, campaign) === until;
    const closed = current.state === "stopped" || current.result === "branch_kept";
    if (!sameClaim && !(merged && closed && current.result_head === claimed && current.merging_head === null)) return false;
    if (merged) finishMerged(context, tx, campaign);
    else {
      markMerging(tx, campaign, null);
      if (current.state === "stopped") touchRun(tx, campaign);
    }
    return !closed;
  });
  if (!written.ok) return unknownOutcome();
  if (written.value && merged) flow.done.set(campaign, { result: "merged", hooks_skipped: hooksSkipped, author });
  return undefined;
}

/** Отмечает начатое слияние, только если заявка всё ещё та, что проверял допуск. */
function claim(context: TransportsContext, { scope, expected_rev, command_id }: Command, shown: string): number | undefined {
  const done = context.storage.uow.run((tx) => {
    if (context.stopping?.()) return undefined;
    const run = readRun(tx, scope.campaign);
    const ready = run?.state === "waiting_owner" && run.wait_reason === "result_ready" && (expected_rev === undefined || run.rev === expected_rev)
      && wholeOfferState(tx, run) !== "stale";
    if (!ready || run.merging_head !== null || damagedChange(tx, scope.campaign) || hasOpenProposal(tx, scope.campaign) || run.result_head !== shown || requiresProjectChoice(tx, scope.campaign)) return undefined;
    const now = context.clock.now();
    if (requirementsVersion(tx, scope.campaign) === 1) {
      markRequirementClaim(tx, scope.campaign, shown, command_id, now);
    }
    markMerging(tx, scope.campaign, shown);
    const until = now + MERGE_WAIT_MS;
    rememberMergeDeadline(tx, scope.campaign, until, now);
    return until;
  });
  return done.ok ? done.value : undefined;
}

async function changed(repo: ResultRepo): Promise<Settled> {
  const tip = await repo.head();
  if (!tip.ok) return { refused: tip.error.repoRefusal === undefined ? hostUnavailable() : repoUnavailable(tip.error.repoRefusal) };
  return tip.value === null ? branchMissing() : shownChanged(tip.value);
}

/** Исход слияния показанной вершины; `moved_on` — заявка изменилась, пока читали host; `unknown` — исход неизвестен. */
type SeenMerge = { readonly seen: Settled; readonly until?: number };

async function observe(flow: Flow, context: TransportsContext, repo: ResultRepo, command: Command, signal: AbortSignal): Promise<SeenMerge | "moved_on" | "unknown"> {
  const shown = command.payload.shown_head;
  if (shown === undefined) return { seen: await changed(repo) };
  const started = performance.now();
  const reserved = await repo.reserve(signal);
  if (signal.aborted) return "unknown";
  if (!reserved.ok) return { seen: { refused: hostUnavailable() } };
  const remainingMs = Math.floor(MERGE_CALL_MS - (performance.now() - started));
  if (remainingMs <= 0) return "unknown";
  const until = claim(context, command, shown);
  if (until === undefined) return "moved_on";
  const { campaign } = command.scope;
  flow.merging.add(campaign);
  try {
    const outcome = await repo.merge(shown, reserved.value.ticket, remainingMs, signal);
    if (signal.aborted) return "unknown";
    if (outcome.ok) return { seen: settled(outcome.value), until };
    if (outcome.error.code === "AdapterUnknownOutcome" || outcome.error.originalDetail === "merge_window_closed") return "unknown";
    return { seen: outcome.error.repoRefusal === undefined ? failedMerge(outcome.error) : { refused: repoUnavailable(outcome.error.repoRefusal) }, until };
  } finally {
    flow.merging.delete(campaign);
  }
}

function movedOffer(run: PipelineRun, shown: string | undefined, seen: Extract<Settled, { refused: object }>): boolean {
  const branchChanged = seen.head === undefined ? seen.refused.code === "request_branch_missing" : seen.head !== run.result_head;
  return branchChanged && run.wait_reason === "result_ready" && (shown === undefined || run.result_head === shown);
}

/** Сдвиг проверенного итога снимает вопрос, чтобы такт проверил новую вершину. */
function conclude(context: TransportsContext, command: Command, seen: Extract<Settled, { refused: object }>, shown: string | undefined, until?: number): void {
  if (seen.refused.code === "merge_incomplete") return;
  const { scope: { campaign }, payload: { merge } } = command;
  const claimed = merge ? shown : undefined;
  write(context, (tx) => {
    const run = readRun(tx, campaign);
    if (run === undefined || (run.merging_head !== null && (run.merging_head !== claimed || mergeUntil(tx, campaign) !== until))) return;
    markMerging(tx, campaign, null);
    if (run.state === "stopped" && run.merging_head !== null) touchRun(tx, campaign);
    if (!movedOffer(run, shown, seen)) return;
    if (wholeOfferState(tx, run) !== "unneeded") resetCheckedOffer(tx, run, stamp(context));
    else if (seen.head !== undefined) patchRun(tx, campaign, { result_head: seen.head }, stamp(context));
  });
}

/** Команда с наблюдённым исходом: её запись в журнале — то, чем кончилось слияние. */
function record(flow: Flow, context: TransportsContext, command: Command, seen: Settled, run: () => Result, shown = command.payload.shown_head, until?: number): Result {
  if (context.stopping?.()) return unknownOutcome();
  flow.observed.set(command.command_id, seen);
  let result: Result;
  try {
    result = run();
  } finally {
    flow.observed.delete(command.command_id);
  }
  const { campaign } = command.scope;
  if ("refused" in seen) {
    conclude(context, command, seen, shown, until);
    return result;
  }
  // Команда не записалась — отметка осталась, и правду запишет сверка.
  if (result.status !== "ok") return result;
  if (seen.accepted.result === "merged") {
    const saved = runOf(context, campaign);
    if (saved?.result === "branch_kept") return answered(result, BRANCH_KEPT);
    if (saved?.state === "done") flow.done.set(campaign, seen.accepted);
  }
  return answered(result, seen.accepted);
}

function alreadyMerged(context: TransportsContext, command: Command): boolean {
  return context.storage.uow.read((reader) => {
    const run = readRun(reader, command.scope.campaign);
    return run?.state === "done" && run.result === "merged" && command.payload.shown_head === run.result_head
      && (requirementsVersion(reader, run.campaign_id) !== 1 || acceptedRequirementCommand(reader, run.campaign_id, run.result_head, command.command_id));
  });
}

async function mergeThenRecord(flow: Flow, context: TransportsContext, command: Command, envelope: unknown, evidence: ChannelEvidence, signal: AbortSignal): Promise<Result> {
  const { campaign } = command.scope;
  const run = () => context.application.execute(envelope, evidence);
  /** Команда без слияния: повтор записанной отвечает тем же, прочие — своей причиной. */
  const asRecorded = (): Result => {
    if (alreadyMerged(context, command)) {
      return record(flow, context, command, { accepted: flow.done.get(campaign) ?? MERGED_UNKNOWN }, run);
    }
    const result = run();
    return result.status === "ok" ? answered(result, flow.done.get(campaign) ?? MERGED_UNKNOWN) : result;
  };
  if (alreadyMerged(context, command)) return asRecorded();
  if (!passes(context, envelope, command, evidence)) return asRecorded();
  const repo = await flow.open(context, campaign);
  if (repo === undefined) return refused(hostUnavailable());
  if ("refused" in repo) return refused(repoUnavailable(repo));
  const seen = await observe(flow, context, repo, command, signal);
  if (seen === "moved_on") return unresolved(context, campaign) ? (await settle(flow, context, campaign)) ?? asRecorded() : asRecorded();
  return seen === "unknown" ? unknownOutcome() : record(flow, context, command, seen.seen, run, command.payload.shown_head, seen.until);
}

async function recheckBeforeKeep(flow: Flow, context: TransportsContext, command: Command, envelope: unknown, evidence: ChannelEvidence, run: PipelineRun): Promise<Result | undefined> {
  const { campaign } = command.scope;
  if (!passes(context, envelope, command, evidence)) return undefined;
  const repo = await flow.open(context, campaign);
  if (repo === undefined) return refused(hostUnavailable());
  if ("refused" in repo) return refused(repoUnavailable(repo));
  const tip = await repo.head();
  if (!tip.ok) return refused(tip.error.repoRefusal === undefined ? hostUnavailable() : repoUnavailable(tip.error.repoRefusal));
  const seen = tip.value === run.result_head ? { accepted: BRANCH_KEPT }
    : tip.value === null ? branchMissing() : shownChanged(tip.value);
  return record(flow, context, command, seen, () => context.application.execute(envelope, evidence), run.result_head ?? undefined);
}

function keepThenRecord(flow: Flow, context: TransportsContext, command: Command, envelope: unknown, evidence: ChannelEvidence): Result | Promise<Result> {
  const kept = () => {
    if (context.stopping?.()) return unknownOutcome();
    const result = context.application.execute(envelope, evidence);
    return result.status === "ok" ? answered(result, BRANCH_KEPT) : result;
  };
  const checked = runOf(context, command.scope.campaign);
  if (checked?.wait_reason !== "result_ready" || checked.result_head === null) return kept();
  return recheckBeforeKeep(flow, context, command, envelope, evidence, checked).then((result) => result ?? kept());
}

async function accept(flow: Flow, context: TransportsContext, envelope: unknown, evidence: ChannelEvidence, signal: AbortSignal): Promise<Result> {
  if (signal.aborted) return unknownOutcome();
  const command = Accept.safeParse(envelope);
  if (!command.success) return context.application.execute(envelope, evidence);
  const { merge } = command.data.payload;
  const { campaign } = command.data.scope;
  if (context.storage.uow.read((reader) => requiresProjectChoice(reader, campaign))) return context.application.execute(envelope, evidence);
  if (unresolved(context, campaign)) {
    const unsettled = await settle(flow, context, campaign);
    if (unsettled !== undefined) return unsettled;
  }
  if (signal.aborted) return unknownOutcome();
  if (merge) return mergeThenRecord(flow, context, command.data, envelope, evidence, signal);
  return keepThenRecord(flow, context, command.data, envelope, evidence);
}

export function createPipelineAccept(open: OpenResultRepo = openResultRepo) {
  const flow: Flow = { open, observed: new Map(), done: new Map(), merging: new Set() };
  return {
    observed: (commandId: string) => flow.observed.get(commandId),
    prepare: (context: TransportsContext): Prepared => {
      // Новый запуск плагина помнит только то, что влил сам.
      flow.done.clear();
      const active = new AbortController();
      context.bb?.onDispose?.(() => active.abort());
      return (envelope, evidence) => accept(flow, context, envelope, evidence, active.signal);
    },
    /** Прочие команды заявки: сперва исход начатого слияния, потом сама команда. */
    settling: (context: TransportsContext, next: Execute): Prepared => (envelope, evidence, cancelled) => {
      const run = () => next(envelope, evidence, cancelled);
      const scoped = Scoped.safeParse(envelope);
      if (!scoped.success) return run();
      const { name, scope: { campaign } } = scoped.data;
      if (!unresolved(context, campaign)) return run();
      if (name === "pipeline.run.stop" && changeDamaged(context, campaign)) return run();
      const pausing = name === "pipeline.run.pause" && flow.merging.has(campaign);
      return settle(flow, context, campaign).then(unsettled =>
        name === "pipeline.run.stop" || (pausing && ["outcome_unknown", "merge_pending"].includes(unsettled?.error?.code ?? "")) ? run() : unsettled ?? run());
    },
    /** Такт: исход без записи выясняется и без нажатия владельца. */
    sweep: async (context: TransportsContext, outcome?: (campaign: string, ok: boolean) => void): Promise<void> => {
      for (const campaign of context.storage.uow.read(readMergingRuns)) {
        if (context.stopping?.()) return;
        const result = await settle(flow, context, campaign);
        outcome?.(campaign, result === undefined || result.error?.code === "merge_pending");
      }
    },
  };
}
