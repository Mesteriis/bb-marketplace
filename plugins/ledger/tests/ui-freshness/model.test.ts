// «Свежесть данных» (docs/specs/2026-12-12-ui-freshness-design.md): what the line says of the sources' state.
import assert from "node:assert/strict";
import { test } from "node:test";
import { freshness, refreshSaid, type FreshnessSources } from "../../src/ui/freshness/model.ts";

/** The test's clock is UTC: the screen's own is the owner's local time. */
const utc = (iso: string) => ({ day: iso.slice(0, 10), time: iso.slice(11, 16) });
const fresh: FreshnessSources = {
  today: "2026-12-12", now: "2026-12-12T14:30:00Z",
  accounts: [{ title: "BBVA", stale: false, on: "2026-12-12", bound: true }, { title: "Наличные", stale: false, on: null, bound: false }],
  sync: { needsReconnect: false, running: false, lastSyncAt: "2026-12-12T14:00:07Z", lastError: null },
  ecb: { loadedToday: true, error: null }, cbr: { loadedToday: true, error: null },
};
const view = (change: Partial<FreshnessSources>) => freshness({ ...fresh, ...change }, utc);
const item = (change: Partial<FreshnessSources>, id: string) => view(change).items.find(row => row.id === id);

test("everything is fresh: the line says so with the last sync's time, every source is listed", () => {
  assert.deepEqual(view({}), {
    state: "fresh", line: "Данные свежие · синхронизация сегодня в 14:00", steps: ["sync", "ecb", "cbr"],
    items: [
      { id: "sync", label: "ZenMoney", state: "fresh", text: "Синхронизация сегодня в 14:00", fix: null },
      { id: "balances", label: "Остатки счетов", state: "fresh", text: "Не старше 7 дней", fix: null },
      { id: "ecb", label: "Курсы ЕЦБ", state: "fresh", text: "Загружены сегодня", fix: null },
      { id: "cbr", label: "Курсы ЦБ РФ", state: "fresh", text: "Загружены сегодня", fix: null },
    ],
  });
});

test("without ZenMoney the line names the rates; the sync is neither listed nor run", () => {
  const result = view({ sync: null });
  assert.deepEqual([result.line, result.steps, result.items.map(row => row.id)], ["Данные свежие · курсы загружены сегодня", ["ecb", "cbr"], ["balances", "ecb", "cbr"]]);
});

test("a sync is stale after three hours; its day is said as the owner reads it", () => {
  const sync = (lastSyncAt: string | null) => item({ sync: { ...fresh.sync!, lastSyncAt } }, "sync");
  assert.deepEqual(sync("2026-12-12T11:30:00Z"), { id: "sync", label: "ZenMoney", state: "fresh", text: "Синхронизация сегодня в 11:30", fix: null });
  assert.deepEqual(sync("2026-12-12T11:29:59Z"), { id: "sync", label: "ZenMoney", state: "stale", text: "Синхронизация сегодня в 11:29 — больше трёх часов назад", fix: "refresh" });
  assert.equal(sync("2026-12-11T22:05:00Z")?.text, "Синхронизация вчера в 22:05 — больше трёх часов назад");
  assert.equal(sync("2026-12-05T09:00:00Z")?.text, "Синхронизация 05.12.2026 в 09:00 — больше трёх часов назад");
  assert.deepEqual(sync(null), { id: "sync", label: "ZenMoney", state: "stale", text: "Синхронизации ещё не было", fix: "refresh" });
});

test("a failed sync and a lost connection are problems: the first is run again, the second is fixed in ZenMoney", () => {
  assert.deepEqual(item({ sync: { ...fresh.sync!, lastError: "ZenMoney не ответил." } }, "sync"),
    { id: "sync", label: "ZenMoney", state: "problem", text: "Последняя синхронизация не прошла: ZenMoney не ответил.", fix: "refresh" });
  const lost = view({ sync: { ...fresh.sync!, needsReconnect: true } });
  assert.deepEqual(lost.items[0], { id: "sync", label: "ZenMoney", state: "problem", text: "Подключение потеряно: нужно подключить заново", fix: "zenmoney" });
  assert.deepEqual([lost.state, lost.line, lost.steps], ["problem", "Требует внимания: ZenMoney", ["ecb", "cbr"]]);
  const running = view({ sync: { ...fresh.sync!, running: true, lastSyncAt: null } });
  assert.deepEqual([running.items[0], running.steps], [{ id: "sync", label: "ZenMoney", state: "fresh", text: "Синхронизация идёт…", fix: null }, ["ecb", "cbr"]]);
});

