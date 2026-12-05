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
  // № 5 (the earlier way, paid 600,00 on 10.08) gets an act first: it keeps /1.
  const five = "ledger:deal:2026-07:1";
  const act = await call("invoices.previewDocument", { invoiceId: five, kind: "act", on: "2026-12-20" });
  await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: five, kind: "act", on: "2026-12-20", confirmation: act.token });
  const restart = await harness.lifecycle.reload(next => plugin(next));
  const db = restart.bb.storage.database() as unknown as ImportDatabase;
  const documents = openInvoiceDocuments(db, () => "2026-12-21T10:00:00.000Z");
  const list = (id: string) => documents.list(id).map(row => [row.number, row.kind, row.on,
    row.kind === "receipt" ? [(row.content as any).minor, (row.content as any).restAfterMinor] : null]);
  const all = () => [`imported:${legacyArchive}:2026:1`, `imported:${legacyArchive}:2026:2`, "ledger:deal:2026-06:1", five].map(list);
  const expected = [
    [["DEAL/2026/1/1", "receipt", "2026-02-05", ["50000", "0"]]],
    [["DEAL/2026/2/1", "receipt", "2026-03-05", ["60000", "0"]]],
    [["DEAL/2026/4/1", "receipt", "2026-07-10", ["100000", "0"]]],
    [["DEAL/2026/5/1", "act", "2026-12-20", null], ["DEAL/2026/5/2", "receipt", "2026-08-10", ["60000", "50000"]]],
  ];
  assert.deepEqual(all(), expected);
  // Once: another start writes nothing.
  const again = await restart.harness.lifecycle.reload(next => plugin(next));
  const reopened = openInvoiceDocuments(again.bb.storage.database() as unknown as ImportDatabase, () => "2026-12-21T10:00:00.000Z");
  assert.deepEqual([`imported:${legacyArchive}:2026:1`, five].map(id => reopened.list(id).length), [1, 2]);
});
