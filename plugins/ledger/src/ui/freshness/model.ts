// «Свежесть данных» (docs/specs/2026-12-12-ui-freshness-design.md): one line of how fresh the sources are — the
// ZenMoney sync, the accounts' balances, the two official rates — and what «Обновить всё» runs. The states come from
// the server's own answers (`stale`, `loadedToday`, the sync's time and error): nothing is counted again here but the
// sync's age.
import { formatDay } from "../kit/dates.ts";

/** How long after a sync the data counts as fresh: the schedule runs every hour, so three hours is two missed runs. */
export const syncFreshMs = 3 * 60 * 60 * 1000;
const namedAccounts = 3;

export interface FreshnessSources {
  /** The server's day. */
  today: string;
  /** The moment the line is drawn for. */
  now: string;
  /** Every account's balance: `stale` is the server's word (older than seven days); `bound` — kept by the sync. */
  accounts: readonly { title: string; stale: boolean; on: string | null; bound: boolean }[];
  /** `null` — ZenMoney is not connected: nothing to say and nothing to run. */
  sync: { needsReconnect: boolean; running: boolean; lastSyncAt: string | null; lastError: string | null } | null;
  /** `null` — the session does not read the source. */
  ecb: { loadedToday: boolean; error: string | null } | null;
  cbr: { loadedToday: boolean; error: string | null } | null;
}

export type FreshnessState = "fresh" | "stale" | "problem";
export type FreshnessStep = "sync" | "ecb" | "cbr";
/** What mends a source: «Обновить всё», a statement on «Счета», the connection on «ZenMoney». */
export type FreshnessFix = "refresh" | "accounts" | "zenmoney";
export interface FreshnessItem { id: FreshnessStep | "balances"; label: string; state: FreshnessState; text: string; fix: FreshnessFix | null }
export interface Freshness { state: FreshnessState; line: string; items: FreshnessItem[]; steps: FreshnessStep[] }

/** A moment as the owner reads a clock: the day and `чч:мм` of the local time. */
export type LocalClock = (iso: string) => { day: string; time: string };
const pad = (part: number) => String(part).padStart(2, "0");
export const localClock: LocalClock = iso => {
  const date = new Date(iso);
  return { day: `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
};

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const inWords: Record<FreshnessItem["id"], string> = { sync: "ZenMoney", balances: "остатки", ecb: "курсы ЕЦБ", cbr: "курсы ЦБ РФ" };
/** «1 счёта», «2 счетов», «21 счёта». */
const ofAccounts = (count: number) => `${String(count)} ${count % 10 === 1 && count % 100 !== 11 ? "счёта" : "счетов"}`;

function syncItem(sync: NonNullable<FreshnessSources["sync"]>, sources: FreshnessSources, clock: LocalClock): FreshnessItem {
  const item = (state: FreshnessState, text: string, fix: FreshnessFix | null): FreshnessItem => ({ id: "sync", label: "ZenMoney", state, text, fix });
  if (sync.needsReconnect) return item("problem", "Подключение потеряно: нужно подключить заново", "zenmoney");
  if (sync.running) return item("fresh", "Синхронизация идёт…", null);
  if (sync.lastError) return item("problem", `Последняя синхронизация не прошла: ${sync.lastError}`, "refresh");
  if (!sync.lastSyncAt) return item("stale", "Синхронизации ещё не было", "refresh");
  const at = clock(sync.lastSyncAt), today = clock(sources.now).day;
  const when = `Синхронизация ${at.day === today ? "сегодня" : at.day === dayBefore(today) ? "вчера" : formatDay(at.day)} в ${at.time}`;
  return Date.parse(sources.now) - Date.parse(sync.lastSyncAt) > syncFreshMs ? item("stale", `${when} — больше трёх часов назад`, "refresh") : item("fresh", when, null);
}

function balancesItem(accounts: FreshnessSources["accounts"]): FreshnessItem {
  const stale = accounts.filter(account => account.stale);
  if (!stale.length) return { id: "balances", label: "Остатки счетов", state: "fresh", text: "Не старше 7 дней", fix: null };
  const names = stale.slice(0, namedAccounts).map(account => account.on ? `${account.title} (от ${formatDay(account.on)})` : account.title).join(", ");
  return { id: "balances", label: "Остатки счетов", state: "stale", fix: stale.some(account => !account.bound) ? "accounts" : "refresh",
    text: `Старше 7 дней: ${names}${stale.length > namedAccounts ? ` и ещё ${String(stale.length - namedAccounts)}` : ""}` };
}

function ratesItem(id: "ecb" | "cbr", label: string, rates: { loadedToday: boolean; error: string | null }): FreshnessItem {
  if (rates.error) return { id, label, state: "problem", text: `Не загружены: ${rates.error}`, fix: "refresh" };
  return rates.loadedToday ? { id, label, state: "fresh", text: "Загружены сегодня", fix: null } : { id, label, state: "stale", text: "Сегодня не загружались", fix: "refresh" };
}

export function freshness(sources: FreshnessSources, clock: LocalClock = localClock): Freshness {
  const { sync, ecb, cbr } = sources;
  const items = [
    ...sync ? [syncItem(sync, sources, clock)] : [],
    balancesItem(sources.accounts),
    ...ecb ? [ratesItem("ecb", "Курсы ЕЦБ", ecb)] : [],
    ...cbr ? [ratesItem("cbr", "Курсы ЦБ РФ", cbr)] : [],
  ];
  const off = items.filter(row => row.state !== "fresh");
  const state: FreshnessState = off.some(row => row.state === "problem") ? "problem" : off.length ? "stale" : "fresh";
  const named = (row: FreshnessItem) => row.id === "balances" ? `остатки ${ofAccounts(sources.accounts.filter(account => account.stale).length)}` : inWords[row.id];
  const synced = items.find(row => row.id === "sync");
  const line = state === "fresh"
    ? `Данные свежие · ${synced ? synced.text.replace(/^Синхронизация/u, "синхронизация") : "курсы загружены сегодня"}`
    : `${state === "problem" ? "Требует внимания" : "Стоит обновить"}: ${off.map(named).join(", ")}`;
  return { state, line, items, steps: [...sync && !sync.needsReconnect && !sync.running ? ["sync" as const] : [], ...ecb ? ["ecb" as const] : [], ...cbr ? ["cbr" as const] : []] };
}

/** What «Обновить всё» did, for the status line and — what failed — for the error under it. */
export function refreshSaid(results: readonly { id: FreshnessStep; ok: boolean; reason?: string }[]): { said: string; problem?: string } {
  if (!results.length) return { said: "Обновлять нечего." };
  const done = results.filter(row => row.ok).map(row => inWords[row.id]);
  const failed = results.filter(row => !row.ok).map(row => `${inWords[row.id]} — ${(row.reason ?? "запрос не выполнен").replace(/\.$/u, "")}`);
  return { said: done.length ? `Обновлено: ${done.join(", ")}.` : "", ...failed.length ? { problem: `Не обновлено: ${failed.join("; ")}.` } : {} };
}
