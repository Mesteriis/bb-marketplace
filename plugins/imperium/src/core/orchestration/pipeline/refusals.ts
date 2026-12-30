// Отказы шага повторяются с паузой. Ожидание файла опроса и Git сохраняется в базе заявки.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

/** Паузы перед повтором по числу отказов подряд; дальше — раз в минуту. */
const PAUSES = [5_000, 15_000, 60_000];
const ASK_AFTER = 3;
const GIT_WAIT_MS = 300_000;
const GIT_PAUSES = [5_000, 15_000, 30_000, 60_000];
const waitsForGit = (code: string | undefined): boolean => code === "git_busy" || code === "repo_changed_during_read";

export interface Refusal {
  readonly code: string;
  readonly count: number;
  readonly retryAt: number;
  readonly until?: number;
  readonly ordinary?: number;
  /** Вопрос владельцу задан: дошедшее сюда после него начинает счёт заново — пометку он снял. */
  asked: boolean;
  /** Карточка, на которой спрошено: пока владелец не ответил, действие стоит. */
  on: string | null;
  /** Наступивший срок повтора уже разбудил проход. */
  woken: boolean;
}

export type Refusals = Map<string, Refusal>;

/** Пауза ещё идёт: действие не выполняется и ничего не читает. */
export const paused = (refusals: Refusals, key: string, now: number): boolean => {
  const last = refusals.get(key);
  return last !== undefined && !last.asked && now < last.retryAt;
};

/** Записывает отказ. Истина — пора спрашивать владельца. */
export function refuse(refusals: Refusals, key: string, code: string, now: number): boolean {
  const last = refusals.get(key);
  const prior = last?.asked ? undefined : last;
  const count = (prior?.count ?? 0) + 1;
  const busy = waitsForGit(code);
  const ordinary = ordinaryCount(prior) + (busy ? 0 : 1);
  const until = last?.until ?? (busy ? now + GIT_WAIT_MS : undefined);
  const retryAt = busy ? Math.min(until!, now + pause(GIT_PAUSES, count - ordinary)) : now + pause(PAUSES, ordinary);
  refusals.set(key, { code, count, retryAt, ordinary, ...(until === undefined ? {} : { until }), asked: false, on: null, woken: false });
  return busy ? now >= until! : ordinary >= ASK_AFTER;
}

const pause = (values: readonly number[], count: number): number => values[Math.min(count, values.length) - 1]!;

function ordinaryCount(prior: Refusal | undefined): number {
  if (prior === undefined) return 0;
  return prior.ordinary ?? (waitsForGit(prior.code) ? 0 : prior.count);
}

export const lastOrdinaryAttempt = (prior: Refusal | undefined): boolean =>
  ordinaryCount(prior?.asked ? undefined : prior) >= ASK_AFTER - 1;

export const ordinaryAttemptsExhausted = (prior: Refusal | undefined): boolean => ordinaryCount(prior) >= ASK_AFTER;

const DURABLE = new Set(["survey_unavailable", "git_disk_full", "git_write_failed", "quality_measure_failed", "check_not_prepared"]);

/** Сохраняемые отказы держат срок, счётчик и причину повтора после перезапуска. */
export function durableRefusal(state: Refusal | undefined): boolean {
  return state !== undefined && (state.until !== undefined || DURABLE.has(state.code));
}

/** Ответ владельца позволяет сделать пробу, но не начинает пятиминутный отсчёт заново. */
export function refusalAtQuestion(state: Refusal | undefined, card: string | null): Refusal | undefined {
  return state?.until === undefined ? undefined : { ...state, asked: true, on: card };
}

/** Наступил ли срок хоть одного повтора; о каждом говорит один раз. */
export function takeDue(refusals: Refusals, now: number): boolean {
  const due = [...refusals.values()].filter((one) => !one.asked && !one.woken && now >= one.retryAt);
  for (const one of due) one.woken = true;
  return due.length > 0;
}

export function readRefusal(reader: SqlReader, key: string): Refusal | undefined {
  const found = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
  return found === undefined ? undefined : { ...(JSON.parse(found.value) as Refusal), woken: false };
}

export function storeRefusal(tx: Tx, key: string, value: Refusal | undefined, now: number): void {
  if (value === undefined) {
    tx.run("DELETE FROM meta WHERE key = ?", [key]);
    return;
  }
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline') " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  [key, JSON.stringify(value), now, now]);
}
