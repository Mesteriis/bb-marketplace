import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
import { LIVE_STEP } from "../../domain/live.ts";
import { specialistCauseLabel } from "../../domain/pipeline-specialist.ts";
import { currentSpecialist, type SpecialistMark } from "../../storage/pipeline-specialist.ts";
// К8 (T1575, contract.md, стыки 1 и 13): надзор за тредами карточек заявки. Никого не пускает и не принимает: пишет то, что
// читает шаг, — вопрос на видимой карточке, напоминание в очередь треду и новую ожидающую попытку вместо упавшей. Что уже
// сделано, видно в базе, поэтому перезапуск не даёт второго напоминания и второго пуска.
import { abandonReviewMerge } from "./introduction.ts";
import { opponentStage } from "./research.ts";
import { cancelReminders, latestReminder, manualAttention, manualAttentionKey, manualDeliveryKey, reminderIdleKey as idleKey, reminderKey, resetManualWatch, type ManualAttention } from "../../storage/reminders.ts";
import { EXECUTOR_TOOLS } from "../../ports/executor-tools.ts";
import { PARENT_CLOSED, PARENT_UNREADABLE } from "../../ports/threads.ts";
import { RUN_NOT_RUNNING } from "../../storage/launch-run.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { enqueue } from "../../storage/outbox.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { noteSeatRead } from "../dispatch/seat-reads.ts";
import { stops } from "./facts.ts";
import { hasReported } from "./reports.ts";
import { reopenReview, requeueWork, stopWorkWithoutRetry, resolveGone, stopStrays, type RequeueDeps } from "./requeue.ts";
import { isFrozen } from "../stop/freeze.ts";
import { rememberEnvironment } from "./thread-environment.ts";
import { noteAttemptWait } from "./wait-events.ts";
import { answerTemporaryLimit, limitDue, recordLimit, temporaryLimit, waitingOnLimit } from "../../storage/provider-limits.ts";
import { patchCard, patchRun, readCard, readCards, readRun, readVersion, setRunState, touchRun } from "./store.ts";
import { carryWorkTime, forgetWorkTime, sampleWorkTime, warnWorkTime } from "./work-time.ts";
import type { PipelineCard, PipelineRun, WaitReason } from "./types.ts";

/**
 * Что видно о треде. `busy` — ход идёт; `idle` — ход кончен; `stopping` — гасится; `failed` — агент в ошибке. `halted` —
 * не от хоста: попытку остановил владелец либо пуск снят.
 */
export interface ThreadSeen {
  readonly status: "busy" | "idle" | "stopping" | "failed" | "halted" | "gone";
  /** Окружение треда, когда хост его назвал. */
  readonly environmentId?: string;
  /** Почему треда у работы больше нет: удалён, в архиве, не найден. */
  readonly gone?: string;
  /** BB подтвердил удаление треда. */
  readonly deleted?: true;
  /** Перепускать нельзя и впервые: только вопрос владельцу. */
  readonly final?: boolean | undefined;
  /** Время последнего события треда: по нему виден ход, прошедший между взглядами. */
  readonly lastEventAt?: number;
  /** Категория ошибки провайдера у сорвавшегося треда, когда хост её назвал. */
  readonly failure?: string;
  readonly retryAt?: number;
  /** Сорвавшийся ход прерван перезапуском BB. */
  readonly restarted?: boolean;
  /** Сообщение треда ждёт места в очереди BB, хода нет: не молчание, отсчёт — с начала хода. */
  readonly queued?: boolean;
  /** Тред ждёт ответа на запрос разрешения или вопрос агента; `undefined` — прочитать не удалось. */
  readonly asking: boolean | undefined;
}

export interface WatchPorts extends RequeueDeps {
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  /** `undefined` — тред не прочитан: о нём ничего не решается. */
  thread(threadId: string): Promise<ThreadSeen | undefined>;
  /** Последний ответ исполнителя — для вопроса о молчании. */
  lastText(threadId: string): Promise<string | undefined>;
  /** Время появления напоминания в истории. Само помещение в очередь BB доставкой не считается. */
  reminderDeliveredAt?(threadId: string, outboxId: string): Promise<number | undefined>;
}

const ACTOR = "pipeline";
/** После напоминания автору или проверяющему столько ждут ответа. */
export const REVIEWER_PAUSE_MS = 10 * 60_000;
/** Замерший ход может не принять сообщение, которое должно его разбудить. */
const REMINDER_DELIVERY_MS = 20 * 60_000;
/** Отчёт сдан, а вердикта нет: напоминание сразу, замена — через столько после него. */
const HANDED_IN_PAUSE_MS = 2 * 60_000;
/** Столько идущий ход может не давать ни одного события, прежде чем о нём спросят. */
const HANG_MS = 60 * 60_000;
/** Паузы перед перепусками упавшей работы за круг; кончились — вопрос владельцу. */
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
/** Ход прерван перезапуском BB — не вина исполнителя: первый перепуск почти сразу. */
const RESTART_PAUSE_MS = 5_000;
/** Категории ошибки, которые пауза не лечит: лимит, бюджет, оплата. Перегрузка сюда не входит. */
const LIMITS: ReadonlySet<string> = new Set(["budget-exceeded", "billing"]);
/** Столько запросы треда могут не читаться: разовый сбой чтения вопроса не заводит. */
const BLIND_MS = 5 * 60_000;
/** Вопросы, которые ставит надзор и сам же снимает, когда тред ожил. */
const STUCK: ReadonlySet<string | null> = new Set(["thread_failed", "silent", "permission_pending"]);

export type Move =
  "none" | "ask_permission" | "ask_blind" | "fail_start" | "relaunch" | "ask_failed" | "ask_limit" | "ask_gone" | "ask_halted" | "remind" | "ask_silent" | "unmark" |
  "idle_start" | "idle_stop";

export interface Look {
  /** Для отдельной задачи решение о повторном пуске принимает владелец. */
  readonly manual?: true;
  /** Вопрос на видимой карточке: `own` — он про эту работу. `null` — не спрошена. */
  readonly mark: { readonly reason: string | null; readonly own: boolean; readonly since: number; readonly workDeadline?: boolean } | null;
  readonly seen: ThreadSeen;
  /** Заявка идёт: вне `running` не напоминают и не перезапускают. */
  readonly running: boolean;
  readonly reviewer: boolean;
  /** Несданная карточка подчиняется сроку работы стадии. */
  readonly tracksWork?: boolean;
  readonly reminded: boolean;
  /** Проверяющая кончила ход, отчитавшись либо передав работу, а вердикта нет: ждать её нечего. */
  readonly handedIn: boolean;
  /** Сколько раз работу уже перепускали на этом круге. */
  readonly tries: number;
  /** Сколько мс тред в ошибке; `undefined` — это видно впервые. */
  readonly failedFor: number | undefined;
  /** Сколько мс ход кончен без отчёта; `undefined` — это видно впервые. */
  readonly idleFor: number | undefined;
  readonly patience: number;
  /** Сколько мс ход не даёт событий; `undefined` — их время неизвестно. */
  readonly quietFor: number | undefined;
  /** Сколько мс не читаются запросы треда; `undefined` — читаются. */
  readonly blindFor: number | undefined;
}

/** Тред ожил после вопроса: ход идёт и, если время событий известно, есть новое. */
const alive = ({ status, lastEventAt }: ThreadSeen, since: number): boolean => status === "busy" && (lastEventAt === undefined || lastEventAt > since);

/** Вопрос уже стоит: снять его может только то, что тред ожил либо на запрос ответили. */
function answered(mark: NonNullable<Look["mark"]>, seen: ThreadSeen): Move {
  if (!mark.own || mark.workDeadline || !STUCK.has(mark.reason)) return "none";
  // Отвечать в пропавшем треде некому: прежний вопрос снимается, дальше работу ведёт разбор пропажи.
  if (seen.status === "gone") return mark.reason === "thread_failed" ? "none" : "unmark";
  const resolved = mark.reason === "permission_pending" ? seen.asking === false : alive(seen, mark.since);
  return resolved ? "unmark" : "none";
}

