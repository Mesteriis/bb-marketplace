// Tax audit of 10.12.2026, item 10: 349 is quarterly unless the deliveries of goods and the services rendered that 349 holds
// exceed 50 000 € in the quarter or any of the four before it (RIVA art. 81.Uno; AEAT, Manual IVA 2026, cap. 9, «Plazo de
// presentación»: «el importe total de las entregas de bienes y prestaciones de servicios que deban consignarse en la
// declaración recapitulativa»). A purchase of services in Ireland is an acquisition: it is shown with key I and does not count.
import assert from "node:assert/strict";
import { test } from "node:test";
import { auditStand } from "./fixture.ts";

test("п. 10: услуги из Ирландии на 60 000 € без исходящих операций ЕС — квартальная 349 без предупреждения, строка I 60 000 €", async t => {
  const { call, purchase } = await auditStand(t);
  await purchase("ie-1", { supplier: "Synthetic Cloud Ireland Ltd", date: "2026-10-15", minor: "6000000", vat: { baseMinor: "6000000", rate: "0", vatMinor: "0" },
    regime: "eu_reverse", country: "IE", vatNumber: "IE9999999X" });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.form349.rows.map((row: any) => [row.key, row.country, row.baseMinor]), [["I", "IE", "6000000"]]);
  assert.deepEqual(fourth.issues.filter((issue: string) => issue.startsWith("349 подаётся помесячно")), []);
  // The next quarter looks back at this one: still quarterly.
  assert.deepEqual((await call("spainTax.quarter", { year: 2027, quarter: 1 })).issues.filter((issue: string) => issue.startsWith("349 подаётся помесячно")), []);
});
