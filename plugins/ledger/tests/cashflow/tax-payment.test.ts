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

test("gastos de difícil justificación: 5 % до 2 000 €, в IV квартале 2026 — 10 % до 3 000 € (RDL 43/2026)", async () => {
  const { simplifiedAllowance } = await import("../../src/core/tax-forecast/irpf.ts");
  assert.equal(simplifiedAllowance(3_000_000n, 2026, 3), 150_000n);
  assert.equal(simplifiedAllowance(5_000_000n, 2026, 2), 200_000n);
  assert.equal(simplifiedAllowance(3_000_000n, 2026, 4), 300_000n);
  assert.equal(simplifiedAllowance(2_000_000n, 2026, 4), 200_000n);
  assert.equal(simplifiedAllowance(-100n, 2026, 3), 0n);
});
