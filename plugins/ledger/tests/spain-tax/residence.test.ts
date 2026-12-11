import assert from "node:assert/strict";
import { test } from "node:test";
import { readResidence, residenceFor, residenceInput, taxResidence } from "../../src/core/spain-tax/residence.ts";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";

const defaultSource = "По умолчанию: налоговый резидент Испании, нерезидент России (решение владельца), ждёт бухгалтера и юристов.";

test("резидентство по странам: без записи года — ES резидент, RU нерезидент, ждёт юристов; иностранное справочно", () => {
  assert.deepEqual(residenceFor([], 2026), { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null },
    country: "ES", review: "needs_review", includeForeign: false, foreignCredit: null, stored: false, source: defaultSource });
  const own = taxResidence.parse({ year: 2027, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: 20 },
    source: "Certificado de residencia fiscal", review: "confirmed", includeForeign: true, foreignCredit: "none" });
  assert.deepEqual(residenceFor([own], 2027), { ...own, country: "ES", stored: true });
  assert.equal(taxResidence.safeParse({ ...own, ru: { status: "nonresident", daysInRussia: 400 } }).success, false);
});

test("формат 4373601e (одна страна) читается как статус по странам; старое «справочно» не становится «Учитывать в расчётах»", () => {
  // In 4373601e/709cad18 `includeForeign` meant «show for reference»; now it means «count in the result»: always off.
  assert.deepEqual(readResidence({ year: 2026, country: "ES", source: "Синтетика", review: "needs_review", includeForeign: true }),
    { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, source: "Синтетика", review: "needs_review",
      includeForeign: false, foreignCredit: null });
  assert.deepEqual(readResidence({ year: 2025, country: "RU", source: "Синтетика", review: "confirmed", includeForeign: false }),
    { year: 2025, es: { status: "nonresident" }, ru: { status: "resident", daysInRussia: null }, source: "Синтетика", review: "confirmed",
      includeForeign: false, foreignCredit: null });
  assert.equal(readResidence({ year: 2025, country: "FR", source: "x", review: "confirmed", includeForeign: false }), null);
  // Russia resident only: the country the slices read is RU.
  const ru = readResidence({ year: 2025, country: "RU", source: "Синтетика", review: "confirmed", includeForeign: false })!;
  assert.equal(residenceFor([ru], 2025).country, "RU");
});

test("«Учитывать в расчётах» требует варианта зачёта: без варианта — отказ при сохранении, при чтении — выключено", () => {
  const row = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, source: "Синтетика",
    review: "needs_review", includeForeign: true };
  assert.equal(residenceInput.safeParse(row).success, false);
  assert.equal(residenceInput.safeParse({ ...row, foreignCredit: "none" }).success, true);
  assert.deepEqual(readResidence(row), { ...row, includeForeign: false, foreignCredit: null });
});

test("303 показывает, по какому резидентству считается", () => {
  const view = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [], debits: [], decisions: new Map(), invoices: new Map(), filed: [] });
  assert.deepEqual(view.residence, { country: "ES", source: defaultSource });
});
