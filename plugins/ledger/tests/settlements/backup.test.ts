import assert from "node:assert/strict";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "./fixture.ts";

// Captured with the snapshot code of 3e82031c from tests/settlements/legacy-seed.ts: 5 invoices issued from month
// calculations, 3 carried over from MacTower, 4 bank payments (one partial, one with a fee). No register tables.
const at3e82031c = readFileSync(new URL("./fixtures/snapshot-3e82031c.json", import.meta.url));
const tables = ["ledger_invoices", "ledger_invoice_files", "ledger_invoice_voids", "ledger_settlement_payments", "ledger_settlement_unlinks",
  "ledger_advance_offsets", "ledger_settlement_moves"];

test("копия 3e82031c восстанавливается без регистра и доводится проведением: остаток 5 100,00 €, регистр сверен", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const old = decode(at3e82031c);
  assert.deepEqual(tables.map(table => preview(db, old)[table]), [0, 0, 0, 0, 0, 0, 0]);
  await restore(db, old);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "510000", advanceMinor: "0" }]);
  assert.deepEqual(await call("settlements.check"), { ok: true, missing: [], extra: [], changed: [], negative: [], doubleLinked: [], unassigned: [], withoutVat: [], unassignedPayments: [], duplicates: [], conflicts: [], moves: 13 });
});

test("новая копия несёт ручные счета, платежи, отвязки, зачёты и регистр; восстановление не добавляет движений", async t => {
  const source = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "1200.00" }]);
  const invoice = await source.issue("2026-12-04", [{ description: "Работы", minor: "100000" }]);
  const pdf = Buffer.from("%PDF-1.4\n% synthetic manual invoice\n");
  await source.call("invoices.attachFile", { id: invoice.id.slice(7), name: "invoice-61.pdf", contentBase64: pdf.toString("base64") });
  await source.pay("r1", [{ invoiceId: invoice.id, minor: "100000" }]);
  const snapshot = decode(capture(source.bb.storage.database() as unknown as ImportDatabase, "2026-12-21T12:00:00.000Z", 10_000_000));

  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  assert.deepEqual(tables.map(table => preview(db, snapshot)[table]), [1, 1, 0, 1, 0, 0, 3]);
  await restore(db, snapshot);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-20000", advanceMinor: "20000" }]);
  assert.equal((await call("settlements.check")).moves, 3);
  assert.equal((await call("invoices.file", { id: invoice.id.slice(7), revision: 1 })).contentBase64, pdf.toString("base64"));

  db.exec(`UPDATE ledger_settlement_moves SET kind='bogus' WHERE kind='advance'`);
  assert.throws(() => capture(db, "2026-12-21T12:00:00.000Z", 10_000_000), /целостность/u);
});

// Captured with the snapshot code of K1's top (c78f004f): a manual invoice № 61 (1 000,00 €) paid by a receipt of 1 200,00 €
// (200,00 € advance). No K1b tables.
const atK1 = readFileSync(new URL("./fixtures/snapshot-k1-c78f004f.json", import.meta.url));

test("копия вершины K1 восстанавливается: счёт № 61 с номером, введённым вручную, оплачен, 200,00 аванс; серии и документов при счёте нет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const old = decode(atK1);
  assert.deepEqual([preview(db, old).ledger_invoices, preview(db, old).ledger_invoice_series, preview(db, old).ledger_invoice_documents], [1, 0, 0]);
  await restore(db, old);
  const [invoice] = await call("invoices.list", { contractId: "deal" });
  assert.deepEqual([invoice.number, invoice.reference, invoice.state, invoice.totalMinor], ["61", undefined, "issued", "100000"]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-20000", advanceMinor: "20000" }]);
  assert.equal((await call("settlements.check")).ok, true);
  assert.deepEqual(await call("invoices.series", { contractId: "deal" }), { contractId: "deal", code: null, lastBefore: {}, fixed: false, next: null, start: null });
});

test("копия K1b несёт серию договора и документы при счёте; восстановление их сохраняет", async t => {
  const source = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }]);
  const invoice = await source.issue("2026-12-04", [{ description: "Работы", minor: "10000" }]);
  await source.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const snapshot = decode(capture(source.bb.storage.database() as unknown as ImportDatabase, "2026-12-21T12:00:00.000Z", 10_000_000));
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  assert.deepEqual([preview(db, snapshot).ledger_invoice_series, preview(db, snapshot).ledger_invoice_documents], [1, 1]);
  await restore(db, snapshot);
  assert.deepEqual((await call("invoices.documents", { invoiceId: invoice.id })).map((row: any) => [row.number, row.kind]), [["DEAL/2026/1/1", "receipt"]]);
  assert.equal((await call("invoices.series", { contractId: "deal" })).next.n, 2);
});
