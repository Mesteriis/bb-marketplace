import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";

test("прогноз раскладывает долг по ожидаемой дате оплаты: срок договора, просроченные — в текущий месяц с пометкой", async t => {
  const { call, issue } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    paymentTermDays: 45 });
  await issue("601", "2026-09-01", [{ description: "Сентябрь", minor: "100000" }], { period: "2026-08" });
  await issue("602", "2026-11-25", [{ description: "Ноябрь", minor: "200000" }]);
  await issue("603", "2026-12-04", [{ description: "Декабрь", minor: "300000" }]);
  const view = await call("forecast.view");
  const income = Object.fromEntries(view.ES.base.rows.map((row: any) => [row.month, row.sources.income ?? []]));
  assert.deepEqual(income["2026-12"], [{ label: "Счёт № 601 за 08.2026, просрочен с 17.10.2026", minor: "100000" }]);
  assert.deepEqual(income["2027-01"], [
    { label: "Счёт № 602 от 25.11.2026, ожидается 09.01.2027", minor: "200000" },
    { label: "Счёт № 603 от 04.12.2026, ожидается 18.01.2027", minor: "300000" },
  ]);
});
