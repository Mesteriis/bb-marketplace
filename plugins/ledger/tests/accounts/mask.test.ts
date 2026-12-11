import assert from "node:assert/strict";
import { test } from "node:test";
import { maskCards } from "../../src/core/accounts/statement.ts";

test("маска карт: только номера карт (Луна, 13–19 цифр) в карточной операции", () => {
  assert.equal(maskCards("Pago con tarjeta · Café · Tarjeta 4111111111111111"), "Pago con tarjeta · Café · Tarjeta •• 1111");
  assert.equal(maskCards("Pago con tarjeta · 4111 1111 1111 1111 MERCHANT"), "Pago con tarjeta · •• 1111 MERCHANT");
  assert.equal(maskCards("Card payment 5500000000000004"), "Card payment •• 0004");
  // Not a card number: the check digit fails.
  assert.equal(maskCards("Pago con tarjeta · 4111111111111112 MERCHANT"), "Pago con tarjeta · 4111111111111112 MERCHANT");
  // References outside a card operation stay whole.
  assert.equal(maskCards("Adeudo SEPA · N 4111111111111111 SINTETICA HOLDING"), "Adeudo SEPA · N 4111111111111111 SINTETICA HOLDING");
  assert.equal(maskCards("Transferencia recibida · LIQ. OP. N 999999999999999"), "Transferencia recibida · LIQ. OP. N 999999999999999");
  assert.equal(maskCards("Impuestos · NRC 0123456789012345678901"), "Impuestos · NRC 0123456789012345678901");
  // An IBAN inside a card operation is not a card.
  assert.equal(maskCards("Pago con tarjeta · ES91 2100 0418 4502 0005 1332"), "Pago con tarjeta · ES91 2100 0418 4502 0005 1332");
  // Revolut tells the card operation by its type.
  assert.equal(maskCards("Банкомат: Снятие 4111111111111111", true), "Банкомат: Снятие •• 1111");
  assert.equal(maskCards("Переводы: Получено 4111111111111111", false), "Переводы: Получено 4111111111111111");
});

test("маска карт: номера с пробелами и дефисами, номер после другого числа, сокращение TARJ.", () => {
  assert.equal(maskCards("Devolución tarjeta 5500 0055 5555 5559"), "Devolución tarjeta •• 5559");
  assert.equal(maskCards("Comisión tarjeta 4000-0566-5566-5556"), "Comisión tarjeta •• 5556");
  assert.equal(maskCards("Pago con tarjeta · *1111 4111111111111111"), "Pago con tarjeta · *1111 •• 1111");
  assert.equal(maskCards("COMPRA TARJ. 4111111111111111 MERCADONA"), "COMPRA TARJ. •• 1111 MERCADONA");
  assert.equal(maskCards("Pago con tarjeta · ES91 2100 0418 4502 0005 1332"), "Pago con tarjeta · ES91 2100 0418 4502 0005 1332");
});
