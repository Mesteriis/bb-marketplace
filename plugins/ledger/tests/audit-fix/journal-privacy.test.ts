// Audit (installed version) № 8: the journals say what changed and who changed it, never the personal values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redactJournals } from "../../src/adapters/bb/registry/journal-privacy.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const family = { marriedOn: "2019-06-15", spouseResident: true, spouseIncomeMinor: "2345600", children: [{ birthYear: 2021 }] };
const secrets = ["2019-06-15", "2345600", "3456700", "2021", "B12345678", "Calle Sintética 7", "ES7921000813610123456789"];
const dump = (db: { prepare(sql: string): { all(): unknown[] } }) => JSON.stringify([
  db.prepare("SELECT * FROM ledger_spain_tax_journal").all(), db.prepare("SELECT * FROM ledger_registry_journal").all()]);

test("после двух сохранений анкеты и создания предпринимателя журналы не содержат дату брака, год ребёнка, доходы, NIF, адрес", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("irpf.saveFamily", family);
  await call("irpf.saveFamily", { ...family, spouseIncomeMinor: "3456700" });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело", taxId: "B12345678", address: "Calle Sintética 7",
    iban: "ES7921000813610123456789" });
  await call("registry.update", { kind: "business", id: "biz", name: "Синтетическое дело", taxId: "B12345678", address: "Calle Sintética 9" });
  const text = dump(bb.storage.database() as never);
  for (const value of secrets) assert.ok(!text.includes(value), value);
  const journal = await call<{ items: { action: string; changedPersonal?: string[]; after: Record<string, unknown> }[] }>("registry.journal", {});
  assert.deepEqual(journal.items.map(row => [row.action, row.changedPersonal ?? []]),
    // The business's name is free text (review 1 of the second queue, finding 10): its addition is listed, its value is not kept.
    [["add", ["name", "taxId", "address", "iban"]], ["update", ["address", "iban"]]]);
  const spain = bb.storage.database().prepare("SELECT action, detail FROM ledger_spain_tax_journal ORDER BY rowid").all()
    .map(row => { const own = row as { action: string; detail: string }; return [own.action, JSON.parse(own.detail)]; });
  assert.deepEqual(spain, [["irpf.saveFamily", { changed: ["marriedOn", "spouseResident", "spouseIncomeMinor", "children"] }],
    ["irpf.saveFamily", { changed: ["spouseIncomeMinor"] }]]);
  // The current questionnaire keeps its values: it is the record, not a journal.
  assert.equal((await call<{ family: typeof family }>("irpf.family")).family.spouseIncomeMinor, "3456700");
});

test("миграция: журналы прежнего формата с личными значениями переписываются без них, имена изменённых полей остаются; повтор ничего не меняет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const db = bb.storage.database();
  // What a16f58ec wrote: the whole questionnaire and the whole registry record.
  db.prepare("INSERT INTO ledger_spain_tax_journal (actor_id, at, action, detail) VALUES ('owner', '2026-12-01T00:00:00.000Z', 'irpf.saveFamily', ?)")
    .run(JSON.stringify(family));
  db.prepare("INSERT INTO ledger_spain_tax_journal (actor_id, at, action, detail) VALUES ('owner', '2026-12-02T00:00:00.000Z', 'irpf.saveFamily', ?)")
    .run(JSON.stringify({ ...family, spouseIncomeMinor: "3456700" }));
  db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', '2026-12-01T00:00:00.000Z', 'business', 'biz', 'add', NULL, ?)`)
    .run(JSON.stringify({ kind: "business", id: "biz", name: "Синтетическое дело", taxId: "B12345678", address: "Calle Sintética 7" }));
  // The start-up migration (registry routes and the «IRPF» store run it).
  const ledger = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare(sql) } as never;
  assert.equal(redactJournals(ledger, "ledger_spain_tax_journal"), 3);
  assert.equal(redactJournals(ledger, "ledger_spain_tax_journal"), 0);
  const text = dump(db as never);
  for (const value of secrets) assert.ok(!text.includes(value), value);
  const rows = db.prepare("SELECT detail FROM ledger_spain_tax_journal ORDER BY rowid").all().map(row => JSON.parse(String((row as { detail: string }).detail)));
  assert.deepEqual(rows, [{ changed: ["marriedOn", "spouseResident", "spouseIncomeMinor", "children"] }, { changed: ["spouseIncomeMinor"] }]);
  const token = await unlock();
  const journal = await rpc("registry.journal", { token }) as { items: { changedPersonal?: string[]; after: Record<string, unknown> }[] };
  assert.deepEqual(journal.items.map(row => [row.after, row.changedPersonal]),
    // No current record to read the name from: the placeholder stays.
    [[{ kind: "business", id: "biz", name: "Скрыто" }, ["name", "taxId", "address"]]]);
});
