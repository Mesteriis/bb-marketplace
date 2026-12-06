import assert from "node:assert/strict";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { test } from "node:test";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { setup } from "../server/fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

const business = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } };
const scope = { clientId: "client", contractId: "deal", currency: "EUR" };

test("первичное наполнение: 5 выпущенных, 3 импортированных, 4 оплаты (одна частичная) → остатки литералами; повтор — 0 движений; регистр = пересчёт", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  // 3e82031c: the profile holds invoices and payments and no register yet.
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const { id: account } = await call("accounts.create", business);
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетический предприниматель" });
  await call("registry.add", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" });
  await call("registry.add", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: account });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedLegacy(db, "deal", account, "mactower");
  db.exec("DROP TABLE ledger_settlement_moves");
  assert.deepEqual(await call("settlements.balances"), []);
  // What the plugin does on start: every existing document is posted.
  assert.equal(postSettlements(db, "2026-12-05T10:00:00.000Z"), 13);
  assert.deepEqual(await call("settlements.balances"), [{ ...scope, minor: "510000", advanceMinor: "0" }]);
  const invoices = await call("invoices.list", { contractId: "deal" });
  const rests = Object.fromEntries(await Promise.all(invoices.map(async (row: any) => [row.id, (await call("invoices.get", { id: row.id })).restMinor])));
  assert.deepEqual(rests, {
    "ledger:deal:2026-06:1": "0", "ledger:deal:2026-07:1": "50000", "ledger:deal:2026-08:1": "120000", "ledger:deal:2026-09:1": "130000",
    "ledger:deal:2026-10:1": "140000", [`imported:${legacyArchive}:2026:1`]: "0", [`imported:${legacyArchive}:2026:2`]: "0",
    [`imported:${legacyArchive}:2026:3`]: "70000",
  });
  // An invoice carried over without an issue date is dated its period's last day, as IVA counts it.
  const carried = invoices.find((row: any) => row.id === `imported:${legacyArchive}:2026:3`);
  assert.deepEqual([carried.issuedOn, carried.dated, carried.period], ["2026-03-31", "period_end", "2026-03"]);
  const { moves } = await call("settlements.moves", { clientId: "client" });
  assert.deepEqual(moves.map((row: any) => [row.date, row.kind, row.invoiceId, row.minor]), [
    ["2026-01-31", "invoice", `imported:${legacyArchive}:2026:1`, "50000"],
    ["2026-02-05", "payment", `imported:${legacyArchive}:2026:1`, "-50000"],
    ["2026-02-28", "invoice", `imported:${legacyArchive}:2026:2`, "60000"],
    ["2026-03-05", "payment", `imported:${legacyArchive}:2026:2`, "-59500"],
    ["2026-03-05", "fee", `imported:${legacyArchive}:2026:2`, "-500"],
    ["2026-03-31", "invoice", `imported:${legacyArchive}:2026:3`, "70000"],
    ["2026-07-02", "invoice", "ledger:deal:2026-06:1", "100000"],
    ["2026-07-10", "payment", "ledger:deal:2026-06:1", "-100000"],
    ["2026-08-03", "invoice", "ledger:deal:2026-07:1", "110000"],
    ["2026-08-10", "payment", "ledger:deal:2026-07:1", "-60000"],
    ["2026-09-02", "invoice", "ledger:deal:2026-08:1", "120000"],
    ["2026-10-02", "invoice", "ledger:deal:2026-09:1", "130000"],
    ["2026-11-03", "invoice", "ledger:deal:2026-10:1", "140000"],
  ]);
  assert.equal(postSettlements(db, "2026-12-05T11:00:00.000Z"), 0);
  assert.deepEqual(await call("settlements.check"), { ok: true, missing: [], extra: [], changed: [], negative: [], doubleLinked: [], unassigned: [], withoutVat: [], unassignedPayments: [], advanceWithVat: [], duplicates: [], conflicts: [], moves: 13 });

  // The guard reports what differs and repairs nothing.
  db.exec(`UPDATE imported_invoices SET minor='71000' WHERE number=3`);
  db.exec(`INSERT INTO ledger_settlement_moves VALUES ('stray', 'client', 'deal', 'EUR', '2026-12-01', 'invoice', NULL, 'stray', '1', NULL, 'x', 'stray')`);
  assert.deepEqual(await call("settlements.check"), { ok: false, missing: [], extra: ["stray"],
    changed: [`["invoice","imported:${legacyArchive}:2026:3"]`], negative: [], doubleLinked: [], unassigned: [], withoutVat: [], unassignedPayments: [], advanceWithVat: [], duplicates: [], conflicts: [], moves: 14 });
  assert.equal(postSettlements(db, "2026-12-05T12:00:00.000Z"), 0);
  assert.equal((await call("settlements.check")).ok, false);
});
