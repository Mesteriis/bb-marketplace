// Small slice 10: the Bank of Russia's euro rates are stored (cbr-store.ts) and filled by a step of their own
// (cbr-eur.ts): a stored day reads after a «restart» with no network; a refusal leaves the day missing, the run says so;
// a day the bank published nothing for keeps the rate in force with the day the bank set it. The network is a stand-in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { cbrEurRefresher, readCbrEurRate } from "../../src/adapters/bb/russia-tax/cbr-eur.ts";
import { openCbrEurStore, verifyCbrEurRows } from "../../src/adapters/bb/russia-tax/cbr-store.ts";

// The Bank of Russia's daily rates of 30.10.2026 (synthetic copy of billing-fx): EUR 89,8167 ₽.
const cbr = readFileSync(new URL("../billing-fx/cbr-2026-10-30.xml", import.meta.url));

function refresher(db: DatabaseSync, days: string[], answer: (url: string) => Response | null, asked: string[] = []) {
  const store = openCbrEurStore(db as never);
  let clock = Date.parse("2026-12-08T10:00:00Z");
  const run = cbrEurRefresher({ store, days: async () => days, now: () => new Date(clock += 1000), pause: async () => undefined, newId: () => `run-${clock}`,
    read: date => readCbrEurRate(() => (async (url: string) => {
      asked.push(String(url));
      const response = answer(String(url));
      if (!response) throw new TypeError("network down");
      return response;
    }) as unknown as typeof fetch, date) });
  return { store, run, asked };
}

test("сохранённый день после «перезагрузки» читается без сети тем же курсом; дважды не запрашивается", async () => {
  const db = new DatabaseSync(":memory:");
  const first = refresher(db, ["2026-10-30"], () => new Response(cbr, { status: 200 }));
  const run = await first.run.run();
  assert.deepEqual([run.received, run.left, run.error], [1, 0, null]);
  // A new store over the same database (the plugin started again), no network at all.
  const again = refresher(db, ["2026-10-30"], () => null);
  assert.deepEqual(again.store.rate("2026-10-30"), { date: "30.10.2026", value: "89.8167", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/10/2026" });
  await again.run.run();
  assert.deepEqual(again.asked, []);
});

test("отказ сети: дня нет, запуск называет ошибку и сколько осталось; три отказа подряд — запуск кончается", async () => {
  const db = new DatabaseSync(":memory:");
  const own = refresher(db, ["2026-02-05", "2026-03-05", "2026-04-05", "2026-05-05"], () => null);
  const run = await own.run.run();
  assert.deepEqual([run.received, run.left, run.error], [0, 4, "ЦБ РФ не дал официальный курс евро на 05.04.2026."]);
  assert.equal(own.asked.length, 3);
  assert.equal(own.store.rate("2026-02-05"), null);
  assert.deepEqual(own.store.status(), { stored: 0, last: { id: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt, received: 0, left: 4,
    error: "ЦБ РФ не дал официальный курс евро на 05.04.2026." } });
});

test("выходной 01.11.2026: хранится курс, действующий в этот день, с днём его установки 30.10.2026", async () => {
  const db = new DatabaseSync(":memory:");
  const own = refresher(db, ["2026-11-01"], () => new Response(cbr, { status: 200 }));
  await own.run.run();
  assert.deepEqual(own.store.rate("2026-11-01"), { date: "30.10.2026", value: "89.8167", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=01/11/2026" });
  assert.deepEqual(own.asked, ["https://www.cbr.ru/scripts/XML_daily.asp?date_req=01/11/2026"]);
  verifyCbrEurRows(db as never);
});

test("курс дня не меняется: повторное сохранение того же дня ничего не переписывает", () => {
  const db = new DatabaseSync(":memory:");
  const store = openCbrEurStore(db as never);
  const rate = { day: "2026-10-30", date: "30.10.2026", value: "89.8167", nominal: 1, source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/10/2026",
    receivedAt: "2026-12-08T10:00:00.000Z" };
  store.keep(rate);
  store.keep({ ...rate, value: "99.0000", receivedAt: "2026-12-09T10:00:00.000Z" });
  assert.equal(store.rate("2026-10-30")?.value, "89.8167");
});
