// The order check itself: it passes the document's order, fails a swapped one and a missing fragment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inOrder } from "./print-order.ts";

const lines = ["FACTURA", "Número de factura DEAL/2026/1", "Base imponible", "total 100,00 EUR", "Total factura 121,00 EUR"];

test("порядок строк документа: по порядку проходит, переставленные и пропущенные — нет", () => {
  inOrder(lines, ["FACTURA", "Número de factura DEAL/2026/1", "Base imponible total 100,00 EUR", "Total factura 121,00 EUR"]);
  assert.throws(() => inOrder(lines, ["Total factura 121,00 EUR", "FACTURA"]), { message: "«FACTURA» стоит не после «Total factura 121,00 EUR»" });
  assert.throws(() => inOrder(lines, ["FACTURA", "Cuota IVA total"]), { message: "нет «Cuota IVA total»" });
  // One fragment twice needs it twice in the text.
  assert.throws(() => inOrder(lines, ["FACTURA", "FACTURA"]), { message: "«FACTURA» стоит не после «FACTURA»" });
});
