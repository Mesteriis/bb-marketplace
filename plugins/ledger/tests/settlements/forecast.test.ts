import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedInvoices } from "./legacy-seed.ts";

test("прогноз раскладывает долг по ожидаемой дате оплаты: срок договора, просроченные — в текущий месяц с пометкой", async t => {
  const { call, issue } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    paymentTermDays: 45 });
  await issue("2026-09-01", [{ description: "Сентябрь", minor: "100000" }], { period: "2026-08" });
  await issue("2026-11-25", [{ description: "Ноябрь", minor: "200000" }]);
  await issue("2026-12-04", [{ description: "Декабрь", minor: "300000" }]);
  const view = await call("forecast.view");
  const income = Object.fromEntries(view.ES.base.rows.map((row: any) => [row.month, row.sources.income ?? []]));
  assert.deepEqual(income["2026-12"], [{ label: "Счёт № DEAL/2026/1 за 08.2026, просрочен с 17.10.2026", minor: "100000" }]);
  assert.deepEqual(income["2027-01"], [
    { label: "Счёт № DEAL/2026/2 от 25.11.2026, ожидается 09.01.2027", minor: "200000" },
    { label: "Счёт № DEAL/2026/3 от 04.12.2026, ожидается 18.01.2027", minor: "300000" },
  ]);
});

test("снятие и возврат архива с исправлениями не меняют дату счёта: просроченный остаётся просроченным и не пропадает из прогноза", async t => {
  const { call, bb, account } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  await call("registry.update", { ...contract, importedArchive: legacyArchive });
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower",
    { issued: [], imported: [{ number: 4, period: "2026-04", minor: "50000" }], payments: [] });
  postSettlements(bb.storage.database() as unknown as ImportDatabase, "2026-12-05T10:00:00.000Z");
  const expected = async () => {
    const view = await call("forecast.view");
    return view.ES.base.rows.flatMap((row: any) => (row.sources.income ?? []).filter((item: any) => item.label.startsWith("Счёт"))
      .map((item: any) => [row.month, item.label, item.minor]));
  };
  // MacTower № 4 of 04.2026 is dated 30.04.2026: due 30.05.2026.
  const overdue = [["2026-12", "Счёт № DEAL/2026/4 за 04.2026, просрочен с 31.05.2026", "50000"]];
  assert.deepEqual(await expected(), overdue);
  const repair = async () => {
    const preview = await call("settlements.previewRepair", { on: "2026-12-05" });
    await call("settlements.repair", { requestId: randomUUID(), on: "2026-12-05", confirmation: preview.token });
  };
  await call("registry.update", contract);
  await repair();
  assert.deepEqual(await expected(), []);
  await call("registry.update", { ...contract, importedArchive: legacyArchive });
  await repair();
  assert.equal((await call("settlements.check")).ok, true);
  assert.deepEqual(await expected(), overdue);
});
