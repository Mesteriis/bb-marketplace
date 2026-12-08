// Rates history slice: the Bank of Russia's official euro rate kept as history (cbr-history.ts) from XML_dynamic.asp.
// The stand-in answers as the real bank did on 08.12.2026 (coordinator's request; only dates and the code went out): the
// root and records below, 01.12 → 90,2519, 02.12 → 90,4654, 03.12 → 90,5746; only the days a rate was set (Tuesday to
// Saturday here; New Year holidays 01–09.01.2026 have none); XML_daily for Sunday 06.12 answered the rate set 05.12.
// Weekdays by hand: 05.12.2026 Sat, 06 Sun, 07 Mon, 08 Tue; 31.12.2025 Wed; 10.01.2026 Sat, 13.01 Tue.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { cbrHistoryRefresher, cbrHistoryView, dataHasRub, parseCbrDynamic, readCbrDynamic } from "../../src/adapters/bb/russia-tax/cbr-history.ts";
import { openCbrEurStore } from "../../src/adapters/bb/russia-tax/cbr-store.ts";

const real: Record<string, string> = { "2026-12-01": "90,2519", "2026-12-02": "90,4654", "2026-12-03": "90,5746" };
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dotted = (date: string) => date.split("-").reverse().join(".");
/** Synthetic rate of a setting day: 90,<month><day> — 05.12 is 90,1205. */
const value = (day: string) => real[day] ?? `90,${day.slice(5, 7)}${day.slice(8, 10)}`;
const setting = (day: string) => {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday >= 2 && weekday <= 6 && !(day >= "2026-01-01" && day <= "2026-01-09");
};

/** The answer the bank gives for a range (windows-1251; ASCII here). */
function answer(from: string, until: string, last: string) {
  const records: string[] = [];
  for (let day = from; day <= until && day <= last; day = shift(day, 1)) {
    if (setting(day)) records.push(`<Record Date="${dotted(day)}" Id="R01239"><Nominal>1</Nominal><Value>${value(day)}</Value><VunitRate>${value(day)}</VunitRate></Record>`);
  }
  return `<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01239" DateRange1="${dotted(from)}" DateRange2="${dotted(until)}" name="Foreign Currency Market Dynamic">${records.join("")}</ValCurs>`;
}
const url = (from: string, until: string) => `https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=${from.split("-").reverse().join("/")}&date_req2=${until.split("-").reverse().join("/")}&VAL_NM_RQ=R01239`;

function bank(last: () => string) {
  const asked: string[] = [];
  const fail: ("503" | "down")[] = [];
  const read = (target: string) => readCbrDynamic(() => (async (requested: string) => {
    asked.push(requested);
    const next = fail.shift();
    if (next === "down") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (next === "503") return new Response("", { status: 503 });
    const params = new URL(requested).searchParams;
    const iso = (text: string | null) => (text ?? "").split("/").reverse().join("-");
    return new Response(answer(iso(params.get("date_req1")), iso(params.get("date_req2")), last()),
      { status: 200, headers: { "content-type": "application/xml; charset=windows-1251" } });
  }) as unknown as typeof fetch, target);
  return { asked, fail, read };
}

function stand(db: DatabaseSync, at: { today: string; clock: string }, service: ReturnType<typeof bank>) {
  let id = 0;
  const pauses: number[] = [];
  const refresher = cbrHistoryRefresher({ db: db as never, read: service.read, today: () => at.today, now: () => new Date(at.clock),
    pause: async ms => { pauses.push(ms); }, newId: () => `run-${++id}-${at.clock}`, transaction: run => run() });
  return { refresher, pauses };
}

test("ответ настоящего ЦБ за 01–08.12.2026 читается: дни установки и курсы; евро, диапазон — строго", () => {
  const xml = answer("2026-12-01", "2026-12-08", "2026-12-08");
  assert.deepEqual(parseCbrDynamic(xml, { from: "2026-12-01", until: "2026-12-08" }), { rates: [
    { date: "2026-12-01", value: "90.2519", nominal: 1 }, { date: "2026-12-02", value: "90.4654", nominal: 1 },
    { date: "2026-12-03", value: "90.5746", nominal: 1 }, { date: "2026-12-04", value: "90.1204", nominal: 1 },
    { date: "2026-12-05", value: "90.1205", nominal: 1 }, { date: "2026-12-08", value: "90.1208", nominal: 1 }] });
  assert.deepEqual(parseCbrDynamic(xml.replace('ValCurs ID="R01239"', 'ValCurs ID="R01235"'), { from: "2026-12-01", until: "2026-12-08" }),
    { error: "Ответ ЦБ РФ не по евро: R01235." });
  assert.deepEqual(parseCbrDynamic(xml, { from: "2026-12-01", until: "2026-12-07" }), { error: "Ответ ЦБ РФ не за запрошенные 01.12.2026–07.12.2026." });
  // A day after the range (a rate set for tomorrow) — refused, as in small slice 10.
  const later = xml.replace('DateRange2="08.12.2026"', 'DateRange2="07.12.2026"');
  assert.deepEqual(parseCbrDynamic(later, { from: "2026-12-01", until: "2026-12-07" }), { error: "В ответе ЦБ РФ день 08.12.2026 вне запрошенных 01.12.2026–07.12.2026." });
  assert.deepEqual(parseCbrDynamic(xml.replace("<Value>90,2519</Value>", "<Value>90.2519</Value>"), { from: "2026-12-01", until: "2026-12-08" }),
    { error: "Ответ ЦБ РФ не прочитан: запись не по форме." });
  assert.deepEqual(parseCbrDynamic("<html>busy</html>", { from: "2026-12-01", until: "2026-12-08" }), { error: "Ответ ЦБ РФ не прочитан: нет ValCurs." });
});

