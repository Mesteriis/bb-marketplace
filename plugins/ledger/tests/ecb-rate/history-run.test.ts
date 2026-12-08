// Rates history slice: the step that keeps the ECB's official reference rates (ecb-history.ts) — one load a day, catching
// up every missing day, a failed run is not a load, a restart after the day's load asks nothing. The ECB is a stand-in that
// answers as the real service does: working days only (no weekends, no TARGET holidays), nothing after the last day
// published, the CSV of data-api.ecb.europa.eu; on request — 503, no answer, an empty body. Days and counts below are
// counted by hand from the calendar (08.12.2026 is a Tuesday, 05–06.12 a weekend, 28–29.11 a weekend).
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ecbHistoryRefresher, ecbHistoryView, ecbPublished, historyCurrencies, type EcbAnswer } from "../../src/adapters/bb/spain-tax/ecb-history.ts";
import { ecbRatesDdl, ecbRunsDdl, openEcbRates, openEcbRuns, readEcbAnswer } from "../../src/adapters/bb/spain-tax/ecb-rates.ts";

// The real header (coordinator's request of 08.12.2026).
const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
// TARGET closing days: 2025 — 1.1, Good Friday 18.04, Easter Monday 21.04, 1.5, 25–26.12.
const holidays = new Set(["2025-01-01", "2025-04-18", "2025-04-21", "2025-05-01", "2025-12-25", "2025-12-26", "2026-12-25", "2026-12-26", "2027-01-01"]);
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** The stand-in's quote: 1.<month><day> — 07.12 is 1.1207. */
const real: Record<string, string> = { "2025-01-02": "1.0321", "2025-12-31": "1.175" };
const value = (day: string) => real[day] ?? `1.${day.slice(5, 7)}${day.slice(8, 10)}`;

/** The ECB stand-in: `published` is the last day out; `fail` answers the next requests instead (503, a dead network). */
function ecb(published: () => string) {
  const asked: string[] = [];
  const fail: ("503" | "down" | "empty" | "404")[] = [];
  /** Years whose every request is answered 200 with an empty body (review 1: a broken answer, not a holiday). */
  const blank = new Set<string>();
  const read = async (url: string): Promise<EcbAnswer> => readEcbAnswer(() => (async (target: string) => {
    asked.push(target);
    const next = fail.shift();
    if (next === "down") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (next === "503") return new Response("Service Unavailable", { status: 503 });
    if (next === "empty") return new Response("", { status: 200 });
    if (next === "404") return new Response("No results found.", { status: 404 });
    const parsed = new URL(target);
    const currency = /\/D\.([A-Z]{3})\.EUR\.SP00\.A$/u.exec(parsed.pathname)?.[1] ?? "";
    const from = parsed.searchParams.get("startPeriod") ?? "";
    const until = parsed.searchParams.get("endPeriod") ?? "";
    if (blank.has(from.slice(0, 4))) return new Response("", { status: 200, headers: { "content-type": "text/csv" } });
    const rows: string[] = [];
    for (let day = from; day <= until && day <= published(); day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday === 0 || weekday === 6 || holidays.has(day)) continue;
      rows.push(`EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${value(day)},A,F,,,P1D,,A,`);
    }
    // The real service answers a range without working days (07–08.11.2026) with HTTP 200, text/csv and 0 bytes.
    return new Response(rows.length ? [head, ...rows].join("\r\n") + "\r\n" : "", { status: 200, headers: { "content-type": "text/csv" } });
  }) as unknown as typeof fetch, { url });
  return { asked, fail, blank, read };
}

function stand(db: DatabaseSync, at: { today: string; clock: string }, service: ReturnType<typeof ecb>, currencies = ["USD"]) {
  db.exec(ecbRatesDdl);
  db.exec(ecbRunsDdl);
  let id = 0;
  const pauses: number[] = [];
  const refresher = ecbHistoryRefresher({ db: db as never, currencies: () => currencies, read: service.read, today: () => at.today,
    now: () => new Date(at.clock), pause: async ms => { pauses.push(ms); }, newId: () => `run-${++id}-${at.clock}`, transaction: run => run() });
  return { refresher, pauses };
}