/** Ход кончен без сдачи: напоминание, у проверяющей ещё повторный пуск, затем вопрос. */
function silent({ idleFor, patience, reminded, reviewer, manual, tries }: Look): Move {
  if (!manual && !reminded) return "remind";
  if (idleFor === undefined) return "idle_start";
  if (idleFor < patience) return "none";
  if (!reminded) return "remind";
  return reviewer && tries === 0 ? "relaunch" : "ask_silent";
}

/** Пауза перед перепуском сорвавшейся работы; пропавший тред ждёт первую. */
const pauseOf = ({ seen, tries }: Look): number =>
  (seen.restarted === true && tries === 0 ? RESTART_PAUSE_MS : RETRY_MS[seen.status === "gone" ? 0 : tries]!);

/** Упавший тред: лимит — сразу вопрос, прочее — перепуск после паузы, а когда паузы кончились, вопрос. */
function failed(look: Look): Move {
  const { seen, tries, failedFor } = look;
  if (LIMITS.has(seen.failure!)) return "ask_limit";
  if (tries >= RETRY_MS.length) return "ask_failed";
  if (failedFor === undefined) return "fail_start";
  return failedFor >= pauseOf(look) ? "relaunch" : "none";
}

/** Треда больше нет: один перепуск после первой паузы, затем вопрос. */
function gone({ seen, tries, failedFor }: Look): Move {
  if (seen.final === true || tries > 0) return "ask_gone";
  if (failedFor === undefined) return "fail_start";
  return failedFor >= RETRY_MS[0] ? "relaunch" : "none";
}

/** Сорвавшаяся или остановленная работа: `undefined` — тред жив. */
function broken(look: Look): Move | undefined {
  if (look.manual && (look.seen.status === "failed" || look.seen.status === "gone")) return "ask_failed";
  if (look.seen.status === "halted") return "ask_halted";
  if (look.seen.status === "gone") return gone(look);
  return look.seen.status === "failed" ? failed(look) : undefined;
}

/** Живой тред: идущий ход спрашивают, только если он замер, кончившийся — по молчанию. */
function working(look: Look): Move {
  // Гасимый тред ничего не говорит о работе: отметки остаются.
  if (look.seen.status === "stopping") return "none";
  if ((look.blindFor ?? 0) >= BLIND_MS) return "ask_blind";
  if (look.seen.status !== "busy") return silent(look);
  return !look.tracksWork && (look.quietFor ?? 0) >= HANG_MS ? "ask_silent" : "idle_stop";
}

export function decide(look: Look): Move {
  const { mark, seen, running } = look;
  if (mark !== null) return answered(mark, seen);
  if (seen.asking) return "ask_permission";
  // Вне `running` и в очереди BB молчание не копится: отсчёт — с начала, когда ход пойдёт.
  if (!running || seen.queued) return look.idleFor === undefined ? "none" : "idle_stop";
  return broken(look) ?? working(look);
}

interface Work {
  readonly card: PipelineCard;
  /** Карточка, на которую пишется вопрос: у проверяющей работы — её предмет. */
  readonly shown: PipelineCard;
  readonly attempt: string;
  readonly thread: string | null;
  /** Попытка уже сорвалась: тред не читается. */
  readonly dead: boolean;
  /** Попытку остановил владелец либо пуск снят — текст вопроса; тред не читается. */
  readonly halted?: string;
  readonly provider: string | null;
  /** Ядро уже считает тред пропавшим: читать нечего. */
  readonly gone?: string;
  readonly launchIssue?: LaunchIssue;
  /** Проверяющая работа в `review` без вердикта. */
  readonly handedIn?: boolean;
  readonly submitted?: boolean;
}

interface Task {
  readonly task: string;
  readonly phase: string;
  readonly attempt: string | null;
  readonly state: string | null;
  readonly thread: string | null;
  readonly provider: string | null;
  /** Пуск снят до отправки: это решение, а не сбой. */
  readonly withdrawn: number;
  readonly launchIssue: LaunchIssue | null;
}

type LaunchIssue = "unreadable" | "uncertain" | "retry" | "previous_thread";
/** Причина меняется отдельно от состояния попытки; её же наблюдает адаптер тактов. Алиас a — текущая попытка. */
export const LAUNCH_ISSUE = `CASE WHEN a.execution_state = 'dispatching' AND a.thread_id IS NULL AND EXISTS (
  SELECT 1 FROM meta m JOIN question q ON q.id = 'question:dispatch.reconcile_stuck:' || m.value
  WHERE m.key = 'dispatch_retry_from:' || a.id AND q.status = 'open'
) THEN 'unreadable' WHEN a.execution_state = 'failed_infra' AND EXISTS (
  SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.state = 'rejected' AND d.last_error_code = 'AdapterRejected: spawn_retry_blocked'
) THEN 'previous_thread' WHEN a.execution_state = 'unknown' AND a.thread_id IS NULL THEN (
  SELECT CASE
    WHEN q.id = 'question:dispatch.reconcile_stuck:' || d.dispatch_id THEN 'unreadable'
    WHEN q.id = 'question:dispatch.unknown_attempt_state:' || a.id
      AND EXISTS (SELECT 1 FROM meta WHERE key = 'dispatch_card_absence:' || d.dispatch_id)
      AND EXISTS (SELECT 1 FROM assignment s JOIN task t ON t.id = a.task_id
        WHERE s.id = a.assignment_id AND t.current_assignment_id = s.id AND s.side_effecting = 0 AND s.retry_on_absence = 1
          AND t.availability <> 'paused') THEN 'retry'
    ELSE 'uncertain' END
  FROM remote_dispatch d JOIN question q ON q.status = 'open' AND q.id IN (
    'question:dispatch.unknown_attempt_state:' || a.id, 'question:dispatch.forged_thread_blocks_retry:' || a.id,
    'question:attempt.host_mismatch:' || a.id, 'question:dispatch.reconcile_stuck:' || d.dispatch_id,
    'question:binding_conflict:' || d.dispatch_id, 'question:duplicate_thread_needs_owner:' || d.dispatch_id)
  WHERE d.attempt_id = a.id AND d.state = 'unknown'
  ORDER BY CASE WHEN q.id = 'question:dispatch.unknown_attempt_state:' || a.id THEN 1 ELSE 0 END, q.id LIMIT 1
) END`;

const TASKS = "SELECT c.task_id AS task, t.phase AS phase, a.id AS attempt, a.execution_state AS state, a.thread_id AS thread, a.provider_id AS provider, " +
  "EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.state = 'rejected' AND d.last_error_code IN ('stop_before_send', 'stop_requested', 'frozen')) AS withdrawn, " +
  `${LAUNCH_ISSUE} AS launchIssue ` +
  "FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ?";
const LIVE: ReadonlySet<string> = new Set(["dispatching", "running", "awaiting_input"]);
/** Состояния, в которых треда у попытки нет или о нём ничего не известно. */
const MISSING: Readonly<Record<string, string>> = { lost: "Попытка потеряна: тред пропал", unknown: "Исход пуска неизвестен: тред не найден" };
const DEAD: ReadonlySet<string> = new Set(["failed_infra", "failed_agent"]);

/** За автором и проверяющим смотрим до конца хода, в котором они сдали работу. */
const due = (card: PipelineCard, { phase }: Task): boolean =>
  (card.kind === "verify" ? phase !== "cancelled" && phase !== "accepted" && phase !== "archived" : phase === "work" || phase === "review");

