// Rates history slice and copies. A copy made by main 0fdf13ba (captured with that version's own code: a USD invoice, the
// ECB's proposal saved as its rate, a Bank of Russia row of small slice 10) restores with all of it — no journal, nothing
// lost; the next run keeps the quotes it brought as they are. A copy with five years of history of both sources restores
// whole, and the next automatic run of the same day asks nothing. Its size and the time to make and restore it are printed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { cbrHistoryTable, cbrHistoryRunsTable } from "../../src/adapters/bb/russia-tax/cbr-history.ts";
import { openCbrEurStore } from "../../src/adapters/bb/russia-tax/cbr-store.ts";
import { ecbHistoryRefresher } from "../../src/adapters/bb/spain-tax/ecb-history.ts";
import { ecbRatesTable, ecbRunsTable, openEcbRates, readEcbAnswer } from "../../src/adapters/bb/spain-tax/ecb-rates.ts";
import { setup } from "../server/fixture.ts";
import { fxStand } from "../fx-income/fixture.ts";

const at0fdf13ba = readFileSync(new URL("./fixtures/snapshot-0fdf13ba.json", import.meta.url));
const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE";
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function ecb(t: TestContext) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    asked.push(String(target));
    const url = new URL(String(target));
    const currency = /\/D\.([A-Z]{3})\.EUR/u.exec(url.pathname)?.[1];
    const rows: string[] = [];
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? ""); day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6) rows.push(`EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},1.1000`);
    }
    return new Response(rows.length ? [head, ...rows].join("\n") : "", { status: 200 });
  });
  return asked;
}

async function empty(t: TestContext) {
  const host = await setup(t);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as any, call: (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any> };
}

test("копия 0fdf13ba восстанавливается: курс счёта, котировки ЕЦБ и курс ЦБ на месте, журналов нет; догон их не меняет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-25T17:00:00Z") });
  const older = decode(at0fdf13ba);
  const target = await empty(t);
  assert.deepEqual([preview(target.db, older)[ecbRatesTable], preview(target.db, older)[ecbRunsTable] ?? 0, preview(target.db, older)[cbrHistoryTable] ?? 0],
    [2, 0, 0]);
  await restore(target.db, older);
  assert.deepEqual((await target.call("spainTax.saleRates")).map((row: any) => [row.rate, row.direction, row.on, row.source]),
    [["1.1172", "units_per_eur", "2026-10-30", "ЕЦБ, справочный курс (cambio oficial, ст. 36 Ley 46/1998)"]]);
  assert.deepEqual(openCbrEurStore(target.db).rate("2026-11-01"), { date: "30.10.2026", value: "89.8167", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=01/11/2026" });
  const asked = ecb(t);
  const view = await target.call("spainTax.refreshEcbRates");
  assert.equal(asked.length, 6);
  assert.deepEqual(view.currencies.map((row: any) => [row.currency, row.from, row.through]), [["USD", "2021-11-25", "2026-11-25"]]);
  // The quotes the copy brought stay as they were (1.1172, not the stand-in's 1.1000).
  assert.deepEqual(openEcbRates(target.db).quotes("USD", "2026-10-29", "2026-10-30"), [{ day: "2026-10-29", value: "1.113" }, { day: "2026-10-30", value: "1.1172" }]);
});

test("копия с историей за 5 лет (5 валют ЕЦБ и ЦБ РФ): размер и время; восстанавливается целиком; в тот же день — 0 запросов", async t => {
  const stand = await fxStand(t, [], "2026-11-25T17:00:00Z");
  await stand.issue("2026-10-30", [{ description: "Development", minor: "360000" }]);
  const asked = ecb(t);
  await stand.call("spainTax.refreshEcbRates");
  assert.equal(asked.length, 6);
  const db = stand.bb.storage.database() as any;
  // Four more currencies' five years and the Bank of Russia's history, as a big profile would have them.
  const rates = openEcbRates(db);
  for (const currency of ["CHF", "GBP", "JPY", "PLN"]) {
    const quotes = rates.quotes("USD", "2021-01-01", "2026-12-31").map(quote => ({ day: quote.day, value: "1.2345" }));
    rates.keep(currency, quotes, `https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A?startPeriod=2021-11-25&endPeriod=2026-11-25`,
      "2026-11-25T17:00:00.000Z");
  }
  for (const quote of rates.quotes("USD", "2021-01-01", "2026-12-31")) {
    db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?)`).run(quote.day, JSON.stringify({ date: quote.day, value: "90.1234", nominal: 1,
      source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2026&date_req2=25/11/2026&VAL_NM_RQ=R01239", receivedAt: "2026-11-25T17:00:00.000Z" }));
  }
  db.prepare(`INSERT INTO ${cbrHistoryRunsTable} (id, body) VALUES ('cbr-1', ?)`).run(JSON.stringify({ id: "cbr-1", trigger: "auto", day: "2026-11-25",
    until: "2026-11-25", startedAt: "2026-11-25T17:00:00.000Z", finishedAt: "2026-11-25T17:00:05.000Z", received: 1305, left: 0, error: null,
    coverage: { from: "2021-11-25", through: "2026-11-25" } }));
  // 25.11.2021 (Thu) … 25.11.2026 (Wed): 1 305 working days (counted apart from the code); five currencies.
  assert.equal(db.prepare(`SELECT count(*) AS n FROM ${ecbRatesTable}`).get().n, 5 * 1305);
  const started = performance.now();
  const bytes = capture(db, "2026-11-25T18:00:00.000Z", 64 * 1024 * 1024);
  const captured = performance.now() - started;
  const target = await empty(t);
  const restoring = performance.now();
  await restore(target.db, decode(bytes));
  const restored = performance.now() - restoring;
  console.log(`history copy: ${bytes.byteLength} bytes, capture ${Math.round(captured)} ms, restore ${Math.round(restored)} ms`);
  // Well under the copy's limit of 64 MiB: the five years of five currencies and the rouble take under 3 MiB.
  assert.ok(bytes.byteLength < 3 * 1024 * 1024, String(bytes.byteLength));
  assert.deepEqual([target.db.prepare(`SELECT count(*) AS n FROM ${ecbRatesTable}`).get().n, target.db.prepare(`SELECT count(*) AS n FROM ${cbrHistoryTable}`).get().n,
    target.db.prepare(`SELECT count(*) AS n FROM ${ecbRunsTable}`).get().n], [6525, 1305, 1]);
  assert.deepEqual(openCbrEurStore(target.db).rate("2026-11-22"), { date: "20.11.2026", value: "90.1234", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2026&date_req2=25/11/2026&VAL_NM_RQ=R01239" });
  // The same day after the restore: the history is loaded — the automatic run asks nothing.
  const after: string[] = [];
  const refresher = ecbHistoryRefresher({ db: target.db, currencies: () => ["USD"], today: () => "2026-11-25", now: () => new Date("2026-11-25T19:00:00Z"),
    read: url => readEcbAnswer(() => (async (requested: string) => { after.push(requested); return new Response(""); }) as unknown as typeof fetch, { url }),
    pause: async () => undefined, newId: () => "run-after", transaction: run => run() });
  assert.equal(await refresher.run(), null);
  assert.deepEqual(after, []);
});