/** The history as loaded up to `through`: the journal says so (a copy restored from such a profile). */
function loadedThrough(db: DatabaseSync, through: string, from = "2021-12-08") {
  db.exec(ecbRatesDdl);
  db.exec(ecbRunsDdl);
  openEcbRuns(db as never).record({ id: "seed", trigger: "auto", day: through, until: through, startedAt: `${through}T16:20:00.000Z`,
    finishedAt: `${through}T16:20:01.000Z`, received: 1, left: 0, error: null, coverage: { USD: { from, through } } });
  // The quotes of the loaded span (working days, as the stand-in publishes them), marked as seeded.
  const quotes: { day: string; value: string }[] = [];
  for (let day = from; day <= through; day = shift(day, 1)) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !holidays.has(day)) quotes.push({ day, value: value(day) });
  }
  openEcbRates(db as never).keep("USD", quotes, url(from, through), seededAt);
}
const seededAt = "2000-01-01T00:00:00.000Z";
/** The quotes received in the test (not seeded). */
const days = (db: DatabaseSync) => db.prepare("SELECT day, json_extract(body, '$.value') AS value FROM ledger_ecb_rates WHERE json_extract(body, '$.receivedAt')<>? ORDER BY day")
  .all(seededAt).map(row => `${row.day} ${row.value}`);
const url = (from: string, until: string) => `https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=${from}&endPeriod=${until}`;

test("публикация: с 17:00 по Франкфурту в день Ledger; утро — ещё нет; следующий день — уже да", () => {
  assert.equal(ecbPublished(new Date("2026-12-08T15:59:00Z"), "2026-12-08"), false); // 16:59 CET
  assert.equal(ecbPublished(new Date("2026-12-08T16:00:00Z"), "2026-12-08"), true); // 17:00 CET
  assert.equal(ecbPublished(new Date("2026-07-08T15:00:00Z"), "2026-07-08"), true); // 17:00 CEST
  assert.equal(ecbPublished(new Date("2026-07-08T14:59:00Z"), "2026-07-08"), false);
  assert.equal(ecbPublished(new Date("2026-12-09T00:30:00Z"), "2026-12-08"), true);
});

test("позавчера загружен, вчера загрузки не было → сегодня получены вчера и сегодня, одним запросом", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-06");
  const service = ecb(() => "2026-12-08");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service);
  const run = await refresher.run();
  assert.deepEqual(service.asked, [url("2026-12-07", "2026-12-08")]);
  assert.deepEqual(days(db), ["2026-12-07 1.1207", "2026-12-08 1.1208"]);
  assert.deepEqual([run?.received, run?.left, run?.error, run?.until, run?.coverage], [2, 0, null, "2026-12-08",
    { USD: { from: "2021-12-08", through: "2026-12-08" } }]);
  assert.equal(refresher.loaded("2026-12-08"), true);
});

test("пропуск через выходные: последний загруженный — четверг, сегодня понедельник → пятница и понедельник", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-03", "2021-12-07");
  const service = ecb(() => "2026-12-07");
  const { refresher } = stand(db, { today: "2026-12-07", clock: "2026-12-07T17:20:00Z" }, service);
  const run = await refresher.run();
  assert.deepEqual(service.asked, [url("2026-12-04", "2026-12-07")]);
  assert.deepEqual(days(db), ["2026-12-04 1.1204", "2026-12-07 1.1207"]);
  assert.deepEqual([run?.received, run?.coverage.USD], [2, { from: "2021-12-07", through: "2026-12-07" }]);
});

test("пропуск в 10 дней (28.11–07.12 без загрузки): одним запросом, 7 рабочих дней", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-11-27");
  const service = ecb(() => "2026-12-08");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service);
  const run = await refresher.run();
  assert.deepEqual(service.asked, [url("2026-11-28", "2026-12-08")]);
  assert.deepEqual(days(db), ["2026-11-30 1.1130", "2026-12-01 1.1201", "2026-12-02 1.1202", "2026-12-03 1.1203", "2026-12-04 1.1204",
    "2026-12-07 1.1207", "2026-12-08 1.1208"]);
  assert.equal(run?.received, 7);
});

