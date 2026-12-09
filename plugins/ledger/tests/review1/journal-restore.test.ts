// Review 1, findings 10 and 11 (journal): a restored old copy never brings personal values back; «changed» stays honest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { redactJournals } from "../../src/adapters/bb/registry/journal-privacy.ts";
import { setup } from "../server/fixture.ts";

test("p3: восстановленная копия a16f58ec с NIF и адресом в журнале — сразу без них, и в новом снимке тоже", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) } as never;
  const snapshot = decode(readFileSync(new URL("../backup/fixtures/history/a16f58ec.json", import.meta.url)));
  const body = JSON.stringify({ kind: "business", id: "matrix-business", name: "Учебная организация", taxId: "X0000000T", address: "Calle Sintética 1" });
  snapshot.tables.ledger_registry_records[0][3] = body;
  snapshot.tables.ledger_registry_journal[0][7] = body;
  await restore(db, snapshot);
  const journal = storage.prepare("SELECT after_body FROM ledger_registry_journal").all().map(row => String((row as { after_body: string }).after_body));
  // The business's name is free text: not kept in the journal either (review 1 of the second queue, finding 10).
  assert.deepEqual(journal.map(text => JSON.parse(text)), [{ kind: "business", id: "matrix-business", name: "Скрыто" }]);
  // The record itself keeps its values (it is the record, not a journal).
  assert.match(String((storage.prepare("SELECT body FROM ledger_registry_records").get() as { body: string }).body), /X0000000T/u);
  const fresh = JSON.parse(capture(db, "2026-12-06T10:00:00.000Z", 10_000_000).toString()) as { tables: Record<string, unknown[][]> };
  assert.doesNotMatch(JSON.stringify(fresh.tables.ledger_registry_journal), /X0000000T|Calle Sintética/u);
});

test("журнал IRPF: после записи без личных полей следующая запись перечисляет только изменённое", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const family = { marriedOn: "2019-06-15", spouseResident: true, spouseIncomeMinor: "2345600", children: [{ birthYear: 2021 }] };
  const put = (at: string, detail: object) => storage.prepare(
    "INSERT INTO ledger_spain_tax_journal (actor_id, at, action, detail) VALUES ('owner', ?, 'irpf.saveFamily', ?)").run(at, JSON.stringify(detail));
  put("2026-12-01T00:00:00.000Z", family);
  put("2026-12-02T00:00:00.000Z", { changed: ["spouseIncomeMinor"] });
  put("2026-12-03T00:00:00.000Z", { ...family, spouseIncomeMinor: "3456700" });
  redactJournals({ exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) } as never, "ledger_spain_tax_journal");
  const rows = storage.prepare("SELECT detail FROM ledger_spain_tax_journal ORDER BY rowid").all().map(row => JSON.parse(String((row as { detail: string }).detail)));
  assert.deepEqual(rows, [{ changed: ["marriedOn", "spouseResident", "spouseIncomeMinor", "children"] }, { changed: ["spouseIncomeMinor"] },
    { changed: ["spouseIncomeMinor"] }]);
});
