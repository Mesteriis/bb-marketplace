import assert from "node:assert/strict";
import { test } from "node:test";
import { residenceFor, taxResidence } from "../../src/core/spain-tax/residence.ts";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";

test("резидентство: без записи года — Испания, ждёт PBA, иностранное справочно; запись владельца главнее", () => {
  assert.deepEqual(residenceFor([], 2026), { year: 2026, country: "ES", review: "needs_review", includeForeign: false, stored: false,
    source: "По умолчанию: налоговый резидент Испании (решение владельца), ждёт PBA и юристов." });
  const own = taxResidence.parse({ year: 2027, country: "ES", source: "Certificado de residencia fiscal", review: "confirmed", includeForeign: true });
  assert.deepEqual(residenceFor([own], 2027), { ...own, stored: true });
  assert.equal(taxResidence.safeParse({ ...own, country: "FR" }).success, false);
});

test("303 показывает, по какому резидентству считается", () => {
  const view = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [], debits: [], decisions: new Map(), invoices: new Map(), filed: [] });
  assert.deepEqual(view.residence, { country: "ES", source: "По умолчанию: налоговый резидент Испании (решение владельца), ждёт PBA и юристов." });
});