test("удачная загрузка сегодня и перезагрузка плагина — 0 запросов; и почасовой запуск — тоже 0", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-06");
  const at = { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" };
  const service = ecb(() => "2026-12-08");
  await stand(db, at, service).refresher.run();
  assert.equal(service.asked.length, 1);
  // The plugin started again (a new refresher over the same database), then the schedule an hour later.
  const after = ecb(() => "2026-12-08");
  const again = stand(db, { today: "2026-12-08", clock: "2026-12-08T17:20:00Z" }, after).refresher;
  assert.equal(await again.run(), null);
  assert.equal(await again.run("auto"), null);
  assert.deepEqual(after.asked, []);
  assert.equal(openEcbRuns(db as never).all().length, 2);
});

test("отказ сети утром и удача вечером: день загружен один раз; потом тишина до завтра", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-06");
  const at = { today: "2026-12-08", clock: "2026-12-08T09:00:00Z" };
  const service = ecb(() => "2026-12-08");
  const { refresher, pauses } = stand(db, at, service);
  // Morning (10:00 CET): today is not out yet — only yesterday is asked; three tries with a pause, then the error.
  service.fail.push("down", "down", "down");
  const morning = await refresher.run();
  assert.deepEqual(service.asked, [url("2026-12-07", "2026-12-07"), url("2026-12-07", "2026-12-07"), url("2026-12-07", "2026-12-07")]);
  assert.deepEqual(pauses, [5000, 5000]);
  assert.deepEqual([morning?.received, morning?.left, morning?.error, morning?.until], [0, 1,
    "USD 07.12.2026–07.12.2026: ЕЦБ не ответил: курс не получен, введите его вручную.", "2026-12-07"]);
  assert.equal(refresher.loaded("2026-12-08"), false);
  assert.deepEqual(days(db), []);
  // Evening (19:20 CET): the hourly run takes both days.
  at.clock = "2026-12-08T18:20:00Z";
  const evening = await refresher.run();
  assert.deepEqual(service.asked.slice(3), [url("2026-12-07", "2026-12-08")]);
  assert.deepEqual([evening?.received, evening?.error], [2, null]);
  at.clock = "2026-12-08T19:20:00Z";
  assert.equal(await refresher.run(), null);
  assert.equal(service.asked.length, 4);
  assert.deepEqual(days(db), ["2026-12-07 1.1207", "2026-12-08 1.1208"]);
});

test("503 дважды, затем ответ: три запроса, курс получен; 503 трижды — ошибка, охват прежний", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-06");
  const service = ecb(() => "2026-12-08");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service);
  service.fail.push("503", "503");
  assert.deepEqual([(await refresher.run("button"))?.received, service.asked.length], [2, 3]);
  const other = new DatabaseSync(":memory:");
  loadedThrough(other, "2026-12-06");
  const down = ecb(() => "2026-12-08");
  const failing = stand(other, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, down).refresher;
  down.fail.push("503", "503", "503");
  const run = await failing.run();
  assert.deepEqual([run?.error, run?.left, run?.coverage.USD.through, down.asked.length],
    ["USD 07.12.2026–08.12.2026: ЕЦБ ответил кодом 503: курс не получен.", 2, "2026-12-06", 3]);
});

test("первый запуск: пять лет по календарным годам, вперёд; до публикации — по вчерашний день", async () => {
  const db = new DatabaseSync(":memory:");
  const service = ecb(() => "2026-12-07");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T09:00:00Z" }, service);
  const run = await refresher.run();
  assert.deepEqual(service.asked, [url("2021-12-08", "2021-12-31"), url("2022-01-01", "2022-12-31"), url("2023-01-01", "2023-12-31"),
    url("2024-01-01", "2024-12-31"), url("2025-01-01", "2025-12-31"), url("2026-01-01", "2026-12-07")]);
  assert.deepEqual([run?.error, run?.left, run?.coverage.USD], [null, 0, { from: "2021-12-08", through: "2026-12-07" }]);
  // 2021-12-08 (Wed) … 2021-12-31 (Fri) without 25.12 — a Saturday that year — is 18 working days.
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_ecb_rates WHERE day < '2022-01-01'").get()?.n, 18);
  assert.equal(refresher.loaded("2026-12-08"), false);
});

