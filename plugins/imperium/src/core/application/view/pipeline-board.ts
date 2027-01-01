// К8 (T1575): `view.cards` — доска проекта и бэклог идей одним чтением: карточки идущих и недавно законченных заявок,
// вопросы самих заявок и идеи (заявки в бэклоге). Без `projectId` — все проекты, которые субъекту разрешены. Запросы
// идут пачкой: их число не растёт с числом заявок и карточек.
import { mainWaits } from "../../storage/main-thread-wait.ts";
import { FINISH_STARTED_BLOCKED, FINISH_STARTED_DONE, isFinishStartedPause } from "../../domain/pipeline-launch.ts";
import { INTRODUCTION_BINDING_LOST } from "../../domain/introduction.ts";
import { OPEN_CHANGE_CHOICES, OPEN_REQUIREMENT_CHOICES, readActiveChangeChoices } from "../../storage/product-question-read.ts";
import { limitedProviders, temporaryProvidersByCampaign } from "../../storage/provider-limits.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { cardRow } from "./pipeline-cards.ts";
import { readBoardRecords, readFactSets, readRoleNames, readVersionBody, type RunRecord, type VersionBody } from "./pipeline-facts.ts";
import { ASKING, contextOf, finishStartedPauseFields, projectsMatching, type Launching, type ProjectReadFilter } from "./pipeline-read.ts";
import { runSources } from "./pipeline-source.ts";
import { choiceWaiting, waitingOf } from "./pipeline-waiting.ts";

/** Законченная заявка держит принятые карточки в «Готово» столько дней. */
const DONE_DAYS = 7;
/** Сколько последних принятых карточек отдаётся; сколько их всего — `doneTotal`. */
const DONE_LIMIT = 50;
const DAY = 24 * 60 * 60 * 1000;

export interface BoardMoment {
  readonly now: number;
  readonly groupMember?: ((projectId: string) => boolean) | undefined;
}

const about = (run: RunRecord) => ({ runId: run.campaign_id, runTitle: run.title, projectId: run.project_id, projectName: run.project_name });

function ideasOf(reader: SqlReader, runs: readonly RunRecord[]) {
  const ideas = runs.filter((run) => run.state === "backlog");
  const source = runSources(reader, ideas.map((run) => run.campaign_id));
  return ideas.map((run) => ({
    runId: run.campaign_id, rev: run.rev, title: run.title, text: run.goal ?? "", projectId: run.project_id, projectName: run.project_name,
    pipelineId: run.pipeline_id, pipelineName: run.pipeline_name, createdAt: run.created_at, ...source(run.campaign_id),
  }));
}

/** Карточки заявок на доске; у законченной — только принятые. */
function cardsOf(reader: SqlReader, runs: readonly RunRecord[], launching: Launching) {
  const roles = readRoleNames(reader);
  const facts = readFactSets(reader, runs.map((run) => run.campaign_id), "rows");
  const versions = new Map<string, VersionBody>();
  return runs.flatMap((run) => {
    const key = `${run.pipeline_id} ${run.version}`;
    const version = versions.get(key) ?? readVersionBody(reader, run);
    versions.set(key, version);
    const own = facts.get(run.campaign_id)!;
    const context = contextOf(run, own, roles, launching);
    return own.cards.filter((card) => card.kind !== "verify")
      .map((card) => cardRow(context, card, version.stages.find((stage) => stage.key === card.stage_key)!))
      .filter((card) => card.state !== "cancelled" && (run.state !== "done" || card.state === "accepted"))
      // `blocks` — обратная сторона `after`: в списке на тысячу карточек это лишний объём.
      .map(({ blocks: _inverse, ...card }) => ({ ...card, ...about(run), runState: run.state, runRev: run.rev, runSeq: run.seq }));
  });
}