/** Что известно о попытке без чтения треда; `undefined` — ни треда, ни повода разбирать. */
function ending({ state, thread, withdrawn, launchIssue }: Task): Pick<Work, "dead" | "halted" | "gone" | "launchIssue"> | undefined {
  const halted = haltedBy(state, withdrawn);
  if (halted !== undefined) return { dead: false, halted };
  // host не ответил на создание: тред, может быть, жив, и повтор запрещает сама сверка — ждём, чем она кончится.
  if (launchIssue !== null && thread === null) return { dead: false, launchIssue };
  if (state === "unknown" && thread === null) return undefined;
  const gone = MISSING[state!];
  if (gone !== undefined) return { dead: false, gone };
  if (DEAD.has(state!)) return { dead: true };
  return LIVE.has(state!) && thread !== null ? { dead: false } : undefined;
}

const retainsWatch = (card: PipelineCard, task: Task): boolean =>
  due(card, task) && task.attempt !== null && ending(task) !== undefined;

/** Пущенная работа карточки; `undefined` — смотреть не за чем. */
function workOf(card: PipelineCard, task: Task, shown: PipelineCard | undefined): Work | undefined {
  if (!due(card, task) || shown === undefined || task.attempt === null) return undefined;
  const found = ending(task);
  const handedIn = card.kind === "verify" && task.phase === "review";
  return found && { card, shown, attempt: task.attempt, thread: task.thread, provider: task.provider, handedIn, submitted: submitted(card, task), ...found };
}

function haltedBy(state: Task["state"], withdrawn: number): string | undefined {
  if (state === "stopped") return "Попытка остановлена";
  return DEAD.has(state!) && withdrawn !== 0 ? "Пуск снят до отправки" : undefined;
}

/** Работы, за которыми есть что смотреть. */
function works(reader: SqlReader, campaignId: string): Work[] {
  const cards = readCards(reader, campaignId);
  const byId = new Map(cards.map((card) => [card.task_id, card]));
  const tasks = new Map(reader.all<Task>(TASKS, [campaignId]).map((task) => [task.task, task]));
  return cards.flatMap((card) => {
    if (card.step === LIVE_STEP) return [];
    const shown = card.kind === "verify" ? byId.get(card.subject_task_id!) : card;
    return workOf(card, tasks.get(card.task_id)!, shown) ?? [];
  });
}

/** Нынешние попытки карточек, чей пуск отложен из-за главного треда или состояния заявки. */
const UNSENT = "SELECT c.task_id AS task FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
  `JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? AND c.step IS NOT ${LIVE_STEP} AND a.execution_state = 'failed_infra' AND a.thread_id IS NULL ` +
  "AND EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.state = 'rejected' " +
  "AND (instr(d.last_error_code, ?) > 0 OR instr(d.last_error_code, ?) > 0 OR instr(d.last_error_code, ?) > 0))";

/**
 * Главный тред не готов или заявка приостановлена: новая попытка дождётся выдачи без расхода лимита сбоев.
 */
function requeueUnsent(tx: Tx, ports: WatchPorts, campaign: string): void {
  const run = readRun(tx, campaign);
  if (run === undefined || !WATCHED_RUNS.has(run.state)) return;
  for (const { task } of tx.all<{ task: string }>(UNSENT, [campaign, PARENT_CLOSED, PARENT_UNREADABLE, RUN_NOT_RUNNING])) {
    if (requeueWork(tx, ports, task, undefined, true)) patchCard(tx, task, { reminded_round: null }, { actor: ACTOR, now: ports.now() });
  }
}

const FROZEN_BEFORE_SEND = `SELECT c.task_id AS task, COALESCE(c.subject_task_id, c.task_id) AS shown, a.node_id AS node
  FROM pipeline_card c JOIN task t ON t.id = c.task_id JOIN execution_attempt a ON a.id = t.current_attempt_id
  WHERE c.campaign_id = ? AND c.step IS NOT ${LIVE_STEP} AND t.phase IN ('ready', 'work') AND a.execution_state = 'failed_infra' AND a.thread_id IS NULL
  AND EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.state = 'rejected' AND d.last_error_code = 'frozen')
  AND NOT EXISTS (SELECT 1 FROM event e WHERE e.action = 'request_stop' AND e.result = 'ok'
    AND json_extract(e.payload_json, '$.attempt_id') = a.id)`;

/** Прежняя версия закрывала ещё не отправленный пуск. После снятия заморозки у него снова будет ожидающая попытка. */
function requeueFrozen(tx: Tx, ports: WatchPorts, campaign: string): void {
  for (const { task, node, shown } of tx.all<{ task: string; node: string; shown: string }>(FROZEN_BEFORE_SEND, [campaign])) {
    if (isFrozen(tx, task, node) || !requeueWork(tx, ports, task, undefined, true)) continue;
    const card = readCard(tx, shown);
    if (card?.wait_reason !== "thread_failed" || card.wait_params?.text !== "Пуск снят до отправки") continue;
    if (card.wait_params.task !== (shown === task ? undefined : task)) continue;
    patchCard(tx, shown, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, { actor: ACTOR, now: ports.now() });
  }
}

const AUTHOR_DONE: ReadonlySet<string> = new Set(["review", "accepted", "cancelled"]);

/** Сдано: у автора — отчётом, у проверяющей — вердиктом. */
const submitted = (card: PipelineCard, { phase }: Pick<Task, "phase">): boolean =>
  (card.kind === "verify" ? card.verdict !== null || phase === "accepted" || phase === "cancelled" : AUTHOR_DONE.has(phase));


/** Вопрос про эту ли работу: у проверяющей он помечен её задачей. */
const ownMark = ({ card, shown }: Work): boolean => (card.kind === "verify" ? shown.wait_params?.task === card.task_id : shown.wait_params?.task === undefined);

const isLaunchMark = ({ shown }: Work): boolean => shown.wait_reason === "thread_failed"
  && (shown.wait_params?.launch_issue !== undefined || shown.wait_params?.text === "Исход пуска неизвестен: сверка тред не нашла");

const AUTHOR_REMINDER = "Империум: отчёта по задаче нет. Закончил — отчитайся и передай на проверку; не можешь — напиши, что мешает.";

interface Write {
  readonly tx: Tx;
  readonly ports: WatchPorts;
  readonly campaign: string;
  readonly work: Work;
  readonly text: string | undefined;
  /** Провайдер, чей лимит назван в вопросе: по нему считают закрытые провайдеры. */
  readonly limit?: string;
  readonly failure?: string | undefined;
  readonly rateLimit?: string;
  readonly retryCause?: RetryCause;
  readonly gone?: string | undefined;
  readonly workDeadline?: true;
}

function ask({ tx, ports, work: { card, shown, launchIssue }, text, limit, rateLimit, workDeadline }: Write, reason: WaitReason): void {
  if (card.stage_key === "ex-merge" && readIntroductionOptions(tx, card.campaign_id) !== undefined) {
    return abandonReviewMerge(tx, ports, card);
  }
  const by = { actor: ACTOR, now: ports.now() };
  const params = {
    ...(card.kind === "verify" ? { task: card.task_id } : {}), ...(limit === undefined ? {} : { limit }),
    ...(text === undefined ? {} : { text }),
    ...(rateLimit === undefined ? {} : { rate_limit: rateLimit }),
    ...(workDeadline ? { work_deadline: 1 } : {}),
    ...(launchIssue === undefined ? {} : { launch_issue: launchIssue === "retry" ? "uncertain" : launchIssue }),
  };
  patchCard(tx, shown.task_id, { asked_round: shown.round, wait_reason: reason, wait_params: params, wait_since: by.now }, by);
}

