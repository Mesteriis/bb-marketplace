import assert from "node:assert/strict";
import { test } from "node:test";
import { clientTreatment } from "../../src/core/spain-tax/clients.ts";
import { isEuCountry } from "../../src/core/spain-tax/places.ts";
import { supplierDecision, supplierHint, supplierKey } from "../../src/core/spain-tax/suppliers.ts";

test("места: ЕС — 27 стран, Испания в их числе, США и Великобритания — нет", () => {
  assert.deepEqual(["IE", "NL", "DE", "ES", "GR", "US", "GB", "CH", "RU"].map(isEuCountry),
    [true, true, true, true, true, false, false, false, false]);
});

test("поставщик: один ключ для разных написаний, как в подписках", () => {
  assert.equal(supplierKey("SYNTHCLOUD INC · Tarjeta •• 1111"), supplierKey("Pago con tarjeta · Synthcloud Inc · Tarjeta •• 2222"));
  assert.equal(supplierKey("··· ·"), null);
});

test("решение владельца: ЕС со страной ЕС и номером НДС; третья страна не из ЕС; «не знаю» без страны", () => {
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "eu", country: "IE", vatNumber: "IE1234567X" }).success, true);
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "eu", country: "US", vatNumber: null }).success, false);
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "non_eu", country: "US", vatNumber: null }).success, true);
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "non_eu", country: "DE", vatNumber: null }).success, false);
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "es", country: null, vatNumber: "B12345678" }).success, false);
  assert.equal(supplierDecision.safeParse({ key: "synth", place: "unknown", country: null, vatNumber: null }).success, true);
});

test("подсказки: страна в реквизитах и известный сервис — только «проверьте»; кафе без подсказки", () => {
  assert.deepEqual(supplierHint("SYNTHCLOUD LTD DUBLIN IE"), { place: "eu", country: "IE", reason: "Код страны IE в описании — проверьте." });
  assert.deepEqual(supplierHint("GITHUB, INC. · Tarjeta •• 1111"),
    { place: "non_eu", country: "US", reason: "Известный сервис: счёт обычно выставляет компания из US — проверьте." });
  assert.deepEqual(supplierHint("Asesoría Síntesis S.L."), { place: "es", country: null, reason: "Испанская форма компании (S.L./S.A.) — проверьте." });
  assert.equal(supplierHint("Café Síntesis"), null);
});

test("клиент: Испания 21 %, ЕС B2B с номером — S, третья страна — no sujeta, ЕС без номера — 21 % с предупреждением", () => {
  const base = { id: "c", name: "Клиент" };
  assert.deepEqual(clientTreatment({ ...base, country: "ES", taxKind: "es_business" }), { kind: "domestic", warning: null });
  assert.deepEqual(clientTreatment({ ...base, country: "DE", taxId: "DE123456789", taxKind: "eu_business" }), { kind: "eu_b2b", warning: null });
  assert.deepEqual(clientTreatment({ ...base, country: "US", taxKind: "non_eu_business" }), { kind: "non_eu", warning: null });
  assert.deepEqual(clientTreatment({ ...base, country: "DE", taxKind: "eu_business" }),
    { kind: "domestic", warning: "Клиент ЕС без номера НДС: IVA 21 % — сверьте с gestoría." });
  assert.deepEqual(clientTreatment({ ...base, country: "FR", taxKind: "eu_individual" }),
    { kind: "domestic", warning: "Частное лицо из ЕС: IVA 21 % — сверьте с gestoría." });
  // Without the tax kind: by the country.
  assert.deepEqual(clientTreatment({ ...base, country: "US" }), { kind: "non_eu", warning: null });
  assert.deepEqual(clientTreatment({ ...base, country: "NL", taxId: "NL123456789B01" }), { kind: "eu_b2b", warning: null });
  assert.deepEqual(clientTreatment({ ...base }), { kind: "unknown", warning: null });
});