// Для других проектов нужны только числа, без карточек, текстов и сведений о тредах.
const WAITING_COUNTS = `WITH wanted(id) AS (SELECT campaign_id FROM pipeline_run WHERE state IN ('running','paused','waiting_owner'))
SELECT projectId, COUNT(*) AS count FROM (
  SELECT a.project_id AS projectId FROM pipeline_run r JOIN campaign a ON a.id = r.campaign_id
  WHERE r.state IN ('running', 'paused', 'waiting_owner') AND r.wait_reason NOT IN ('cards_waiting', 'main_thread_closed', '${FINISH_STARTED_DONE}', '${FINISH_STARTED_BLOCKED}')
  UNION ALL
  SELECT a.project_id AS projectId FROM pipeline_card c JOIN task t ON t.id = c.task_id
  JOIN pipeline_run r ON r.campaign_id = c.campaign_id JOIN campaign a ON a.id = r.campaign_id
  WHERE r.state IN ('running', 'paused', 'waiting_owner') AND c.kind <> 'verify'
    AND r.wait_reason IS NOT '${INTRODUCTION_BINDING_LOST}'
    AND t.phase NOT IN ('accepted', 'archived', 'cancelled') AND c.wait_reason IS NOT NULL
    AND COALESCE(CASE WHEN json_valid(c.wait_params_json) THEN json_extract(c.wait_params_json,'$.productChoice') END,0)<>1
  UNION ALL
  SELECT a.project_id AS projectId FROM campaign a JOIN (
    SELECT runId FROM (${OPEN_REQUIREMENT_CHOICES}) UNION SELECT runId FROM (${OPEN_CHANGE_CHOICES})
  ) q ON a.id=q.runId
) GROUP BY projectId`;

function countOtherQuestions(reader: SqlReader, inside: (projectId: string) => boolean, allowed: (projectId: string) => boolean) {
  return reader.all<{ projectId: string; count: number }>(WAITING_COUNTS)
    .reduce((total, { projectId, count }) => !inside(projectId) && allowed(projectId) ? total + count : total, 0);
}

function boardQuestions(reader: SqlReader, runs: readonly RunRecord[], cards: ReturnType<typeof cardsOf>) {
  const active = runs.filter(run => ASKING.has(run.state));
  const choices = readActiveChangeChoices(reader, active.map(run => run.campaign_id));
  const productCards = new Map(cards.filter(card => card.waiting?.params.productChoice === 1).map(card => [card.runId, card.waiting!]));
  return active.flatMap(run => {
    const line = { ...about(run), rev: run.rev };
    const wait = waitingOf(run, null);
    const own = wait && wait.reason !== "cards_waiting" && !isFinishStartedPause(wait.reason) ? [{ ...line, waiting: wait }] : [];
    const card = productCards.get(run.campaign_id);
    const since = choices.get(run.campaign_id);
    const choice = card ?? (since === undefined ? undefined : choiceWaiting(since));
    return choice ? [...own, { ...line, waiting: choice }] : own;
  });
}

export function readCardsView(
  reader: SqlReader, filter: ProjectReadFilter, allowed: (projectId: string) => boolean, { now, groupMember = () => true }: BoardMoment,
) {
  const selected = projectsMatching(filter, groupMember);
  const scopeSet = filter.projectId !== undefined || filter.projectIds !== undefined;
  const otherQuestions = scopeSet ? countOtherQuestions(reader, selected, allowed) : 0;
  if (filter.projectIds?.length === 0)
    return { cards: [], doneTotal: 0, ideas: [], paused: [], questions: [], now, otherQuestions };
  const inProject = (projectId: string) => selected(projectId) && allowed(projectId);
  const runs = readBoardRecords(reader, now - DONE_DAYS * DAY)
    .filter((run) => inProject(run.project_id));
  const halted = limitedProviders(reader, now);
  const onBoard = runs.filter((run) => run.state !== "backlog");
  const temporary = temporaryProvidersByCampaign(reader, now, onBoard.filter((run) => run.state === "running").map((run) => run.campaign_id));
  const cards = cardsOf(reader, onBoard, { halted, temporary, mainWaits: mainWaits(reader, now) });
  const done = cards.filter((card) => card.state === "accepted").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || b.no - a.no);
  const cut = new Set(done.slice(DONE_LIMIT));
  const questions = boardQuestions(reader, runs, cards);
  // Пауза видна и у заявки, где карточек ещё нет.
  const paused = runs.filter((run) => run.state === "paused").map((run) => ({ ...about(run), rev: run.rev, ...finishStartedPauseFields(run) }));
  return { cards: cards.filter((card) => !cut.has(card)), doneTotal: done.length, ideas: ideasOf(reader, runs), paused, questions, now, otherQuestions };
}