/** Тред ожил сам: вопрос снят, отсчёт молчания с начала; заявка, ждавшая только карточек, идёт дальше. */
function unmark({ tx, ports, campaign, work: { card, shown, attempt } }: Write): void {
  const by = { actor: ACTOR, now: ports.now() };
  patchCard(tx, shown.task_id, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
  if (shown.wait_reason === "silent") patchCard(tx, card.task_id, { reminded_round: null }, by);
  metaDelete(tx, idleKey(attempt));
  const run = readRun(tx, campaign)!;
  if ((run.wait_reason as string | null) !== "cards_waiting") return;
  patchRun(tx, campaign, { wait_reason: null, wait_params: null, wait_since: null }, by);
  if (run.state === "waiting_owner") setRunState(tx, campaign, "running", by);
}

/** Замена проверяющей, что ждёт пуска, а задача её осталась в `review`: так застряли пуски до этой правки. */
const STUCK_REVIEWS = "SELECT c.task_id AS task, c.subject_task_id AS subject, a.id AS attempt FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
  `JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? AND c.step IS NOT ${LIVE_STEP} AND c.kind = 'verify' AND c.verdict IS NULL AND t.phase = 'review' ` +
  "AND a.execution_state = 'queued' AND NOT EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id)";

/** Такие пуски оживают сами: задача возвращается в `work`, вопрос об отклонённом пуске этой работы снимается. */
function reviveReviews(tx: Tx, ports: WatchPorts, campaign: string): void {
  const run = readRun(tx, campaign);
  if (run === undefined || !WATCHED_RUNS.has(run.state)) return;
  for (const { task, subject, attempt } of tx.all<{ task: string; subject: string; attempt: string }>(STUCK_REVIEWS, [campaign])) {
    reopenReview(tx, task, ports.now());
    const shown = readCard(tx, subject)!;
    if (shown.asked_round !== shown.round || shown.wait_reason !== "step_refused" || shown.wait_params?.task !== task) continue;
    const work = { card: readCard(tx, task)!, shown, attempt, thread: null, provider: null, dead: false };
    unmark({ tx, ports, campaign, work, text: undefined });
  }
}

/** Тред сданной работы мог пропасть: вопрос ядра о нём ничего не решает — дальше карточку ведёт шаг. */
function settleSubmitted(tx: Tx, ports: WatchPorts, campaign: string): void {
  const run = readRun(tx, campaign);
  if (run === undefined || !WATCHED_RUNS.has(run.state)) return;
  const tasks = tx.all<Task>(TASKS, [campaign]);
  for (const card of readCards(tx, campaign)) {
    const task = tasks.find((one) => one.task === card.task_id)!;
    if (task.attempt !== null && submitted(card, task)) resolveGone(tx, ports, { attempt: task.attempt, node: ports.nodeId }, card.task_id);
  }
}

/**
 * Вопрос о работе, которую уже сдали: сдача могла прийти раньше, чем надзор увидел ответ в треде, и тогда за работой больше
 * не смотрят — снимать вопрос некому.
 */
function release(tx: Tx, ports: WatchPorts, campaign: string): void {
  const run = readRun(tx, campaign);
  if (run === undefined || !WATCHED_RUNS.has(run.state)) return;
  const byId = new Map(readCards(tx, campaign).map((card) => [card.task_id, card]));
  const tasks = new Map(tx.all<Task>(TASKS, [campaign]).map((task) => [task.task, task]));
  for (const shown of byId.values()) {
    if (shown.asked_round !== shown.round || !STUCK.has(shown.wait_reason) || shown.wait_params?.work_deadline === 1) continue;
    const card = byId.get((shown.wait_params?.task as string | undefined) ?? shown.task_id)!;
    const task = tasks.get(card.task_id)!;
    const work = { card, shown, attempt: task.attempt!, thread: null, provider: task.provider, dead: false };
    if (retainsWatch(card, task)) continue;
    if (submitted(card, task)) unmark({ tx, ports, campaign, work, text: undefined });
  }
}

/** Отказ остановки ставит её снова вместе с вопросом: прошла — вопрос отвечен делом, и шаг идёт дальше. */
function releaseStopped(tx: Tx, ports: WatchPorts, campaign: string): void {
  const run = readRun(tx, campaign);
  if (run === undefined || !WATCHED_RUNS.has(run.state)) return;
  const waiting = stops(tx, campaign);
  for (const shown of readCards(tx, campaign)) {
    if (shown.asked_round !== shown.round || shown.wait_params?.code !== "thread_stop_failed") continue;
    const task = shown.wait_params.task as string;
    if (waiting.has(task)) continue;
    const work = { card: readCard(tx, task)!, shown, attempt: current(tx, task)!.attempt, thread: null, provider: null, dead: false };
    unmark({ tx, ports, campaign, work, text: undefined });
  }
}

type Sender = Pick<WatchPorts, "nodeId" | "newId" | "now">;

/** Сообщение в тред — намерение в очереди той же транзакции; напоминание названо своей попыткой: сдача его отменяет. */
function send(tx: Tx, ports: Sender, threadId: string, text: string, remindedAttempt?: string): void {
  const id = ports.newId();
  enqueue(tx, {
    id, kind: "thread.send", effectClass: "mutating", payload: { threadId, text },
    dedupeKey: remindedAttempt === undefined ? `watch.send:${id}` : reminderKey(remindedAttempt, id), targetNodeId: ports.nodeId, correlationId: id, createdAt: ports.now(), createdBy: ACTOR,
    origin: { kind: "internal", step: "watch", nodeId: ports.nodeId },
  });
}

const current = (tx: Tx, taskId: string): { attempt: string; thread: string | null; phase: string } | undefined => tx.get(
  "SELECT a.id AS attempt, a.thread_id AS thread, t.phase FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [taskId],
);

/** Замечание владельца само будит работу: отдельно напоминать об отчёте не нужно. */
export function tellWork(tx: Tx, ports: Sender, taskId: string, text: string): void {
  const running = current(tx, taskId);
  if (running?.thread == null) return;
  const card = readCard(tx, taskId)!;
  cancelReminders(tx, taskId, ports.now());
  sendReminder(tx, ports, card, running.attempt, running.thread, text);
}

/** Владелец ответил на вопрос о живой работе: напоминание и отсчёт молчания — заново. */
export function restartSilence(tx: Tx, taskId: string, by: { readonly actor: string; readonly now: number }): void {
  const attempt = current(tx, taskId)?.attempt;
  patchCard(tx, taskId, { reminded_round: null }, by);
  if (attempt === undefined) return;
  metaDelete(tx, idleKey(attempt));
  forgetWorkTime(tx, attempt);
  cancelReminders(tx, taskId, by.now);
}

const limitAnswerKey = (attempt: string): string => `watch:limit-answer:${attempt}`;

/** Ответ относится к вопросу на видимой карточке, даже когда его задала дочерняя работа. */
export function answerFailure(tx: Tx, card: PipelineCard, now: number): void {
  if (card.asked_round !== card.round || card.wait_reason !== "thread_failed") return;
  const { task, rate_limit: rate, limit, text } = card.wait_params ?? {};
  if (typeof rate === "string") answerTemporaryLimit(tx, card.campaign_id, rate, card.task_id, now);
  if (typeof limit !== "string" || typeof text !== "string") return;
  const running = current(tx, typeof task === "string" ? task : card.task_id);
  if (running !== undefined) metaSet(tx, limitAnswerKey(running.attempt), text, now, ACTOR);
}

/** Новый пуск сорвавшейся работы по слову владельца; `false` — прежнюю попытку закрыть нельзя, ничего не записано. */
export function relaunchWork(tx: Tx, deps: RequeueDeps, taskId: string, replacement?: string): boolean {
  const prior = current(tx, taskId);
  const card = readCard(tx, taskId)!;
  if (prior !== undefined && submitted(card, prior)) return true;
  if (!requeueWork(tx, deps, taskId, replacement)) return false;
  const attempt = prior?.attempt;
  if (attempt !== undefined) {
    metaDelete(tx, idleKey(attempt));
    forgetWorkTime(tx, attempt);
  }
  // Перепуск по слову владельца начинает счёт пауз заново.
  for (const cause of RETRY_CAUSES) metaDelete(tx, triesKey(card, cause));
  patchCard(tx, taskId, { relaunched_round: null, reminded_round: null }, { actor: ACTOR, now: deps.now() });
  return true;
}

/** Проверяющей называется всё, что нужно для вызова: инструмент, задача и её ревизия. */
function reminderOf(tx: Tx, { card }: Work): string {
  if (card.kind !== "verify") return AUTHOR_REMINDER;
  const { rev } = tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [card.subject_task_id!])!;
  return `Империум: работа лежит в твоей копии, ждать ничего не нужно, вынеси вердикт инструментом ${EXECUTOR_TOOLS["review.verify"]} по задаче ${card.subject_task_id}, ревизия ${rev}.`;
}