test("день выплаты → курс: воскресенье 06.12 и понедельник 07.12 — курс 05.12, как XML_daily; праздники 05.01.2026 — курс 31.12.2025", async () => {
  const db = new DatabaseSync(":memory:");
  const service = bank(() => "2026-12-08");
  const run = await stand(db, { today: "2026-12-08", clock: "2026-12-08T09:00:00Z" }, service).refresher.run();
  assert.deepEqual(service.asked, [url("2021-12-08", "2021-12-31"), url("2022-01-01", "2022-12-31"), url("2023-01-01", "2023-12-31"),
    url("2024-01-01", "2024-12-31"), url("2025-01-01", "2025-12-31"), url("2026-01-01", "2026-12-08")]);
  assert.deepEqual([run?.error, run?.left, run?.coverage], [null, 0, { from: "2021-12-08", through: "2026-12-08" }]);
  const store = openCbrEurStore(db as never);
  const source = url("2026-01-01", "2026-12-08");
  assert.deepEqual(store.rate("2026-12-06"), { date: "05.12.2026", value: "90.1205", nominal: 1, source });
  assert.deepEqual(store.rate("2026-12-07"), { date: "05.12.2026", value: "90.1205", nominal: 1, source });
  assert.deepEqual(store.rate("2026-12-01"), { date: "01.12.2026", value: "90.2519", nominal: 1, source });
  assert.deepEqual(store.rate("2026-12-08")?.date, "08.12.2026");
  assert.deepEqual(store.rate("2026-01-05"), { date: "31.12.2025", value: "90.1231", nominal: 1, source: url("2025-01-01", "2025-12-31") });
  assert.deepEqual(store.rate("2026-01-12")?.date, "10.01.2026");
  // Before the first day kept and after today — nothing from the history.
  assert.equal(store.rate("2021-12-07"), null);
  assert.equal(store.rate("2021-12-08")?.date, "08.12.2021");
  assert.equal(store.rate("2026-12-09"), null);
});

test("дни, уже лежащие в базе по срезу 10, читаются побайтно прежними — история их не подменяет", async () => {
  const db = new DatabaseSync(":memory:");
  const store = openCbrEurStore(db as never);
  const daily = { day: "2026-12-06", date: "05.12.2026", value: "90.1205", nominal: 1, source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=06/12/2026",
    receivedAt: "2026-12-07T10:00:00.000Z" };
  store.keep(daily);
  const before = JSON.stringify(store.rate("2026-12-06"));
  await stand(db, { today: "2026-12-08", clock: "2026-12-08T09:00:00Z" }, bank(() => "2026-12-08")).refresher.run();
  assert.equal(JSON.stringify(store.rate("2026-12-06")), before);
  assert.equal(before, '{"date":"05.12.2026","value":"90.1205","nominal":1,"source":"https://www.cbr.ru/scripts/XML_daily.asp?date_req=06/12/2026"}');
  // The slice 10 step finds nothing missing for a day the history covers: no XML_daily request.
  assert.deepEqual(store.missing(["2026-12-06", "2026-12-07", "2026-11-30"]), []);
});

test("понедельник: охват по субботу (воскресенье и понедельник ещё не охвачены); во вторник догон воскресенья–вторника одним запросом", async () => {
  const db = new DatabaseSync(":memory:");
  const at = { today: "2026-12-07", clock: "2026-12-07T09:00:00Z" };
  const service = bank(() => "2026-12-08");
  const { refresher } = stand(db, at, service);
  const monday = await refresher.run();
  // Review 1: days after the last rate set that reach yesterday or today are not covered — asked again the next day.
  assert.deepEqual(monday?.coverage, { from: "2021-12-07", through: "2026-12-05" });
  const store = openCbrEurStore(db as never);
  assert.equal(store.rate("2026-12-07"), null);
  assert.equal(store.rate("2026-12-06"), null);
  assert.equal(store.rate("2026-12-05")?.date, "05.12.2026");
  Object.assign(at, { today: "2026-12-08", clock: "2026-12-08T09:00:00Z" });
  const tuesday = await refresher.run();
  assert.deepEqual(service.asked.at(-1), url("2026-12-06", "2026-12-08"));
  assert.equal(service.asked.length, 7);
  assert.deepEqual([tuesday?.received, store.rate("2026-12-06")?.date, store.rate("2026-12-07")?.date, store.rate("2026-12-08")?.date],
    [1, "05.12.2026", "05.12.2026", "08.12.2026"]);
});

