// Small slice 4 (review of small slice 3, finding 4, kept by the parent): the client's money beyond the invoices is never
// added up across currencies. Ledger does not take a non-EUR payment of a Spanish IVA invoice today — a guard for the day it
// does: register moves of one contract in EUR and in USD, written as the register writes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { excessIncomeNotes, excessNote } from "../../src/core/settlements/excess.ts";
import { clientExcess } from "../../src/adapters/bb/settlements/receivables.ts";
import { settlementMovesTable } from "../../src/adapters/bb/settlements/schema.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("нераспределённые деньги — по договору и валюте: аванс EUR и USD порознь; текст называет валюту и не утверждает доход не в EUR", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const insert = db.prepare(`INSERT INTO ${settlementMovesTable} (id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses,
    posted_at, base) VALUES (?, 'client', 'deal', ?, ?, ?, ?, ?, ?, NULL, '2026-12-21T10:00:00Z', 'x')`);
  insert.run("a", "EUR", "2026-11-20", "advance", null, "p1", "-50000");
  insert.run("i", "USD", "2026-11-10", "invoice", "manual:usd", "manual:usd", "50000");
  insert.run("b", "USD", "2026-12-15", "advance", null, "p2", "-80000");
  // Small slice 6: the unallocated money of each currency — an invoice in USD does not take the USD advance, nor the EUR one.
  assert.deepEqual(clientExcess(db, "2026-11-30"), [{ contractId: "deal", currency: "EUR", minor: "50000", domestic: true }]);
  assert.deepEqual(clientExcess(db), [{ contractId: "deal", currency: "EUR", minor: "50000", domestic: true },
    { contractId: "deal", currency: "USD", minor: "80000", domestic: true }]);
  assert.equal(excessNote({ contractId: "deal", currency: "USD", minor: "80000", domestic: true }, "На конец IV квартала 2026"),
    "На конец IV квартала 2026 по договору deal остаются не распределёнными по счетам 800,00 USD клиента: IVA с этой суммы не начислен, "
      + "в 130/100 она не учтена: оплаты не в EUR в расчёт не входят. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.");
  // Next to 130 / 100: EUR only (130 counts no other currency); by devengo none.
  assert.deepEqual(excessIncomeNotes(clientExcess(db), "На сегодня", null), ["На сегодня по договору deal остаются не распределёнными по счетам "
    + "500,00 EUR клиента: IVA с этой суммы не начислен, в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру."]);
  assert.deepEqual(excessIncomeNotes(clientExcess(db), "На сегодня", "accrual"), []);
});
