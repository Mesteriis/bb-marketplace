// Tax audit of 10.12.2026, item 7: a business recipient in the Canary Islands (Ceuta, Melilla) is outside the territory
// of Spanish IVA — art. 3.Uno with 3.Dos.1º a) and b) LIVA («en el Reino de España, Ceuta y Melilla»; «en el Reino de
// España, Canarias») — and a B2B service is located where the recipient is (art. 69.Uno.1º LIVA): not subject, no Spanish
// IVA, its base in 303 box 120 («operaciones no sujetas por reglas de localización»), as the AEAT's example with a client
// in the Canaries («no están sujetas al IVA por reglas de localización»). IGIC is not Ledger's. Ledger knows the territory by
// the postal code of the client's address (35, 38 — Canarias; 51 — Ceuta; 52 — Melilla), fixed at issue.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";
import { shown } from "../invoices/print-order.ts";

const box = (view: any, id: string) => view.boxes.find((row: any) => row.box === id)?.minor ?? null;
async function printed(call: any, id: string) {
  const file = await call("invoices.print", { id });
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true });
  return String(text).split("\n").map(line => line.trim());
}

test("п. 7: консультация 1 000 € предприятию в Лас-Пальмасе — счёт 1 000 € без IVA, ст. 69 на счёте, 303: поле 120 = 1 000, 07/09 = 0", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Canarias Síntesis S.L.", country: "ES", taxId: "B35000000",
    taxKind: "es_business", address: "Calle Triana 1, 35002 Las Palmas de Gran Canaria" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(invoice.totalMinor, "100000");
  assert.ok(shown(await printed(call, invoice.id), "Operación no sujeta al IVA español: art. 69 Ley 37/1992 (lugar de realización del servicio)"));
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["07", "09", "120"].map(id => [id, box(fourth, id)]), [["07", "0"], ["09", "0"], ["120", "100000"]]);
  assert.deepEqual(fourth.form349.rows, []);
});

test("п. 7: материковый клиент (València, 46001) — как раньше: 1 210 €, поля 07/09", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxId: "B00000000",
    taxKind: "es_business", address: "Calle Real 1, 46001 València" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(invoice.totalMinor, "121000");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["07", "09", "120"].map(id => [id, box(fourth, id)]), [["07", "100000"], ["09", "21000"], ["120", "0"]]);
});

test("п. 7: счёт, выпущенный при материковом адресе, после смены адреса на канарский — прежний: 1 210 €, поля 07/09", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  const card = (address: string) => call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES",
    taxId: "B00000000", taxKind: "es_business", address });
  await card("Calle Real 1, 46001 València");
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  await card("Calle Triana 1, 35002 Las Palmas de Gran Canaria");
  const listed = (await call("invoices.list", stand.scope)).find((row: any) => row.id === invoice.id);
  assert.equal(listed.totalMinor, "121000");
  const after = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["07", "09", "120"].map(id => [id, box(after, id)]), [["07", "100000"], ["09", "21000"], ["120", "0"]]);
  assert.deepEqual(after.boxes, before.boxes);
});