/** Отправка и отметка круга записываются вместе, чтобы повторный такт не дублировал сообщение. */
function sendReminder(tx: Tx, ports: Sender, card: PipelineCard, attempt: string, thread: string, text: string): void {
  const now = ports.now();
  send(tx, ports, thread, text, attempt);
  patchCard(tx, card.task_id, { reminded_round: card.round }, { actor: ACTOR, now });
  metaSet(tx, idleKey(attempt), String(now), now, ACTOR);
}

function remind({ tx, ports, work }: Write): void {
  sendReminder(tx, ports, work.card, work.attempt, work.thread!, reminderOf(tx, work));
}

/** Новая ожидающая попытка; пустить заново нельзя — сразу вопрос владельцу. */
function relaunch(write: Write): void {
  const { tx, ports, work: { card, attempt } } = write;
  // Метки молчания и сбоя принадлежат мёртвой попытке.
  metaDelete(tx, idleKey(attempt));
  metaDelete(tx, failKey(attempt));
  if (!requeueWork(tx, ports, card.task_id)) return ask(write, "thread_failed");
  forgetWorkTime(tx, attempt);
  const key = triesKey(card, write.retryCause ?? "failed");
  metaSet(tx, key, String(triesOf(tx, key) + 1), ports.now(), ACTOR);
  patchCard(tx, card.task_id, { relaunched_round: card.round, reminded_round: null }, { actor: ACTOR, now: ports.now() });
}

const APPLY: Readonly<Record<Move, (write: Write) => void>> = {
  none: () => undefined,
  ask_permission: (write) => ask(write, "permission_pending"),
  ask_blind: (write) => ask({ ...write, text: "Запросы треда не читаются — проверьте тред" }, "permission_pending"),
  ask_halted: (write) => ask({ ...write, text: write.work.halted }, "thread_failed"),
  ask_gone: (write) => ask({ ...write, text: write.gone }, "thread_failed"),
  ask_failed: (write) => ask(write, "thread_failed"),
  ask_limit: (write) => {
    askProviderLimit(write, write.work.provider!);
  },
  fail_start: ({ tx, ports, work }) => metaSet(tx, failKey(work.attempt), String(ports.now()), ports.now(), ACTOR),
  ask_silent: (write) => ask(write, "silent"),
  relaunch,
  remind,
  unmark,
  idle_start: ({ tx, ports, work }) => metaSet(tx, idleKey(work.attempt), String(ports.now()), ports.now(), ACTOR),
  idle_stop: ({ tx, work }) => metaDelete(tx, idleKey(work.attempt)),
};

/** Заявки вне этих состояний надзор не касается. */
const WATCHED_RUNS: ReadonlySet<string> = new Set(["running", "paused", "waiting_owner"]);

async function seenBy(ports: WatchPorts, work: Work): Promise<ThreadSeen | undefined> {
  if (work.launchIssue !== undefined) return { status: "gone", final: true, asking: false };
  if (work.halted !== undefined) return { status: "halted", asking: false };
  if (work.gone !== undefined) return { status: "gone", gone: work.gone, asking: false };
  return work.dead ? { status: "failed", asking: false } : ports.thread(work.thread!);
}

const blindKey = (attempt: string): string => `watch:blind:${attempt}`;
const failKey = (attempt: string): string => `watch:failed:${attempt}`;
const RETRY_CAUSES = ["failed", "gone", "restart", "launch"] as const;
type RetryCause = typeof RETRY_CAUSES[number];

function retryCause(seen: ThreadSeen): RetryCause {
  if (seen.status === "gone") return "gone";
  return seen.restarted ? "restart" : "failed";
}

const triesKey = ({ task_id, round }: PipelineCard, cause: RetryCause): string =>
  cause === "failed" ? `watch:tries:${task_id}:${round}` : `watch:tries:${cause}:${task_id}:${round}`;
const triesOf = (reader: SqlReader, key: string): number => Number(metaGet(reader, key) ?? 0);

/** Сколько тред в ошибке; оживший отметку теряет. */
function failedFor(tx: Tx, ports: WatchPorts, attempt: string, { status }: ThreadSeen): number | undefined {
  if (status !== "failed" && status !== "gone") {
    metaDelete(tx, failKey(attempt));
    return undefined;
  }
  const since = metaGet(tx, failKey(attempt));
  return since === undefined ? undefined : ports.now() - Number(since);
}

/** Сколько не читаются запросы треда: первая неудача отмечается, удача отметку снимает. */
function blindFor(tx: Tx, ports: WatchPorts, attempt: string, { asking }: ThreadSeen): number | undefined {
  if (asking !== undefined) {
    metaDelete(tx, blindKey(attempt));
    return undefined;
  }
  const since = metaGet(tx, blindKey(attempt));
  if (since === undefined) metaSet(tx, blindKey(attempt), String(ports.now()), ports.now(), ACTOR);
  return ports.now() - Number(since ?? ports.now());
}

/** Сколько мс прошло с отметки; отметки нет — `undefined`. */
const elapsed = (now: number, since: number | undefined): number | undefined => (since === undefined ? undefined : now - since);

/** Отсчёт молчания идёт от отметки, но не раньше последнего события треда. */
function idleFor(tx: Tx, now: number, attempt: string, { lastEventAt }: ThreadSeen): number | undefined {
  const since = metaGet(tx, idleKey(attempt));
  return since === undefined ? undefined : now - Math.max(Number(since), lastEventAt ?? 0);
}

/** Автору дают время ответить после доставки напоминания. Неудачную доставку покажем владельцу. */
function authorIdle(tx: Tx, work: Work, now: number, seen: ThreadSeen, reminder: Reminder): number | undefined {
  const idle = idleFor(tx, now, work.attempt, seen);
  if (seen.status !== "idle" || work.card.reminded_round !== work.card.round) return idle;
  if (idle === undefined || reminder === undefined) return idle;
  if (reminder.state === "failed" || reminder.state === "cancelled") return Math.min(idle, now - reminder.updated_at);
  return reminder.delivered_at === null ? 0 : Math.min(idle, now - reminder.delivered_at);
}

/** Вопрос, стоящий на видимой карточке в этом круге. */
function markOf(work: Work): Look["mark"] {
  const { shown } = work;
  return shown.asked_round === shown.round
    ? { reason: shown.wait_reason, own: ownMark(work), since: shown.wait_since ?? 0, workDeadline: shown.wait_params?.work_deadline === 1 }
    : null;
}

/** Свежие записи о работе вместе с увиденным в треде. */
function lookAt(tx: Tx, ports: WatchPorts, run: PipelineRun, work: Work, seen: ThreadSeen, reminder: Reminder): Look {
  const { card, attempt } = work;
  const now = ports.now();
  const reviewer = card.kind === "verify";
  // Отказ `verdict_required` в `review` не пускает: долг виден и по отчёту при кончившемся ходе. Журнал читается только тут.
  const handedIn = work.handedIn === true || (reviewer && seen.status === "idle" && hasReported(tx, card.task_id));
  return {
    mark: markOf(work), seen, running: run.state === "running", reviewer, tracksWork: !work.submitted, reminded: card.reminded_round === card.round, handedIn,
    quietFor: elapsed(now, seen.lastEventAt), blindFor: blindFor(tx, ports, attempt, seen), tries: triesOf(tx, triesKey(card, retryCause(seen))),
    failedFor: failedFor(tx, ports, attempt, seen), idleFor: reviewer ? idleFor(tx, now, attempt, seen) : authorIdle(tx, work, now, seen, reminder),
    patience: handedIn ? HANDED_IN_PAUSE_MS : REVIEWER_PAUSE_MS,
  };
}

