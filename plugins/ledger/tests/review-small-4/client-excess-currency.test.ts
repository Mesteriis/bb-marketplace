// Small slice 4 (review of small slice 3, finding 4, kept by the parent): the client's money beyond the invoices is never
// added up across currencies. Ledger does not take a non-EUR payment of a Spanish IVA invoice today — a guard for the day it
// does: register moves of one contract in EUR and in USD, written as the register writes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { excessNote, excessTodayNotes } from "../../src/core/settlements/excess.ts";
import { clientExcess } from "../../src/adapters/bb/settlements/receivables.ts";
import { settlementMovesTable } from "../../src/adapters/bb/settlements/schema.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("излишек — по договору и валюте: +500 EUR и долг 500 USD не гасят друг друга; текст называет валюту", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const insert = db.prepare(`INSERT INTO ${settlementMovesTable} (id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses,
    posted_at, base) VALUES (?, 'client', 'deal', ?, ?, ?, ?, ?, ?, NULL, '2026-12-21T10:00:00Z', 'x')`);
  insert.run("a", "EUR", "2026-11-20", "advance", null, "p1", "-50000");
  insert.run("i", "USD", "2026-11-10", "invoice", "manual:usd", "manual:usd", "50000");
  insert.run("b", "USD", "2026-12-15", "advance", null, "p2", "-80000");
  assert.deepEqual(clientExcess(db, "2026-11-30"), [{ contractId: "deal", currency: "EUR", minor: "50000" }]);
  assert.deepEqual(clientExcess(db), [{ contractId: "deal", currency: "EUR", minor: "50000" }, { contractId: "deal", currency: "USD", minor: "30000" }]);
  assert.equal(excessNote({ contractId: "deal", currency: "USD", minor: "30000" }, "На конец IV квартала 2026"),
    "На конец IV квартала 2026 клиент заплатил на 300,00 USD больше выставленного по договору deal: IVA с этой суммы не начислен, "
      + "в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.");
  // Next to 130: EUR only (130 counts no other currency); by devengo none.
  assert.deepEqual(excessTodayNotes(clientExcess(db), null), ["На сегодня клиент заплатил на 500,00 EUR больше выставленного по договору deal: "
    + "IVA с этой суммы не начислен, в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру."]);
  assert.deepEqual(excessTodayNotes(clientExcess(db), "accrual"), []);
});
