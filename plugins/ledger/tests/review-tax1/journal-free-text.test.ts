// Review 1 of the second queue, finding 10: the values of free-text fields (a project's or the business's name, a
// contract's reference, a source, a file name) are not written to the registry journal at all — only that the field
// changed; earlier entries are rewritten once; «История» names the object from the current record.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redactJournals } from "../../src/adapters/bb/registry/journal-privacy.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = any>(method: string, input?: object) => Promise<T>;

test("имя физлица в названии проекта и номере договора: в журнал не попадает; «История» видит текущее название", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("registry.add", { kind: "business", id: "biz", name: "Olga Sinteticheskaya, autónoma" });
  await call("registry.add", { kind: "client", id: "co", businessId: "biz", name: "Zeta Synth SL", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "c3", clientId: "co", reference: "Olga Sinteticheskaya 2026" });
  await call("registry.add", { kind: "project", id: "pr3", clientId: "co", name: "Проект Olga Sinteticheskaya" });
  await call("registry.update", { kind: "project", id: "pr3", clientId: "co", name: "Проект Olga S." });
  const text = JSON.stringify([bb.storage.database().prepare("SELECT * FROM ledger_registry_journal").all(),
    bb.storage.database().prepare("SELECT * FROM ledger_registry_journal_fields").all()]);
  for (const value of ["Olga Sinteticheskaya", "Olga S."]) assert.ok(!text.includes(value), value);
  const journal = await call<{ items: { recordId: string; action: string; changedPersonal?: string[]; after: Record<string, unknown> }[] }>("registry.journal", {});
  assert.deepEqual(journal.items.map(row => [row.recordId, row.action, row.after.name ?? row.after.reference, row.changedPersonal ?? []]), [
    ["biz", "add", "Olga Sinteticheskaya, autónoma", ["name"]], ["co", "add", "Zeta Synth SL", []],
    ["c3", "add", "Olga Sinteticheskaya 2026", ["reference"]], ["pr3", "add", "Проект Olga S.", ["name"]], ["pr3", "update", "Проект Olga S.", ["name"]]]);
});

test("миграция: прежние записи с названием проекта и номером договора переписываются; повтор ничего не меняет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { bb } = await setup(t);
  const db = bb.storage.database();
  const insert = (kind: string, id: string, body: object) => db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', '2026-12-01T00:00:00.000Z', ?, ?, 'add', NULL, ?)`).run(kind, id, JSON.stringify(body));
  insert("project", "pr3", { kind: "project", id: "pr3", clientId: "co", name: "Проект Olga Sinteticheskaya" });
  insert("contract", "c3", { kind: "contract", id: "c3", clientId: "co", reference: "Olga Sinteticheskaya 2026" });
  const ledger = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare(sql) } as never;
  assert.equal(redactJournals(ledger), 2);
  assert.equal(redactJournals(ledger), 0);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM ledger_registry_journal").all()).includes("Olga"));
  assert.deepEqual(db.prepare("SELECT after_body FROM ledger_registry_journal ORDER BY sequence").all().map(row => JSON.parse(String((row as { after_body: string }).after_body))), [
    { kind: "project", id: "pr3", clientId: "co", name: "Скрыто" }, { kind: "contract", id: "c3", clientId: "co", reference: "Скрыто" }]);
});

// Review 2 of the second queue, finding 4 (probe m2): an entry an earlier migration already rewrote keeps its list of
// changed fields; the new one joins it — the fact that the name changed is not lost.
test("миграция: запись, уже переписанная прежней версией, получает «name» к своему списку изменённых полей", async t => {
  const { bb } = await setup(t);
  const db = bb.storage.database();
  db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', '2026-12-01T00:00:00.000Z', 'business', 'biz', 'update', ?, ?)`)
    .run(JSON.stringify({ kind: "business", id: "biz", name: "Olga Sinteticheskaya" }), JSON.stringify({ kind: "business", id: "biz", name: "Olga S., autónoma" }));
  const sequence = Number((db.prepare("SELECT max(sequence) AS n FROM ledger_registry_journal").get() as { n: number }).n);
  db.exec("CREATE TABLE IF NOT EXISTS ledger_registry_journal_fields (sequence INTEGER PRIMARY KEY NOT NULL, fields TEXT NOT NULL CHECK(json_valid(fields))) STRICT");
  db.prepare("INSERT INTO ledger_registry_journal_fields (sequence, fields) VALUES (?, ?)").run(sequence, JSON.stringify(["taxId", "address"]));
  const ledger = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare(sql) } as never;
  assert.equal(redactJournals(ledger), 1);
  assert.equal(redactJournals(ledger), 0);
  assert.deepEqual(JSON.parse(String((db.prepare("SELECT fields FROM ledger_registry_journal_fields WHERE sequence=?").get(sequence) as { fields: string }).fields)),
    ["taxId", "address", "name"]);
});
