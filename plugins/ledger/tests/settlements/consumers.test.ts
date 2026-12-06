import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

test("все потребители — прогноз, активность, обзор, кешфлоу, реестр — показывают один остаток клиента 5 900,00 €", async t => {
  const { call, issue, pay, bb, account, startSeries } = await settlementStand(t, [{ id: "r-manual", date: "2026-12-03", amount: "200.00" }], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedLegacy(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower");
  await startSeries();
  // Earlier data as 3e82031c left it: 5 100,00 € owed. A manual invoice of 1 000,00 €, 200,00 € of it paid: 5 900,00 €.
  const manual = await issue("2026-12-01", [{ description: "Работы", minor: "100000" }]);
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

test("пока расхождение ждёт исправления — у каждого потребителя долга предупреждение; цифры — по проведённому регистру", async t => {
  const { call, bb, account } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedLegacy(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower");
  postSettlements(bb.storage.database() as unknown as ImportDatabase, "2026-12-05T10:00:00.000Z");
  await call("registry.add", { kind: "client", id: "client2", businessId: "biz", name: "Второй клиент" });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } });
  // The archive moves to the second client's contract: MacTower № 1–3 and two payments wait for the owner — 6 moves.
  await call("registry.add", { kind: "contract", id: "deal2", clientId: "client2", reference: "Договор 2", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const warning = "Взаиморасчёты не сверены: 6 расхождений — цифры могут быть неверны. Исправление — в «Счета» → «Документы и взаиморасчёты».";
  const seen = async () => {
    const cashflow = (await call("cashflow.view")).spain.envelopes.find((row: any) => row.id === "receivable");
    const overview = await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" });
    const registry = await call("workspace.registry");
    return {
      status: await call("settlements.status"),
      balances: (await call("settlements.balances")).map((row: any) => [row.clientId, row.minor]),
      cashflow: [cashflow.minor, cashflow.note.includes(warning), cashflow.target, cashflow.review],
      forecast: (await call("forecast.view")).notes.includes(warning),
      overview: [overview.receivable, overview.receivableWarning ?? null],
      registry: registry.receivablesWarning ?? null,
    };
  };
  // The figures are the posted register's: 5 100,00 € still on the first client.
  assert.deepEqual(await seen(), {
    status: { pending: 6, warning }, balances: [["client", "510000"]],
    cashflow: ["510000", true, "invoices", "needs_review"], forecast: true,
    overview: [[{ currency: "EUR", minor: "510000", advanceMinor: "0" }], warning], registry: warning,
  });
  const preview = await call("settlements.previewRepair", { on: "2026-12-05" });
  await call("settlements.repair", { requestId: "0f9b6f0e-6a4b-4b6f-9a1c-1f0d2c3b4a52", on: "2026-12-05", confirmation: preview.token });
  assert.deepEqual(await seen(), {
    status: { pending: 0, warning: null }, balances: [["client", "440000"], ["client2", "70000"]],
    cashflow: ["510000", false, null, null], forecast: false,
    overview: [[{ currency: "EUR", minor: "440000", advanceMinor: "0" }], null], registry: null,
  });
});