test("пустой ответ (выходной) — ничего не сохранено, охват идёт дальше; ответ с днём вне запроса — отказ, ничего не сохранено", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-04", "2021-12-06");
  const service = ecb(() => "2026-12-06");
  const { refresher } = stand(db, { today: "2026-12-06", clock: "2026-12-06T17:20:00Z" }, service);
  service.fail.push("empty");
  const run = await refresher.run();
  assert.deepEqual([run?.received, run?.error, run?.coverage.USD.through], [0, null, "2026-12-04"]);
  assert.equal(refresher.loaded("2026-12-06"), true);
  // Sunday has no quote and never will: the day is loaded all the same — the next hour and a restart ask nothing.
  assert.equal(await refresher.run(), null);
  assert.equal(service.asked.length, 1);
  const other = new DatabaseSync(":memory:");
  loadedThrough(other, "2026-12-06");
  const wrong = stand(other, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, {
    asked: [], fail: [], blank: new Set<string>(), read: async () => ({ text: `${head}\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-09,1.1209\n` }) }).refresher;
  const refused = await wrong.run();
  assert.deepEqual([refused?.received, refused?.error], [0, "USD 07.12.2026–08.12.2026: В ответе ЕЦБ день 09.12.2026 вне запрошенных 07.12.2026–08.12.2026."]);
  assert.deepEqual(days(other), []);
});

