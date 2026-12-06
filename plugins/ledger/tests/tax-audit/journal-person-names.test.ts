// The owner's word (06.12.2026): the name of a client who is a person and the holder of an account are personal fields —
// the journals keep that they changed, never the values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redactJournals } from "../../src/adapters/bb/registry/journal-privacy.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const account = { bank: "Revolut", holder: "Pedro Sintético Ruiz", country: "LT", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" } };
const dump = (db: { prepare(sql: string): { all(): unknown[] } }) => JSON.stringify([
  db.prepare("SELECT * FROM ledger_registry_journal").all(), db.prepare("SELECT * FROM ledger_owner_account_journal").all()]);

test("клиент-физлицо и клиент без типа: имя скрыто в журнале; имя компании остаётся; держатель счёта — тоже скрыт", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "p1", businessId: "biz", name: "María Sintética López", country: "ES", taxKind: "es_individual" });
  await call("registry.update", { kind: "client", id: "p1", businessId: "biz", name: "María Sintética Gómez", country: "ES", taxKind: "es_individual" });
  await call("registry.add", { kind: "client", id: "p2", businessId: "biz", name: "Juan Desconocido" });
  await call("registry.add", { kind: "client", id: "co", businessId: "biz", name: "Síntesis Software SL", country: "ES", taxKind: "es_business" });
  const created = await call<{ id: string }>("accounts.create", account);
  await call("accounts.update", { ...account, id: created.id, holder: "Pedro Sintético Díaz" });
  await call("accounts.update", { ...account, id: created.id, holder: "Pedro Sintético Díaz", bank: "Revolut Bank" });
  const text = dump(bb.storage.database() as never);
  for (const value of ["María Sintética", "Juan Desconocido", "Pedro Sintético"]) assert.ok(!text.includes(value), value);
  assert.ok(text.includes("Síntesis Software SL"));
  const journal = await call<{ items: { recordId: string; action: string; changedPersonal?: string[]; after: { name?: string } }[] }>("registry.journal", {});
  assert.deepEqual(journal.items.filter(row => row.recordId !== "biz").map(row => [row.recordId, row.action, row.after.name, row.changedPersonal ?? []]), [
    ["p1", "add", "Скрыто", ["name"]], ["p1", "update", "Скрыто", ["name"]], ["p2", "add", "Скрыто", ["name"]], ["co", "add", "Síntesis Software SL", []]]);
  const views = bb.storage.database().prepare("SELECT action, view FROM ledger_owner_account_journal ORDER BY sequence").all()
    .map(row => { const own = row as { action: string; view: string }; const view = JSON.parse(own.view); return [own.action, "holder" in view, view.changed ?? []]; });
  assert.deepEqual(views, [["create", false, ["holder"]], ["update", false, ["holder"]], ["update", false, []]]);
  // The record keeps its values: it is the record, not a journal.
  assert.equal((await call<{ account: { holder?: string } }>("accounts.get", { id: created.id })).account.holder, "Pedro Sintético Díaz");
});

test("миграция: прежние записи журналов с именем физлица и держателем переписываются; повтор ничего не меняет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { bb } = await setup(t);
  const db = bb.storage.database();
  db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', '2026-12-01T00:00:00.000Z', 'client', 'p1', 'add', NULL, ?)`)
    .run(JSON.stringify({ kind: "client", id: "p1", businessId: "biz", name: "María Sintética López", taxKind: "eu_individual" }));
  db.prepare(`INSERT INTO ledger_owner_account_journal (actor_id, at, account, action, view) VALUES ('owner', '2026-12-01T00:00:00.000Z', 'acct-1', 'create', ?)`)
    .run(JSON.stringify({ id: "acct-1", bank: "Revolut", holder: "Pedro Sintético Ruiz" }));
  db.prepare(`INSERT INTO ledger_owner_account_journal (actor_id, at, account, action, view) VALUES ('owner', '2026-12-02T00:00:00.000Z', 'acct-1', 'update', ?)`)
    .run(JSON.stringify({ id: "acct-1", bank: "Revolut Bank", holder: "Pedro Sintético Ruiz" }));
  const ledger = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare(sql) } as never;
  assert.equal(redactJournals(ledger), 3);
  assert.equal(redactJournals(ledger), 0);
  const text = dump(db as never);
  for (const value of ["María Sintética", "Pedro Sintético"]) assert.ok(!text.includes(value), value);
  assert.deepEqual(db.prepare("SELECT view FROM ledger_owner_account_journal ORDER BY sequence").all().map(row => JSON.parse(String((row as { view: string }).view))),
    [{ id: "acct-1", bank: "Revolut", changed: ["holder"] }, { id: "acct-1", bank: "Revolut Bank", changed: [] }]);
});
