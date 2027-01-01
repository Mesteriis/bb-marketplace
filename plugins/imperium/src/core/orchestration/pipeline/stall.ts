import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { AUTHOR_STARTED } from "../../storage/pipeline-started.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { patchCard, patchRun, readRun, type Stamp } from "./store.ts";
import { eligibleForStall, PIPELINE_TICK_MS, stallReason, type StallCause, type StallFacts } from "./stall-rule.ts";

type Signal = Omit<StallFacts, "state" | "hasQuestion"> & { readonly branchHead: string | undefined };
type Baseline = { change: string; since: number };
type Mark = { id: string; reason: string | null; asked: number | null; round: number };

const keyOf = (campaign: string) => `pipeline:stall:${campaign}`;
const CLEAR = { wait_reason: null, wait_params: null, wait_since: null } as const;

export const restartStall = (tx: Tx, campaign: string): void => metaDelete(tx, keyOf(campaign));

/** Ревизии предметов, а не технический seq заявки: такт и сигнал окну сами по себе работу не двигают. */
function changeOf(reader: SqlReader, campaign: string, signal: Signal): string {
  const run = reader.get(`SELECT branch, main_thread, stage_key, result_head, merging_head, deadline_at, paused_at
    FROM pipeline_run WHERE campaign_id = ?`, [campaign]);
  const cards = reader.all(`SELECT t.id, t.rev, c.rev AS card, a.rev AS attempt, a.execution_state, a.head_commit
    FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN execution_attempt a ON a.task_id = t.id
    WHERE c.campaign_id = ? ORDER BY t.id, a.id`, [campaign]);
  const checks = reader.all(`SELECT k.task_id, k.step, k.round, k.rev FROM pipeline_check k
    JOIN pipeline_card c ON c.task_id = k.task_id WHERE c.campaign_id = ? ORDER BY k.task_id, k.step, k.round`, [campaign]);
  return JSON.stringify([run, cards, checks, signal.queued, signal.mainHeld, signal.branchHead]);
}

function marks(tx: SqlReader, campaign: string): Mark[] {
  return tx.all(`SELECT c.task_id AS id, c.wait_reason AS reason, c.asked_round AS asked, c.round
    FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ?
    AND (c.wait_reason = 'run_stalled' OR t.phase NOT IN ('cancelled', 'archived', 'accepted'))
    ORDER BY c.no`, [campaign]);
}

function clear(tx: Tx, campaign: string, cards: readonly Mark[], runQuestion: boolean, by: Stamp): void {
  for (const card of cards) if (card.reason === "run_stalled") patchCard(tx, card.id, CLEAR, by);
  if (runQuestion) patchRun(tx, campaign, CLEAR, by);
}

export function forgetStall(tx: Tx, campaign: string, by: Stamp): void {
  if (metaGet(tx, keyOf(campaign)) === undefined) return;
  restartStall(tx, campaign);
  clear(tx, campaign, marks(tx, campaign), readRun(tx, campaign)?.wait_reason === "run_stalled", by);
}

function ask(tx: Tx, campaign: string, cause: StallCause, since: number, by: Stamp): void {
  const target = tx.get<{ id: string }>(`SELECT c.task_id AS id FROM pipeline_card c JOIN task t ON t.id = c.task_id
    JOIN pipeline_run r ON r.campaign_id = c.campaign_id WHERE c.campaign_id = ? AND c.kind <> 'verify'
    AND t.phase NOT IN ('cancelled', 'archived', 'accepted') AND c.wait_reason IS NULL
    AND (r.finish_started = 0 OR (${AUTHOR_STARTED}))
    ORDER BY c.stage_key = r.stage_key DESC, c.no LIMIT 1`, [campaign]);
  const wait = { wait_reason: "run_stalled", wait_params: { cause }, wait_since: since } as const;
  if (target === undefined) patchRun(tx, campaign, wait, by);
  else patchCard(tx, target.id, wait, by);
}

function hasOtherQuestion(reason: string | null, cards: readonly Mark[]): boolean {
  if (reason !== null && reason !== "run_stalled") return true;
  return cards.some((card) => card.reason !== "run_stalled" && (card.reason !== null || card.asked === card.round));
}

/** Пассивный вопрос не блокирует обычные переходы. Первое подтверждённое движение снимает его. */
export function observeStall(tx: Tx, campaign: string, signal: Signal, by: Stamp): void {
  const run = readRun(tx, campaign);
  if (run === undefined) return;
  const cards = marks(tx, campaign);
  const ownQuestion = run.wait_reason === "run_stalled";
  const facts = { ...signal, state: run.state, hasQuestion: hasOtherQuestion(run.wait_reason, cards) };
  const saved = tx.get<{ value: string; updated_at: number }>("SELECT value, updated_at FROM meta WHERE key = ?", [keyOf(campaign)]);
  if (!eligibleForStall(facts)) {
    if (saved !== undefined) restartStall(tx, campaign);
    clear(tx, campaign, cards, ownQuestion, by);
    return;
  }
  const previous = recentBaseline(saved, by.now);
  const change = changeOf(tx, campaign, signal);
  if (previous?.change !== change) {
    clear(tx, campaign, cards, ownQuestion, by);
    remember(tx, campaign, by.now, signal, by);
    return;
  }
  const cause = stallReason(facts, by.now - previous.since);
  if (cause === null || questionShown(cards, ownQuestion)) {
    tx.run("UPDATE meta SET updated_at = ? WHERE key = ? AND updated_at <> ?", [by.now, keyOf(campaign), by.now]);
    return;
  }
  ask(tx, campaign, cause, previous.since, by);
  remember(tx, campaign, previous.since, signal, by);
}

/** После сна или перевода часов окно непрерывного наблюдения начинается заново. */
function recentBaseline(saved: { value: string; updated_at: number } | undefined, now: number): Baseline | undefined {
  if (saved === undefined || now < saved.updated_at || now - saved.updated_at > 2 * PIPELINE_TICK_MS) return undefined;
  return JSON.parse(saved.value) as Baseline;
}

const questionShown = (cards: readonly Mark[], ownQuestion: boolean): boolean =>
  ownQuestion || cards.some((card) => card.reason === "run_stalled");

function remember(tx: Tx, campaign: string, since: number, signal: Signal, by: Stamp): void {
  const baseline: Baseline = { change: changeOf(tx, campaign, signal), since };
  metaSet(tx, keyOf(campaign), JSON.stringify(baseline), by.now, by.actor);
}
