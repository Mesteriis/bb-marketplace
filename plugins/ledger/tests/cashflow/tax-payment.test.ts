import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveLabel } from "../../src/core/personal/label.ts";
import { isAeatTaxPayment } from "../../src/core/personal/tax-payment.ts";

test("«Pago de impuestos» узнаётся в любом написании, похожие слова — нет", () => {
  assert.equal(isAeatTaxPayment("Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111"), true);
  assert.equal(isAeatTaxPayment("PAGO DE IMPUESTOS NRC 0000AAAA1111"), true);
  assert.equal(isAeatTaxPayment("Pago  de   Impuestos"), true);
  assert.equal(isAeatTaxPayment("Pago de recibo"), false);
  assert.equal(isAeatTaxPayment("Impuestos municipales"), false);
});

test("налоговый платёж по умолчанию — «Налоги и сборы», сфера autónomo, даже с личного счёта", () => {
  const base = { owner: null, rule: null, transfer: false, clientPayment: false, salary: false };
  assert.deepEqual(effectiveLabel({ ...base, minor: "-150000", purpose: "personal", taxPayment: true }),
    { sphere: "business", category: "taxes", reason: null, source: "default" });
  // The owner's word and a rule still win; a refund (credit) is not a payment.
  assert.deepEqual(effectiveLabel({ ...base, minor: "-150000", purpose: "personal", taxPayment: true, owner: { sphere: "personal" } }),
    { sphere: "personal", category: "taxes", reason: null, source: "owner" });
  assert.deepEqual(effectiveLabel({ ...base, minor: "150000", purpose: "personal", taxPayment: true }),
    { sphere: "personal", category: null, reason: null, source: "default" });
});
