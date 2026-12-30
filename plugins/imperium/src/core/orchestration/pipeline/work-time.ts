import type { Tx } from "../../storage/unit-of-work.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { PIPELINE_TICK_MS } from "./stall-rule.ts";

interface WorkTime {
  readonly elapsed: number;
  readonly since: number | null;
  readonly warnedAt: number | null;
  readonly deliveredAt?: number | null;
  readonly warning?: WarningClock | undefined;
}

interface WarningClock {
  readonly queuedAt: number;
  readonly elapsed: number;
  readonly activityAt: number;
  readonly quiet: number;
}

interface ReminderSample {
  readonly deliveredAt: number | null | undefined;
  readonly queuedAt: number | undefined;
  readonly eventAt: number | undefined;
}

type Sample = "work" | "idle" | "hold";

const key = (attempt: string): string => `watch:work-time:${attempt}`;
const empty: WorkTime = { elapsed: 0, since: null, warnedAt: null };
const MAX_GAP = 2 * PIPELINE_TICK_MS;

function store(tx: Tx, attempt: string, value: WorkTime, now: number): void {
  metaSet(tx, key(attempt), JSON.stringify(value), now, "pipeline");
}

/** Неподтверждённое время между чтениями не добавляется. После предупреждения ждём и в простое треда. */
export function sampleWorkTime(tx: Tx, attempt: string, now: number, status: Sample, reminder?: ReminderSample): WorkTime {
  const saved = metaGet(tx, key(attempt));
  const before = saved === undefined ? empty : JSON.parse(saved) as WorkTime;
  const running = status === "work" || (status === "idle" && before.warnedAt !== null);
  const gap = running ? observedGap(before.since, now) : 0;
  const deliveredAt = reminder?.deliveredAt ?? null;
  const added = before.warnedAt === null ? gap : afterDelivery(gap, now, deliveredAt);
  const warning = sampleWarning(before, now, gap, reminder);
  const time = { ...before, elapsed: before.elapsed + added, since: running ? now : null, deliveredAt, warning };
  if (running || before.since !== null) store(tx, attempt, time, now);
  return time;
}

function observedGap(since: number | null, now: number): number {
  return since === null || now < since || now - since > MAX_GAP ? 0 : now - since;
}

function afterDelivery(gap: number, now: number, deliveredAt: number | null): number {
  return deliveredAt === null ? 0 : Math.min(gap, Math.max(0, now - deliveredAt));
}

const warningAt = (at: number): WarningClock => ({ queuedAt: at, elapsed: 0, activityAt: at, quiet: 0 });

function sampleWarning(before: WorkTime, now: number, gap: number, reminder: ReminderSample | undefined): WarningClock | undefined {
  if (before.warnedAt === null) return undefined;
  const warning = before.warning ?? warningAt(reminder?.queuedAt ?? now);
  const last = warning.activityAt === reminder?.deliveredAt ? warning.queuedAt : warning.activityAt;
  const event = reminder?.eventAt;
  const advanced = event !== undefined && event > last && event <= now && event !== reminder?.deliveredAt;
  return { ...warning, elapsed: warning.elapsed + gap, activityAt: advanced ? event : last,
    quiet: advanced ? Math.min(gap, now - event) : warning.quiet + gap };
}

export function warnWorkTime(tx: Tx, attempt: string, time: WorkTime, now: number): void {
  store(tx, attempt, { ...time, warnedAt: time.elapsed, deliveredAt: null, warning: warningAt(now) }, now);
}

export const forgetWorkTime = (tx: Tx, attempt: string): void => metaDelete(tx, key(attempt));

/** Первый такт после старта сохраняет итоги, но отбрасывает точку прошлого процесса. */
export function startWorkSampling(tx: Tx, nodeId: string, now: number): void {
  tx.run(
    `UPDATE meta SET value = json_set(value, '$.since', NULL), updated_at = ?
     WHERE key IN (SELECT 'watch:work-time:' || id FROM execution_attempt WHERE thread_node_id = ?)
       AND json_extract(value, '$.since') IS NOT NULL`,
    [now, nodeId],
  );
}

/** После ожидания провайдера сохраняется уже потраченное время, предупреждение адресуется новому треду. */
export function carryWorkTime(tx: Tx, previous: string, next: string, now: number): void {
  const saved = metaGet(tx, key(previous));
  if (saved === undefined) return;
  const { elapsed } = JSON.parse(saved) as WorkTime;
  store(tx, next, { ...empty, elapsed }, now);
  forgetWorkTime(tx, previous);
}

/** Пауза между тактами сохраняет уже отработанное время до точного момента перехода. */
export function pauseWorkTime(tx: Tx, campaign: string, now: number, task?: string): void {
  tx.run(
    `UPDATE meta SET value = json_set(value, '$.elapsed',
       json_extract(value, '$.elapsed') + CASE
         WHEN ? - json_extract(value, '$.since') BETWEEN 0 AND ?
         THEN CASE WHEN json_extract(value, '$.warnedAt') IS NULL THEN ? - json_extract(value, '$.since')
           WHEN json_extract(value, '$.deliveredAt') IS NOT NULL
           THEN max(0, ? - max(json_extract(value, '$.since'), json_extract(value, '$.deliveredAt')))
           ELSE 0 END ELSE 0 END, '$.since', NULL), updated_at = ?
     WHERE key IN (SELECT 'watch:work-time:' || t.current_attempt_id
       FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ? AND (? IS NULL OR c.task_id = ?))
       AND json_extract(value, '$.since') IS NOT NULL`,
    [now, MAX_GAP, now, now, now, campaign, task ?? null, task ?? null],
  );
}