test("валюты истории: из счетов, остатков, выписок, расчётов, счетов клиентов и расходов — без EUR, RUB и не ISO", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE ledger_owner_accounts (id TEXT, body TEXT);
    CREATE TABLE ledger_account_balances (currency TEXT);
    CREATE TABLE ledger_bank_operations (currency TEXT);
    CREATE TABLE ledger_registry_records (kind TEXT, body TEXT);
    CREATE TABLE ledger_invoices (body TEXT);
    CREATE TABLE ledger_expenses (details TEXT);`);
  db.prepare("INSERT INTO ledger_owner_accounts VALUES ('a', ?)").run(JSON.stringify({ currencies: ["EUR", "GBP"] }));
  db.prepare("INSERT INTO ledger_account_balances VALUES ('CHF')").run();
  db.prepare("INSERT INTO ledger_bank_operations VALUES ('RUB')").run();
  db.prepare("INSERT INTO ledger_registry_records VALUES ('settlement', ?), ('client', ?)").run(JSON.stringify({ currency: "USD" }), JSON.stringify({ currency: "JPY" }));
  db.prepare("INSERT INTO ledger_invoices VALUES (?)").run(JSON.stringify({ fields: { currency: "PLN" } }));
  db.prepare("INSERT INTO ledger_expenses VALUES (?), (?)").run(JSON.stringify({ currency: "GEL" }), JSON.stringify({ currency: "usdt" }));
  assert.deepEqual(historyCurrencies(db as never), ["CHF", "GBP", "GEL", "PLN", "USD"]);
  assert.deepEqual(historyCurrencies(new DatabaseSync(":memory:") as never), []);
});

test("год 2025 одним запросом, как у настоящего ЕЦБ: 255 рабочих дней, 02.01 — 1.0321, 31.12 — 1.175", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2024-12-31", "2021-01-01");
  const service = ecb(() => "2025-12-31");
  const run = await stand(db, { today: "2026-01-01", clock: "2026-01-01T09:00:00Z" }, service).refresher.run();
  assert.deepEqual(service.asked, [url("2025-01-01", "2025-12-31")]);
  assert.deepEqual([run?.received, run?.error, run?.coverage.USD], [255, null, { from: "2021-01-01", through: "2025-12-31" }]);
  const all = days(db);
  assert.deepEqual([all.length, all[0], all.at(-1)], [255, "2025-01-02 1.0321", "2025-12-31 1.175"]);
});

test("выходные 07–08.11.2026: ответ 200 с пустым телом — «курсов нет», день загружен; в понедельник догон не застревает", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-11-06", "2021-11-08");
  const at = { today: "2026-11-08", clock: "2026-11-08T17:20:00Z" };
  const service = ecb(() => "2026-11-09");
  const { refresher } = stand(db, at, service);
  const sunday = await refresher.run();
  // Saturday and Sunday reach yesterday and today: not covered for good — Monday asks them again with itself (review 1).
  assert.deepEqual([sunday?.received, sunday?.error, sunday?.coverage.USD.through], [0, null, "2026-11-06"]);
  assert.equal(await refresher.run(), null);
  Object.assign(at, { today: "2026-11-09", clock: "2026-11-09T17:20:00Z" });
  const monday = await refresher.run();
  assert.deepEqual(service.asked, [url("2026-11-07", "2026-11-08"), url("2026-11-07", "2026-11-09")]);
  assert.deepEqual([monday?.received, monday?.coverage.USD.through, days(db)], [1, "2026-11-09", ["2026-11-09 1.1109"]]);
});

// Review 1 of the slice.
test("находка 1: пустой ответ на весь 2024 год — ошибка, год не охвачен, день не загружен; следующий запуск догружает 2024–2026", async () => {
  const db = new DatabaseSync(":memory:");
  const service = ecb(() => "2026-12-08");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service);
  service.blank.add("2024");
  const run = await refresher.run();
  // 2024 (366 days) + 2025 (365) + 01.01–08.12.2026 (342) are left: USD stops at its broken year.
  assert.deepEqual([run?.error, run?.left, run?.coverage.USD], ["USD 01.01.2024–31.12.2024: ЕЦБ не дал курсы за 01.01.2024–31.12.2024: на рабочие дни ответ пуст.",
    1073, { from: "2021-12-08", through: "2023-12-31" }]);
  assert.equal(service.asked.length, 4);
  assert.equal(refresher.loaded("2026-12-08"), false);
  service.blank.clear();
  const again = await refresher.run();
  assert.deepEqual([again?.error, again?.coverage.USD, service.asked.slice(4)], [null, { from: "2021-12-08", through: "2026-12-08" },
    [url("2024-01-01", "2024-12-31"), url("2025-01-01", "2025-12-31"), url("2026-01-01", "2026-12-08")]]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_ecb_rates WHERE day LIKE '2024-%'").get()?.n, 262);
});

test("находка 2: ответ 404 — ошибка запроса, не «курсов нет»", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-06");
  const service = ecb(() => "2026-12-08");
  service.fail.push("404");
  const run = await stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service).refresher.run();
  assert.deepEqual([run?.error, run?.coverage.USD.through, service.asked.length],
    ["USD 07.12.2026–08.12.2026: ЕЦБ ответил кодом 404: курс не получен.", "2026-12-06", 1]);
});

test("находка 3: ошибка одной валюты не останавливает другие; у каждой своя ошибка в журнале и на экране", async () => {
  const db = new DatabaseSync(":memory:");
  const service = ecb(() => "2026-12-08");
  const { refresher } = stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service, ["USD", "GBP"]);
  service.fail.push("503", "503", "503");
  const run = await refresher.run();
  assert.deepEqual([run?.failed, run?.coverage.GBP, run?.coverage.USD], [{ USD: "08.12.2021–31.12.2021: ЕЦБ ответил кодом 503: курс не получен." },
    { from: "2021-12-08", through: "2026-12-08" }, undefined]);
  assert.equal(service.asked.length, 9);
  const view = ecbHistoryView(db as never, ["GBP", "USD"], "2026-12-08");
  assert.deepEqual(view.currencies.map(row => [row.currency, row.error]), [["GBP", null], ["USD", "08.12.2021–31.12.2021: ЕЦБ ответил кодом 503: курс не получен."]]);
});

test("находка 1: разрыв в уже загруженной истории (нет 2024) виден на экране и запрашивается снова", async () => {
  const db = new DatabaseSync(":memory:");
  loadedThrough(db, "2026-12-07");
  db.prepare("DELETE FROM ledger_ecb_rates WHERE day LIKE '2024-%'").run();
  // 29.12.2023 is a Friday, 01.01.2025 a TARGET holiday: the gap runs 30.12.2023–01.01.2025.
  assert.deepEqual(ecbHistoryView(db as never, ["USD"], "2026-12-08").currencies[0].gaps, [{ from: "2023-12-30", until: "2025-01-01" }]);
  const service = ecb(() => "2026-12-08");
  const run = await stand(db, { today: "2026-12-08", clock: "2026-12-08T16:20:00Z" }, service).refresher.run();
  assert.deepEqual(service.asked, [url("2023-12-30", "2023-12-31"), url("2024-01-01", "2024-12-31"), url("2025-01-01", "2025-01-01"), url("2026-12-08", "2026-12-08")]);
  assert.deepEqual([run?.error, run?.received], [null, 263]);
  assert.deepEqual(ecbHistoryView(db as never, ["USD"], "2026-12-08").currencies[0].gaps, []);
});