test("stale balances are named with their days; a statement is asked for when an account is not synced", () => {
  const bbva = { title: "BBVA", stale: true, on: "2026-12-01", bound: false };
  const tinkoff = { title: "Т-Банк", stale: true, on: "2026-11-30", bound: true };
  assert.deepEqual(item({ accounts: [bbva, tinkoff, fresh.accounts[1]] }, "balances"),
    { id: "balances", label: "Остатки счетов", state: "stale", text: "Старше 7 дней: BBVA (от 01.12.2026), Т-Банк (от 30.11.2026)", fix: "accounts" });
  assert.deepEqual(item({ accounts: [tinkoff] }, "balances"),
    { id: "balances", label: "Остатки счетов", state: "stale", text: "Старше 7 дней: Т-Банк (от 30.11.2026)", fix: "refresh" });
  const many = ["А", "Б", "В", "Г", "Д"].map(title => ({ title, stale: true, on: null, bound: false }));
  assert.equal(item({ accounts: many }, "balances")?.text, "Старше 7 дней: А, Б, В и ещё 2");
});

test("rates not loaded today are stale, a failed load is a problem", () => {
  assert.deepEqual(item({ ecb: { loadedToday: false, error: null } }, "ecb"), { id: "ecb", label: "Курсы ЕЦБ", state: "stale", text: "Сегодня не загружались", fix: "refresh" });
  assert.deepEqual(item({ cbr: { loadedToday: true, error: "ЦБ РФ не ответил." } }, "cbr"),
    { id: "cbr", label: "Курсы ЦБ РФ", state: "problem", text: "Не загружены: ЦБ РФ не ответил.", fix: "refresh" });
  assert.deepEqual(view({ ecb: null, cbr: null }).items.map(row => row.id), ["sync", "balances"]);
});

test("the line names what is not fresh, the worst state wins", () => {
  const one = { title: "BBVA", stale: true, on: "2026-12-01", bound: false };
  const result = view({ accounts: [one, { ...one, title: "Revolut" }], ecb: { loadedToday: false, error: null }, sync: { ...fresh.sync!, lastSyncAt: "2026-12-12T08:00:00Z" } });
  assert.deepEqual([result.state, result.line], ["stale", "Стоит обновить: ZenMoney, остатки 2 счетов, курсы ЕЦБ"]);
  assert.equal(view({ accounts: [one] }).line, "Стоит обновить: остатки 1 счёта");
  assert.equal(view({ accounts: [one], cbr: { loadedToday: true, error: "ЦБ РФ не ответил." } }).line, "Требует внимания: остатки 1 счёта, курсы ЦБ РФ");
  assert.equal(view({ accounts: Array.from({ length: 21 }, (_, index) => ({ ...one, title: `Счёт ${String(index)}` })) }).line, "Стоит обновить: остатки 21 счёта");
});

test("the result of «Обновить всё» says what was updated and what was not, with the reason", () => {
  assert.deepEqual(refreshSaid([{ id: "sync", ok: true }, { id: "ecb", ok: true }, { id: "cbr", ok: true }]), { said: "Обновлено: ZenMoney, курсы ЕЦБ, курсы ЦБ РФ." });
  assert.deepEqual(refreshSaid([{ id: "sync", ok: true }, { id: "ecb", ok: false, reason: "Сеть недоступна." }, { id: "cbr", ok: false }]),
    { said: "Обновлено: ZenMoney.", problem: "Не обновлено: курсы ЕЦБ — Сеть недоступна; курсы ЦБ РФ — запрос не выполнен." });
  assert.deepEqual(refreshSaid([{ id: "ecb", ok: false, reason: "Сеть недоступна" }]), { said: "", problem: "Не обновлено: курсы ЕЦБ — Сеть недоступна." });
  assert.deepEqual(refreshSaid([]), { said: "Обновлять нечего." });
});
