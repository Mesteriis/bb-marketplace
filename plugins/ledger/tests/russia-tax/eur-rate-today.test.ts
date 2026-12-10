// «Обзор» A2: the Bank of Russia's euro rate the summary of «Все» converts roubles with — the last one set on today or
// before that the history holds. A read: no network, no write, no table created. Synthetic rates only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cbrHistoryDdl, cbrHistoryRunsTable, cbrHistoryTable } from "../../src/adapters/bb/russia-tax/cbr-history.ts";
import { setup } from "../server/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown }; exec(sql: string): void };
const snapshot = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));

async function open(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T09:00:00Z") });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    asked.push(String(target));
    return new Response("", { status: 500 });
  });
  const host = await setup(t);
  const token = await host.unlock();
  const db = host.bb.storage.database() as unknown as Db;
  return { asked, db, read: () => host.rpc("russiaTax.eurRateToday", { token }) as Promise<unknown> };
}

function keep(db: Db, rates: [day: string, value: string, nominal: number][], coverage: { from: string; through: string }) {
  db.exec(cbrHistoryDdl);
  for (const [date, value, nominal] of rates) db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?)`).run(date, JSON.stringify({ date, value, nominal,
    source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2026&date_req2=31/12/2026&VAL_NM_RQ=R01239", receivedAt: "2026-12-09T08:00:00.000Z" }));
  db.prepare(`INSERT INTO ${cbrHistoryRunsTable} (id, body) VALUES ('run', ?)`).run(JSON.stringify({ id: "run", trigger: "auto", day: coverage.through,
    until: coverage.through, startedAt: "2026-12-09T08:00:00.000Z", finishedAt: "2026-12-09T08:00:05.000Z", received: rates.length, left: 0, error: null, coverage }));
}

// The set of tables and their rows is the same after the read: nothing is created or written.
test("курс на сегодня: без истории курса нет, чтение ничего не создаёт и не ходит в сеть", async t => {
  const { asked, db, read } = await open(t);
  const before = snapshot(db);
  assert.deepEqual(await read(), { today: "2026-12-10", rate: null });
  assert.deepEqual(snapshot(db), before);
  assert.deepEqual(asked, []);
});

test("курс на сегодня: последний установленный не позже сегодня, с днём установки; история вчерашняя — курс вчерашний", async t => {
  const { asked, db, read } = await open(t);
  keep(db, [["2026-12-05", "90.1111", 1], ["2026-12-09", "91.2345", 1]], { from: "2021-12-09", through: "2026-12-09" });
  const before = snapshot(db);
  assert.deepEqual(await read(), { today: "2026-12-10", rate: { setOn: "2026-12-09", value: "91.2345", nominal: 1 } });
  assert.deepEqual(snapshot(db), before);
  assert.deepEqual(asked, []);
});

test("курс на сегодня: курс, установленный после сегодняшнего дня, не берётся; номинал сохраняется", async t => {
  const { db, read } = await open(t);
  keep(db, [["2026-12-08", "912.3450", 10], ["2026-12-11", "95.0000", 1]], { from: "2021-12-09", through: "2026-12-11" });
  assert.deepEqual(await read(), { today: "2026-12-10", rate: { setOn: "2026-12-08", value: "912.3450", nominal: 10 } });
});

test("курс на сегодня: старше самого длинного перерыва банка (14 дней) — курса нет", async t => {
  const { db, read } = await open(t);
  // 26.11 is fourteen days before 10.12 and still counts; 25.11 is fifteen and does not.
  keep(db, [["2026-11-25", "90.0000", 1]], { from: "2021-11-25", through: "2026-11-25" });
  assert.deepEqual(await read(), { today: "2026-12-10", rate: null });
  db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?)`).run("2026-11-26", JSON.stringify({ date: "2026-11-26", value: "90.5000", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2026&date_req2=31/12/2026&VAL_NM_RQ=R01239", receivedAt: "2026-12-09T08:00:00.000Z" }));
  assert.deepEqual(await read(), { today: "2026-12-10", rate: { setOn: "2026-11-26", value: "90.5000", nominal: 1 } });
});

test("курс на сегодня: день установки раньше охваченного историей отрезка — курса нет", async t => {
  const { db, read } = await open(t);
  keep(db, [["2026-12-01", "90.0000", 1]], { from: "2026-12-05", through: "2026-12-09" });
  assert.deepEqual(await read(), { today: "2026-12-10", rate: null });
});