/** Через сколько мс перепуску выйдет срок: к нему будят такт. `undefined` — ждать нечего. */
function dueIn(look: Look, move: Move): number | undefined {
  if (move === "fail_start") return pauseOf(look);
  if (move !== "none" || !look.running || look.mark !== null || look.failedFor === undefined) return undefined;
  const left = pauseOf(look) - look.failedFor;
  return left > 0 ? left : undefined;
}

/** Новый тред оппонента открывается распоряжением о следующем раунде. */
function watchMove(tx: Tx, run: PipelineRun, work: Work, move: Move): Move {
  if (move !== "relaunch") return move;
  const version = readVersion(tx, run.pipeline_id, run.version!);
  const stage = version?.stages.find((one) => one.key === work.card.stage_key);
  return version && opponentStage(version, stage) ? "ask_failed" : move;
}

/** Пока ход идёт, надзор действует как до сдачи. После хода карточку ведёт следующий шаг. */
function submittedMove(look: Look): Move {
  if (look.seen.asking || look.seen.status === "busy" || look.seen.status === "stopping") return decide(look);
  return look.mark?.own && !look.mark.workDeadline && STUCK.has(look.mark.reason) ? "unmark" : "none";
}

const limitText = (provider: string, failure: string | undefined): string => `Лимит провайдера ${provider}: ${failure}`;

function askProviderLimit(write: Write, provider: string): void {
  const text = limitText(provider, write.failure);
  const { tx, work } = write;
  if (metaGet(tx, limitAnswerKey(work.attempt)) === text) return;
  if (markOf(work)?.own && work.shown.wait_params?.text === text) return;
  ask({ ...write, limit: provider, text }, "thread_failed");
}

function parkLimitedWork(write: Write): boolean {
  const { tx, ports, work } = write;
  if (!requeueWork(tx, ports, work.card.task_id)) return false;
  carryWorkTime(tx, work.attempt, current(tx, work.card.task_id)!.attempt, ports.now());
  if (work.card.reminded_round !== null) patchCard(tx, work.card.task_id, { reminded_round: null }, { actor: ACTOR, now: ports.now() });
  if (markOf(work)?.own) unmark(write);
  return true;
}

function temporaryRefusal(write: Write, provider: string, seen: ThreadSeen): void {
  const { tx, ports, work, campaign } = write;
  const prior = temporaryLimit(tx, campaign, provider);
  if (prior !== undefined && waitingOnLimit(tx, prior)) {
    if (prior.owner !== work.shown.task_id) parkLimitedWork(write);
    return;
  }
  if (recordLimit(tx, campaign, provider, ports.now(), seen.retryAt, work.shown.task_id)) {
    return ask({ ...write, rateLimit: provider, text: `Провайдер ${provider} трижды подряд отклонил работу из-за временного лимита` }, "thread_failed");
  }
  if (!parkLimitedWork(write)) ask(write, "thread_failed");
}

function rateCanWait(work: Work, provider: string, mark: Look["mark"]): boolean {
  if (work.submitted) return false;
  if (mark === null || mark.reason === "permission_pending" || mark.reason === "silent") return true;
  return work.shown.wait_params?.rate_limit === provider || work.shown.wait_params?.text === limitText(provider, "rate-limit");
}

function providerMove(write: Write, run: PipelineRun, seen: ThreadSeen): boolean {
  const { work } = write;
  if (seen.status !== "failed" || work.provider === null) return false;
  const mark = markOf(work);
  if (mark !== null && (!mark.own || mark.workDeadline)) return false;
  if (LIMITS.has(seen.failure!)) {
    askProviderLimit(write, work.provider);
    return true;
  }
  if (run.state === "paused" || seen.failure !== "rate-limit" || !rateCanWait(work, work.provider, mark)) return false;
  temporaryRefusal(write, work.provider, seen);
  return true;
}

function workSample(run: PipelineRun, work: Work, seen: ThreadSeen): "work" | "idle" | "hold" {
  if (run.state !== "running" || work.submitted || seen.queued || seen.asking !== false || markOf(work) !== null) return "hold";
  if (seen.status === "busy") return "work";
  return seen.status === "idle" ? "idle" : "hold";
}

type WorkDeadline = { move?: Move; due?: number; text?: string };
type WorkTime = ReturnType<typeof sampleWorkTime>;

function workDeadline(write: Write, run: PipelineRun, seen: ThreadSeen, reminder: Reminder): WorkDeadline {
  const { tx, ports, work } = write;
  const now = ports.now();
  const time = sampleWorkTime(tx, work.attempt, now, workSample(run, work, seen),
    { deliveredAt: reminder?.delivered_at, queuedAt: reminder?.created_at, eventAt: seen.lastEventAt });
  if (time.since === null) return {};
  if (time.warnedAt !== null) return warnedDeadline(tx, work, time, reminder);
  const stage = readVersion(tx, run.pipeline_id, run.version!)?.stages.find((one) => one.key === work.card.stage_key);
  if (stage === undefined || stage.kind === "owner") return {};
  const specialist = currentSpecialist(tx, work.card.task_id);
  const budget = Math.min(stage.cardMinutes, specialist === undefined ? Infinity : 30) * 60_000;
  const due = specialist === undefined ? budget - time.elapsed : Math.min(budget - time.elapsed, (run.deadline_at ?? Infinity) - now);
  if (due > 0) return { due };
  if (specialist !== undefined) return { move: "ask_failed", text: "Истёк срок последнего захода специалиста" };
  warnWorkTime(tx, work.attempt, time, now);
  return { move: "remind", due: REMINDER_DELIVERY_MS };
}

function warnedDeadline(tx: Tx, work: Work, time: WorkTime, reminder: Reminder): WorkDeadline {
  if (reminder?.state === "failed" || reminder?.state === "cancelled") {
    return { move: "ask_failed", text: "Не удалось доставить напоминание об истёкшем сроке работы карточки" };
  }
  const delivered = reminder?.delivered_at == null ? Infinity : REVIEWER_PAUSE_MS - (time.elapsed - time.warnedAt!);
  const due = Math.min(delivered, silenceRemaining(time.warning));
  if (due > 0) return { move: "none", due };
  return { move: triesOf(tx, triesKey(work.card, "failed")) < RETRY_MS.length ? "relaunch" : "ask_failed" };
}

function silenceRemaining(warning: WorkTime["warning"]): number {
  if (warning === undefined) return REMINDER_DELIVERY_MS;
  return warning.activityAt > warning.queuedAt ? HANG_MS - warning.quiet : REMINDER_DELIVERY_MS - warning.elapsed;
}

function applyWatchMove(write: Write, run: PipelineRun, look: Look, deadline: WorkDeadline, refresh: boolean): number | undefined {
  const { tx, work } = write;
  const move = work.submitted ? submittedMove(look) : watchMove(tx, run, work, deadline.move ?? decide(look));
  if (refresh && !work.submitted && ["relaunch", "ask_failed", "ask_gone", "ask_halted", "ask_limit", "ask_silent"].includes(move)) {
    if (work.shown.wait_reason === "thread_failed") return undefined;
    stopWorkWithoutRetry(tx, write.ports, work.card.task_id);
    ask({ ...write, text: deadline.text ?? write.text ?? write.failure ?? write.gone, workDeadline: true }, "thread_failed");
    return undefined;
  }
  const expired = deadline.move === "relaunch" || deadline.move === "ask_failed";
  const exhausted = move === "ask_failed" && look.tries >= RETRY_MS.length;
  const text = expired ? deadline.text ?? "Истёк срок работы карточки" : write.text;
  APPLY[move](expired || exhausted ? { ...write, text, workDeadline: true } : write);
  return dueIn(look, move) ?? deadline.due;
}