test("раз в сутки: после удачной загрузки перезапуск — 0 запросов; отказ утром (3 попытки) — не загрузка, вечером догон", async () => {
  const db = new DatabaseSync(":memory:");
  const at = { today: "2026-12-08", clock: "2026-12-08T07:00:00Z" };
  const service = bank(() => "2026-12-08");
  const first = stand(db, at, service);
  service.fail.push("down", "503", "down");
  const morning = await first.refresher.run();
  assert.deepEqual([morning?.received, morning?.coverage, morning?.error, service.asked.length, first.pauses], [0, null,
    "08.12.2021–31.12.2021: ЦБ РФ не ответил: курсы не получены.", 3, [5000, 5000]]);
  at.clock = "2026-12-08T18:00:00Z";
  const evening = await first.refresher.run();
  assert.deepEqual([evening?.error, evening?.coverage?.through, service.asked.length], [null, "2026-12-08", 9]);
  const again = stand(db, { today: "2026-12-08", clock: "2026-12-08T19:00:00Z" }, service).refresher;
  assert.equal(await again.run(), null);
  assert.equal(service.asked.length, 9);
  const view = cbrHistoryView(db as never, "2026-12-08");
  assert.deepEqual([view.source, view.loadedToday, view.from, view.through, view.run?.error], ["ЦБ РФ, официальный курс евро", true, "2021-12-08", "2026-12-08", null]);
});

test("нет рублей и листков — автоматический запуск в сеть не идёт; кнопка идёт всегда", async () => {
  const db = new DatabaseSync(":memory:");
  const service = bank(() => "2026-12-08");
  const refresher = cbrHistoryRefresher({ db: db as never, read: service.read, needed: async () => false, today: () => "2026-12-08",
    now: () => new Date("2026-12-08T09:00:00Z"), pause: async () => undefined, newId: () => "run-1", transaction: run => run() });
  assert.equal(await refresher.run(), null);
  assert.equal(service.asked.length, 0);
  assert.equal((await refresher.run("button"))?.error, null);
  assert.equal(service.asked.length, 6);
});

test("рубли в данных: счёт, остаток или операция в RUB", () => {
  const db = new DatabaseSync(":memory:");
  assert.equal(dataHasRub(db as never), false);
  db.exec("CREATE TABLE ledger_bank_operations (currency TEXT); INSERT INTO ledger_bank_operations VALUES ('EUR');");
  assert.equal(dataHasRub(db as never), false);
  db.exec("INSERT INTO ledger_bank_operations VALUES ('RUB');");
  assert.equal(dataHasRub(db as never), true);
});

// Review 2 of the slice: «загрузка раз в сутки» pinned for the Bank of Russia too — runs every hour of a day (hh:20 UTC,
// 00:20–22:20), requests counted per day; the first day fills the five years.
async function hourly(at: { today: string; clock: string }, service: ReturnType<typeof bank>, refresher: { run(): Promise<unknown> }, day: string) {
  const before = service.asked.length;
  at.today = day;
  for (let hour = 0; hour <= 22; hour++) {
    at.clock = `${day}T${String(hour).padStart(2, "0")}:20:00Z`;
    await refresher.run();
  }
  return service.asked.length - before;
}

test("раз в сутки: неделя запусков каждый час (сб 05.12 – пт 11.12) — по одному запросу в день", async () => {
  const db = new DatabaseSync(":memory:");
  const at = { today: "2026-12-04", clock: "2026-12-04T00:20:00Z" };
  const service = bank(() => at.today);
  const { refresher } = stand(db, at, service);
  assert.equal(await hourly(at, service, refresher, "2026-12-04"), 6);
  const perDay: number[] = [];
  for (const day of ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]) perDay.push(await hourly(at, service, refresher, day));
  assert.deepEqual(perDay, [1, 1, 1, 1, 1, 1, 1]);
});

test("раз в сутки: новогодние каникулы 31.12.2025–13.01.2026 — по одному запросу в день, без ошибок", async () => {
  const db = new DatabaseSync(":memory:");
  const at = { today: "2025-12-30", clock: "2025-12-30T00:20:00Z" };
  const service = bank(() => at.today);
  const { refresher } = stand(db, at, service);
  await hourly(at, service, refresher, "2025-12-30");
  const perDay: number[] = [];
  for (let day = "2025-12-31"; day <= "2026-01-13"; day = shift(day, 1)) perDay.push(await hourly(at, service, refresher, day));
  assert.deepEqual(perDay, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(cbrHistoryView(db as never, "2026-01-13").run?.error, null);
  assert.equal(openCbrEurStore(db as never).rate("2026-01-05")?.date, "31.12.2025");
});
