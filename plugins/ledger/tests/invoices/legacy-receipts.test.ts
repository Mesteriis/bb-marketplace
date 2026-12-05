// Receipts of the earlier bank reconciliation's links (K1c): written on the plugin's start for invoices with a series
// number, in the order of the payments' dates, once; documents written earlier keep their numbers. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import plugin from "../../server.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { openInvoiceDocuments } from "../../src/adapters/bb/invoices/documents.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { legacyArchive, seedLegacy } from "../settlements/legacy-seed.ts";

test("прежние оплаты получают квитанции при первичном наполнении: по датам, один раз; акт, созданный раньше, номера не сдвигает", async t => {
  const { call, bb, harness, account } = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedLegacy(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower");
  // MacTower № 2 (paid 595,00 + 5,00 fee on 05.03) gets an act first: it keeps /1. Invoices issued the earlier way with a
  // typed number (№ 4–8) are not in the series' format and get no receipts.
  const two = `imported:${legacyArchive}:2026:2`;
  const act = await call("invoices.previewDocument", { invoiceId: two, kind: "act", on: "2026-12-20" });
  await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: two, kind: "act", on: "2026-12-20", confirmation: act.token });
  const restart = await harness.lifecycle.reload(next => plugin(next));
  const db = restart.bb.storage.database() as unknown as ImportDatabase;
  const documents = openInvoiceDocuments(db, () => "2026-12-21T10:00:00.000Z");
  const list = (id: string) => documents.list(id).map(row => [row.number, row.kind, row.on,
    row.kind === "receipt" ? [(row.content as any).minor, (row.content as any).restAfterMinor] : null]);
  assert.deepEqual([`imported:${legacyArchive}:2026:1`, two].map(list), [
    [["DEAL/2026/1/1", "receipt", "2026-02-05", ["50000", "0"]]],
    [["DEAL/2026/2/1", "act", "2026-12-20", null], ["DEAL/2026/2/2", "receipt", "2026-03-05", ["60000", "0"]]],
  ]);
  assert.throws(() => documents.list("ledger:deal:2026-06:1"), /номером серии/u);
  // Once: another start writes nothing.
  const again = await restart.harness.lifecycle.reload(next => plugin(next));
  const reopened = openInvoiceDocuments(again.bb.storage.database() as unknown as ImportDatabase, () => "2026-12-21T10:00:00.000Z");
  assert.deepEqual([`imported:${legacyArchive}:2026:1`, two].map(id => reopened.list(id).length), [1, 2]);
});

test("без единой серии квитанций прежних связок нет и каталог счетов не читается (урезанная таблица архива не мешает)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:") as unknown as ImportDatabase;
  db.exec("CREATE TABLE imported_invoices (archive TEXT, year INTEGER, number INTEGER, currency TEXT, minor TEXT)");
  db.exec("CREATE TABLE ledger_bank_operations (account TEXT, id TEXT, date TEXT, currency TEXT)");
  db.exec(`CREATE TABLE ledger_bank_payments (account TEXT, id TEXT, archive TEXT, year INTEGER, number INTEGER, net_minor TEXT,
    fee_minor TEXT, token TEXT, receipt TEXT)`);
  db.exec("INSERT INTO ledger_bank_operations VALUES ('acc', 'op-1', '2026-11-28', 'EUR')");
  db.exec("INSERT INTO ledger_bank_payments VALUES ('acc', 'op-1', 'test', 2026, 1, '2000', '150', 't', '{}')");
  const documents = openInvoiceDocuments(db, () => "2026-12-21T10:00:00.000Z");
  assert.deepEqual(documents.legacyReceipts({ id: "ledger" }, () => [], () => "id-1"), []);
});
