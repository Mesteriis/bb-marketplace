import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

test("все потребители — прогноз, активность, обзор, кешфлоу, реестр — показывают один остаток клиента 5 900,00 €", async t => {
  const { call, issue, pay, bb, account } = await settlementStand(t, [{ id: "r-manual", date: "2026-12-03", amount: "200.00" }], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedLegacy(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower");
  // Earlier data as 3e82031c left it: 5 100,00 € owed. A manual invoice of 1 000,00 €, 200,00 € of it paid: 5 900,00 €.
  const manual = await issue("91", "2026-12-01", [{ description: "Работы", minor: "100000" }]);
  await pay("r-manual", [{ invoiceId: manual.id, minor: "20000" }]);
  const owed = "590000";

  assert.deepEqual(await call("settlements.balances", { clientId: "client" }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: owed, advanceMinor: "0" }]);
  const forecast = await call("forecast.view");
  const expected = forecast.ES.base.rows.flatMap((row: any) => row.sources.income ?? [])
    .filter((source: any) => source.label.startsWith("Счёт №")).reduce((sum: bigint, source: any) => sum + BigInt(source.minor), 0n);
  assert.equal(expected.toString(), owed);
  const overview = await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" });
  assert.deepEqual(overview.receivable, [{ currency: "EUR", minor: owed, advanceMinor: "0" }]);
  const cashflow = await call("cashflow.view");
  assert.deepEqual(cashflow.spain.envelopes.find((row: any) => row.id === "receivable"),
    { id: "receivable", title: "Ожидаемые поступления по счетам", currency: "EUR", minor: owed,
      note: "Неоплаченные счета клиентов; к «Свободно» не прибавляется.", lines: [{ label: "Синтетический клиент", minor: owed }],
      target: null, review: null, incoming: true });
  const registry = await call("workspace.registry");
  assert.deepEqual(registry.receivables, [{ clientId: "client", currency: "EUR", minor: owed, advanceMinor: "0" }]);
  const reporting = await call("workspace.reporting", { clientId: "client", contractId: "deal" });
  // 9 invoices: paid — № 4 and MacTower № 1, № 2; partly — № 5 and the manual № 91; not paid — № 6, 7, 8 and MacTower № 3.
  assert.deepEqual(reporting.insights[0].payments, { periodLabel: "Все счета договора", paid: 3, partial: 2, unpaid: 4 });
});
