// Tax audit of 10.12.2026, item 7: a business recipient in the Canary Islands (Ceuta, Melilla) is outside the territory
// of Spanish IVA — art. 3.Uno with 3.Dos.1º a) and b) LIVA («en el Reino de España, Ceuta y Melilla»; «en el Reino de
// España, Canarias») — and a B2B service is located where the recipient is (art. 69.Uno.1º LIVA): not subject, no Spanish
// IVA, its base in 303 box 120 («operaciones no sujetas por reglas de localización»), as the AEAT's example with a client
// in the Canaries («no están sujetas al IVA por reglas de localización»). IGIC is not Ledger's. Ledger knows the territory by
// the owner's explicit mark on the business client's card (review of report C); the postal code of the address (35, 38 —
// Canarias; 51 — Ceuta; 52 — Melilla) is only a hint to check it. Fixed at issue.
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";
import { shown } from "../invoices/print-order.ts";

const box = (view: any, id: string) => view.boxes.find((row: any) => row.box === id)?.minor ?? null;
const shown_ = (text: string) => text.includes("Operación no sujeta al IVA español: art. 69 Ley 37/1992");
async function printed(call: any, id: string) {
  const file = await call("invoices.print", { id });
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true });
  return String(text).split("\n").map(line => line.trim());
}

const card = (call: any, name: string, address: string, taxKind = "es_business") => call("registry.update", { kind: "client", id: "client", businessId: "biz",
  name, country: "ES", taxId: "B35000000", taxKind, address });
async function preview(stand: any, issuedOn: string) {
  const draft = await stand.call("invoices.createDraft", { requestId: crypto.randomUUID(), fields: { ...stand.scope, issuedOn, period: null, currency: "EUR", note: "",
    lines: [{ vat: "client", description: "Consultoría", minor: "100000" }] } });
  return stand.call("invoices.previewIssue", { id: draft.id.slice("manual:".length) });
}
const hint = "Адрес клиента похож на Канары (индекс 35…/38…): проверьте территорию в карточке клиента. Пока она не задана, IVA начисляется как обычно.";

// Review of report C, item 1: no invoice goes without Spanish IVA on a guess. The territory is the owner's explicit mark on
// the card of a business client; the postal code is a hint only.
test("п. 7: «Apartado de correos 35210, 28001 Madrid» — клиент в Мадриде, счёт 1 210 € с IVA", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await card(stand.call, "Madrid Síntesis S.L.", "Apartado de correos 35210, 28001 Madrid");
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(invoice.totalMinor, "121000");
});

test("п. 7: Лас-Пальмас без признака — 1 210 € с IVA и подсказка в предпросмотре и карточке; с признаком «Канары» — 1 000 €, поле 120, решение в предпросмотре", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await card(call, "Canarias Síntesis S.L.", "Calle Triana 1, 35002 Las Palmas de Gran Canaria");
  assert.ok((await preview(stand, "2026-12-01")).warnings.includes(hint));
  assert.deepEqual(await call("spainTax.clientTerritory", { clientId: "client" }), { clientId: "client", territory: null, hint });
  const taxed = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(taxed.totalMinor, "121000");
  await call("spainTax.setClientTerritory", { clientId: "client", territory: "canarias" });
  assert.deepEqual(await call("spainTax.clientTerritory", { clientId: "client" }), { clientId: "client", territory: "canarias", hint: null });
  const shown = await preview(stand, "2026-12-02");
  assert.ok(shown.warnings.includes("Без испанского IVA: получатель на Канарах, ст. 69.Uno.1º LIVA."));
  assert.ok(!shown.warnings.includes(hint));
  const free = await stand.issue("2026-12-02", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(free.totalMinor, "100000");
  const file = await call("invoices.print", { id: free.id });
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true });
  assert.ok(shown_(String(text)));
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  // The invoice taxed before the mark keeps its IVA; the one after it is in 120.
  assert.deepEqual(["07", "09", "120"].map(id => [id, box(fourth, id)]), [["07", "100000"], ["09", "21000"], ["120", "100000"]]);
  assert.deepEqual(fourth.form349.rows, []);
});

test("п. 7: признак территории только у предприятия — частному лицу отказ (ст. 69.Uno.2º: услуга B2C остаётся в Испании с IVA)", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await card(stand.call, "Particular Síntesis", "Calle Triana 1, 35002 Las Palmas de Gran Canaria", "es_individual");
  await assert.rejects(stand.call("spainTax.setClientTerritory", { clientId: "client", territory: "canarias" }),
    { message: "Территория вне IVA задаётся только клиенту-предприятию в Испании: частному лицу услуга оказывается в Испании с IVA (ст. 69.Uno.2º LIVA)." });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "100000" }]);
  assert.equal(invoice.totalMinor, "121000");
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
