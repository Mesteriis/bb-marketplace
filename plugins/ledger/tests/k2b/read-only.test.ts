// K2b, check 1, finding 1: a read writes nothing. The tax target and model 100 now read the record books' sources; that
// read must not open the «IRPF» store anew (its opening rewrites old journal entries, a one-time step of the start). With
// a journal entry of the earlier kind in the base (a name the start's redaction would hide), every table is byte-equal
// before and after the reads. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };

const snapshot = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));

test("K2b, проверка 1: чтения цели 130, модели 100, бюджета, обзора и книг ничего не пишут — все таблицы побайтно равны, старая запись журнала не скрыта", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  const db = stand.bb.storage.database() as unknown as Db;
  // An entry of the earlier kind, written after the start: the start's redaction would make its name «Скрыто».
  db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', '2025-01-01T00:00:00.000Z', 'business', 'old-1', 'add', NULL, ?)`)
    .run(JSON.stringify({ kind: "business", id: "old-1", name: "Старая запись 1" }));
  // ECB rate slice: no read asks the network (only the owner's «Предложить курс ЕЦБ» does).
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { asked.push(String(url)); throw new TypeError("no network in reads"); });
  const before = snapshot(db);
  await stand.call("cashflow.view");
  await stand.call("irpf.annual", { year: 2026 });
  await stand.call("budget.month", { month: "2026-12" });
  await stand.call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" });
  await stand.call("books.view", { book: "issued", year: 2026, quarter: null });
  await stand.call("books.check");
  await stand.call("books.reconcile");
  // K2b, stage 2: 303 and its reconciliation read the books too.
  await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  await stand.call("spainTax.reconcile", { year: 2026 });
  // K3a: the periods' view and guard read the same stores and calculations.
  await stand.call("periods.view");
  await stand.call("periods.check");
  // Small slice 10 (review 1, finding 2): the stored Bank of Russia rates are read, never asked nor written by a read.
  await stand.call("russiaTax.year", { year: 2026 });
  await stand.call("russiaTax.rates");
  // ECB rate slice: the owners' rates of invoices are read, the ECB's quotes are not asked for.
  await stand.call("spainTax.saleRates");
  const after = snapshot(db);
  assert.deepEqual(asked, []);
  assert.equal(JSON.parse(after.ledger_registry_journal).find((row: { record_id: string }) => row.record_id === "old-1").after_body,
    JSON.stringify({ kind: "business", id: "old-1", name: "Старая запись 1" }));
  assert.deepEqual(Object.keys(after), Object.keys(before));
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
});
