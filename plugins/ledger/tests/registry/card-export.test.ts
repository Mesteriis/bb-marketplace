// The card's PDF refuses a character outside the font by name before anything is laid out (as the invoices do; review 1 of
// the card, finding 3); the DOCX carries the text as written. Synthetic values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UnprintableError } from "../../src/adapters/bb/billing/pdf.ts";
import { cardFile } from "../../src/adapters/bb/registry/card-export.ts";

const record = { kind: "client" as const, id: "cl", businessId: "biz", name: "Cliente 🙂", taxId: "B12345678", card: { contacts: { web: "pago en ₿" } } };

test("PDF карточки: знак вне шрифта — отказ с его названием до вёрстки; DOCX — как введено", () => {
  assert.throws(() => cardFile(record, "es", "pdf", "2026-12-08"), (error: unknown) => error instanceof UnprintableError
    && /🙂/u.test(error.message) && /₿/u.test(error.message));
  const docx = cardFile(record, "es", "docx", "2026-12-08");
  assert.equal(docx.name, "datos-es-Cliente.docx");
  assert.ok(docx.bytes.length > 0);
});