function specialistStopped(write: Write, mark: SpecialistMark, look: Look, deadline: WorkDeadline): boolean {
  const { seen } = look;
  if (write.work.submitted || !look.running) return false;
  const next = deadline.move ?? decide(look);
  const failed = ["failed", "gone", "halted"].includes(seen.status) || ["ask_failed", "ask_silent", "relaunch"].includes(next);
  if (!failed) return false;
  if (write.work.shown.wait_reason === "thread_failed") return true;
  const { tx, ports, work } = write;
  stopWorkWithoutRetry(tx, ports, work.card.task_id);
  const text = deadline.text ?? write.text ?? write.gone ?? seen.failure ?? "Ход специалиста сорвался";
  ask({ ...write, text, workDeadline: true }, "thread_failed");
  const shown = readCard(tx, work.card.task_id);
  patchCard(tx, work.card.task_id, { wait_params: { ...shown?.wait_params,
    specialist: "Официо Ассасинорум · 1 из 1", tried: specialistCauseLabel(mark.packet.cause), ...(work.thread === null ? {} : { specialist_thread: work.thread }),
  } }, { actor: ACTOR, now: ports.now() });
  return true;
}

/** Решение принимается по свежим записям той же транзакцией, что и пишется: пока читался тред, работа могла сдаться. */
function applyTo(tx: Tx, ports: WatchPorts, campaign: string, attempt: string, seen: ThreadSeen, text: string | undefined, delivery: Delivery | undefined): number | undefined {
  const run = readRun(tx, campaign);
  const work = works(tx, campaign).find((one) => one.attempt === attempt);
  if (run === undefined || run.version === null || !WATCHED_RUNS.has(run.state) || work === undefined) return undefined;
  const introduction = readIntroductionOptions(tx, campaign);
  if (introduction !== undefined && work.card.stage_key === "ex-merge" && !work.submitted && seen.status === "gone") {
    abandonReviewMerge(tx, ports, work.card);
    return undefined;
  }
  const write: Write = { tx, ports, campaign, work, text, failure: seen.failure, gone: seen.gone, retryCause: retryCause(seen) };
  const mark = markOf(work);
  if (work.launchIssue !== undefined) {
    applyLaunchIssue(write, run, work.launchIssue);
    return undefined;
  }
  if (work.thread !== null && mark?.own && isLaunchMark(work)) {
    unmark(write);
    return undefined;
  }
  // Пока читался старый снимок без треда, сверка могла привязать найденный.
  if (seen.final === true && seen.gone === undefined) return undefined;
  const reminder = work.card.reminded_round === work.card.round
    ? rememberDelivery(tx, latestReminder(tx, attempt), delivery, ports.now())
    : undefined;
  const deadline = workDeadline(write, run, seen, reminder);
  const specialist = currentSpecialist(tx, work.card.task_id);
  const refresh = introduction?.refresh === true;
  if (!refresh && specialist === undefined && providerMove(write, run, seen)) return undefined;
  const look = lookAt(tx, ports, run, work, seen, reminder);
  if (specialist !== undefined && specialistStopped(write, specialist, look, deadline)) return undefined;
  return applyWatchMove(write, run, look, deadline, refresh);
}

function applyLaunchIssue(write: Write, run: PipelineRun, issue: LaunchIssue): void {
  const { tx, ports, work } = write;
  if (run.state === "paused" || work.submitted) return;
  const mark = markOf(work);
  if (mark && (!mark.own || !isLaunchMark(work))) return;
  const key = triesKey(work.card, "launch");
  if (issue === "retry" && triesOf(tx, key) === 0
    && watchMove(tx, run, work, "relaunch") === "relaunch"
    && requeueWork(tx, ports, work.card.task_id)) {
    metaSet(tx, key, "1", ports.now(), ACTOR);
    if (mark) unmark(write);
  } else if (work.shown.wait_params?.launch_issue !== (issue === "retry" ? "uncertain" : issue)) {
    ask(write, "thread_failed");
  }
}

/** У решения сверки уже есть все факты. Его можно показать, пока обычный такт ждёт чужие треды. */
export function settleLaunchIssues(ports: WatchPorts, campaign: string): void {
  written(ports, (tx) => {
    const run = readRun(tx, campaign);
    if (run === undefined || run.version === null || (run.state !== "running" && run.state !== "waiting_owner")) return;
    for (const work of works(tx, campaign)) {
      if (work.launchIssue !== undefined) applyLaunchIssue({ tx, ports, campaign, work, text: undefined }, run, work.launchIssue);
    }
  });
}

const written = <T>(ports: WatchPorts, change: (tx: Tx) => T): void => {
  const done = ports.uow.run(change);
  if (!done.ok) throw new Error(`pipeline: надзор ${done.error.code}/${done.error.reason}`);
};

/** Последний ответ нужен только вопросу о молчании: читается, лишь когда ход кончен либо замер. */
async function quietText(ports: WatchPorts, { card, submitted, thread }: Work, seen: ThreadSeen): Promise<string | undefined> {
  const stalled = submitted && seen.status === "busy" && seen.lastEventAt !== undefined && ports.now() - seen.lastEventAt >= HANG_MS;
  const silenced = seen.status === "idle" && card.reminded_round === card.round;
  return thread !== null && (silenced || stalled) ? ports.lastText(thread) : undefined;
}

const queuedKey = (attempt: string): string => `watch:queued:${attempt}`;

/** Метка «ждёт места в BB» для окна; сменилась — заявке новый номер изменения. */
function noteQueued(tx: Tx, ports: WatchPorts, campaign: string, attempt: string, queued: boolean): void {
  if ((metaGet(tx, queuedKey(attempt)) !== undefined) === queued) return;
  if (queued) metaSet(tx, queuedKey(attempt), "1", ports.now(), ACTOR);
  else metaDelete(tx, queuedKey(attempt));
  touchRun(tx, campaign);
  noteAttemptWait(tx, campaign, attempt, queued, ports.now());
}

const QUEUED = "SELECT a.id AS attempt FROM pipeline_card c JOIN execution_attempt a ON a.task_id = c.task_id " +
  "JOIN meta m ON m.key = 'watch:queued:' || a.id WHERE c.campaign_id = ?";

/** Работу, за которой больше не смотрят (сдана, заменена), метка очереди не переживает. */
function forgetQueued(tx: Tx, ports: WatchPorts, campaign: string): void {
  const watched = new Set(works(tx, campaign).map((work) => work.attempt));
  for (const { attempt } of tx.all<{ attempt: string }>(QUEUED, [campaign])) {
    if (!watched.has(attempt)) noteQueued(tx, ports, campaign, attempt, false);
  }
}

/** Окружение живого треда пригодится, когда треда не станет. */
function remember(tx: Tx, ports: WatchPorts, { thread }: Work, { environmentId }: ThreadSeen): void {
  if (thread !== null && environmentId !== undefined) rememberEnvironment(tx, thread, environmentId, ports.now());
}

async function authorDelivery(ports: WatchPorts, work: Work, seen: ThreadSeen): Promise<Delivery | undefined> {
  const { card, attempt, thread } = work;
  if (thread === null || work.submitted || card.reminded_round !== card.round) return undefined;
  return observeDelivery(ports, { attempt, thread }, seen, true);
}

