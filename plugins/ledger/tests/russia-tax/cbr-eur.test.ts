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
  const run = cbrEurRefresher({ store, days: async () => days, today: () => "2026-12-08", now: () => new Date(clock += 1000), pause: async () => undefined, newId: () => `run-${clock}`,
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

// Review 1 of small slice 10, finding 1, and the real bank's answers (08.12.2026): a day after today is never asked nor
// kept (by the answer's date it cannot be told from a weekend); today's rate is kept only under today's date; an answer
// dated after the day asked is refused.
import { cbrBank, cbrXml } from "./cbr-bank.ts";

function day(db: DatabaseSync, days: string[], today: string, answer: (url: string) => Response | null, asked: string[] = []) {
  const store = openCbrEurStore(db as never);
  let clock = Date.parse(`${today}T10:00:00Z`);
  const run = cbrEurRefresher({ store, days: async () => days, today: () => today, now: () => new Date(clock += 1000), pause: async () => undefined,
    newId: () => `run-${clock}`, read: date => readCbrEurRate(() => (async (url: string) => {
      asked.push(String(url));
      const response = answer(String(url));
      if (!response) throw new TypeError("network down");
      return response;
    }) as unknown as typeof fetch, date) });
  return { store, run, asked };
}
const bank = cbrBank(["05.12.2026", "08.12.2026", "09.12.2026"]);

test("настоящий ЦБ 08.12.2026: 20.12 (будущий) не запрашивается и не хранится; 08.12 — курс 08.12; 06.12 (воскресенье) — курс 05.12", async () => {
  const db = new DatabaseSync(":memory:");
  const own = day(db, ["2026-12-06", "2026-12-08", "2026-12-20"], "2026-12-08", bank);
  const run = await own.run.run();
  // Was: 20.12 asked and the answer of 09.12 kept as its rate for good.
  assert.deepEqual(own.asked, ["https://www.cbr.ru/scripts/XML_daily.asp?date_req=06/12/2026", "https://www.cbr.ru/scripts/XML_daily.asp?date_req=08/12/2026"]);
  assert.deepEqual([run.received, run.left, run.error], [2, 0, null]);
  assert.deepEqual([own.store.rate("2026-12-06")?.date, own.store.rate("2026-12-08")?.date, own.store.rate("2026-12-20")], ["05.12.2026", "08.12.2026", null]);
  // 21.12: the day has come — asked and kept with its own date.
  const later = day(db, ["2026-12-20"], "2026-12-21", cbrBank(["18.12.2026", "19.12.2026", "21.12.2026"]));
  await later.run.run();
  assert.equal(later.store.rate("2026-12-20")?.date, "19.12.2026");
});

test("ответ с датой позже запрошенного дня — отказ, ничего не записано", async () => {
  const db = new DatabaseSync(":memory:");
  const own = day(db, ["2026-03-05"], "2026-12-08", () => new Response(cbrXml("09.12.2026"), { status: 200 }));
  const run = await own.run.run();
  assert.deepEqual([run.received, run.left, run.error, own.store.rate("2026-03-05")], [0, 1, "ЦБ РФ не дал официальный курс евро на 05.03.2026.", null]);
});

test("сегодня ЦБ отвечает вчерашним курсом не в выходной (не опубликован) — день не хранится до завтра, без ошибки", async () => {
  const db = new DatabaseSync(":memory:");
  const own = day(db, ["2026-12-08"], "2026-12-08", () => new Response(cbrXml("07.12.2026"), { status: 200 }));
  const run = await own.run.run();
  assert.deepEqual([run.received, run.left, run.error, own.store.rate("2026-12-08")], [0, 1, null, null]);
  const next = day(db, ["2026-12-08"], "2026-12-09", bank);
  await next.run.run();
  assert.equal(next.store.rate("2026-12-08")?.date, "08.12.2026");
});