/** Один проход надзора по заявке. Отвечает, через сколько мс выйдет ближайший срок перепуска. */
export async function supervise(ports: WatchPorts, campaignId: string): Promise<number | undefined> {
  const dues: number[] = [];
  written(ports, (tx) => {
    stopStrays(tx, campaignId, ports.now());
    requeueUnsent(tx, ports, campaignId);
    requeueFrozen(tx, ports, campaignId);
    reviveReviews(tx, ports, campaignId);
    settleSubmitted(tx, ports, campaignId);
    release(tx, ports, campaignId);
    forgetQueued(tx, ports, campaignId);
    releaseStopped(tx, ports, campaignId);
  });
  for (const work of ports.uow.read((reader) => works(reader, campaignId))) {
    const seen = await seenBy(ports, work);
    const text = seen === undefined ? undefined : await quietText(ports, work, seen);
    const delivery = seen === undefined ? undefined : await authorDelivery(ports, work, seen);
    written(ports, (tx) => {
      const seat = seen?.deleted === true ? "gone"
        : seen === undefined || seen.status === "gone" ? "unknown"
        : seen.status === "failed" && !seen.queued ? "failed" : "busy";
      noteSeatRead(tx, work, seat, ports.now());
      if (seen === undefined) {
        sampleWorkTime(tx, work.attempt, ports.now(), "hold");
        return;
      }
      remember(tx, ports, work, seen);
      noteQueued(tx, ports, campaignId, work.attempt, seen.queued === true);
      const due = applyTo(tx, ports, campaignId, work.attempt, seen, text, delivery);
      if (due !== undefined) dues.push(due);
    });
  }
  const rate = ports.uow.read((reader) => limitDue(reader, campaignId, ports.now()));
  if (rate !== undefined) dues.push(rate);
  return dues.length === 0 ? undefined : Math.min(...dues);
}

/** Отдельные задачи используют тот же такт, снимок треда, отсчёт и очередь напоминаний, что и карточки. */
interface ManualWork { readonly task: string; readonly attempt: string; readonly thread: string; readonly paused: number }
const MANUAL = `SELECT t.id AS task, a.id AS attempt, a.thread_id AS thread,
  (t.availability = 'paused' OR c.state = 'paused') AS paused FROM task t
  JOIN campaign c ON c.id = t.campaign_id JOIN execution_attempt a ON a.id = t.current_attempt_id
  WHERE t.phase = 'work' AND a.thread_node_id = ? AND a.thread_id IS NOT NULL
  AND a.execution_state IN ('dispatching', 'running', 'awaiting_input')
  AND NOT EXISTS (SELECT 1 FROM pipeline_card c WHERE c.task_id = t.id)`;

const MANUAL_PAUSE_MS = 60_000;

type Reminder = ReturnType<typeof latestReminder>;
type Delivery = { readonly id: string; readonly at: number };
type ManualPorts = Pick<WatchPorts, keyof Sender | "thread" | "uow" | "reminderDeliveredAt">;

function manualClock(tx: Tx, attempt: string, seen: ThreadSeen, now: number, reminder: Reminder): number | undefined {
  const idle = idleFor(tx, now, attempt, seen);
  if (idle === undefined || reminder === undefined) return idle;
  return Math.min(idle, now - Math.max(reminder.updated_at, reminder.delivered_at ?? 0));
}

function manualMove(tx: Tx, work: ManualWork, seen: ThreadSeen, now: number, reminder: Reminder): Move {
  const reminded = reminder?.delivered_at != null;
  const pending = reminder !== undefined && !reminded && reminder.state !== "failed" && reminder.state !== "cancelled";
  if (seen.status === "idle" && !seen.asking && !seen.queued && pending) return "none";
  return decide({
    manual: true, mark: null, seen, running: true, reviewer: false, handedIn: false, tries: 0,
    reminded, idleFor: manualClock(tx, work.attempt, seen, now, reminder), patience: MANUAL_PAUSE_MS,
    failedFor: undefined, quietFor: undefined, blindFor: undefined,
  });
}

function manualIdle(tx: Tx, ports: Sender, work: ManualWork, move: Move): void {
  const { task, attempt, thread } = work;
  const now = ports.now();
  const reset = move === "idle_stop" || move === "ask_permission" || move === "ask_failed";
  if (reset && metaGet(tx, idleKey(attempt)) !== undefined) {
    metaDelete(tx, idleKey(attempt));
    cancelReminders(tx, task, now);
  }
  if (move === "idle_start" || move === "remind") metaSet(tx, idleKey(attempt), String(now), now, ACTOR);
  if (move === "remind") send(tx, ports, thread, AUTHOR_REMINDER, attempt);
}

function manualIssue(move: Move, seen: ThreadSeen, old: ManualAttention | undefined): ManualAttention | undefined {
  if (move === "ask_failed") return "failed";
  if (move === "ask_silent") return "silent";
  return move === "none" && seen.status === "idle" && !seen.queued ? old : undefined;
}

/** Перед записью попытка перечитывается: фаза, тред или текущая попытка могли смениться за время чтения BB. */
function markManual(tx: Tx, ports: Sender, work: ManualWork, seen: ThreadSeen | undefined, delivery: Delivery | undefined): boolean {
  const { task, attempt, thread } = work;
  const fresh = tx.get<ManualWork>(`${MANUAL} AND a.id = ? AND a.thread_id = ?`, [ports.nodeId, attempt, thread]);
  if (fresh === undefined) return false;
  const old = manualAttention(tx, attempt);
  if (fresh.paused) {
    resetManualWatch(tx, task, attempt, ports.now());
    return old !== undefined;
  }
  // Неизвестно, спрашивает ли тред: молчащему это не ставится в вину. Занятый или с очередью работает и так — метка снимается.
  if (seen === undefined || (seen.asking === undefined && seen.status === "idle" && !seen.queued)) return false;
  const now = ports.now();
  const reminder = latestReminder(tx, attempt);
  const confirmed = rememberDelivery(tx, reminder, delivery, now);
  const move = hasReported(tx, task) ? "idle_stop" : manualMove(tx, work, seen, now, confirmed);
  manualIdle(tx, ports, work, move);
  const next = manualIssue(move, seen, old);
  if (next === old) return false;
  if (next === undefined) metaDelete(tx, manualAttentionKey(attempt));
  else metaSet(tx, manualAttentionKey(attempt), next, ports.now(), ACTOR);
  return true;
}

function rememberDelivery(tx: Tx, reminder: Reminder, delivery: Delivery | undefined, now: number): Reminder {
  if (delivery === undefined || reminder?.id !== delivery.id || reminder.state !== "done" || reminder.delivered_at !== null) return reminder;
  metaSet(tx, manualDeliveryKey(delivery.id), String(delivery.at), now, ACTOR);
  return { ...reminder, delivered_at: delivery.at };
}

async function observeDelivery(ports: ManualPorts, work: Pick<ManualWork, "attempt" | "thread">, seen: ThreadSeen | undefined, busy = false): Promise<Delivery | undefined> {
  if (seen?.asking !== false || seen.queued || (seen.status !== "idle" && !(busy && seen.status === "busy"))) return undefined;
  const reminder = ports.uow.read((reader) => latestReminder(reader, work.attempt));
  if (reminder?.state !== "done" || reminder.delivered_at !== null) return undefined;
  const at = await ports.reminderDeliveredAt?.(work.thread, reminder.id);
  return at === undefined ? undefined : { id: reminder.id, at };
}

/** Возвращает задачи, у которых сменилось то, что должно увидеть открытое окно. */
export async function superviseManual(ports: ManualPorts): Promise<string[]> {
  const changed: string[] = [];
  for (const work of ports.uow.read((reader) => reader.all<ManualWork>(MANUAL, [ports.nodeId]))) {
    const seen = work.paused ? undefined : await ports.thread(work.thread);
    const delivery = await observeDelivery(ports, work, seen);
    const result = ports.uow.run((tx) => markManual(tx, ports, work, seen, delivery));
    if (!result.ok) throw new Error(`watch: ${result.error.code}`);
    if (result.value) changed.push(work.task);
  }
  return changed;
}
