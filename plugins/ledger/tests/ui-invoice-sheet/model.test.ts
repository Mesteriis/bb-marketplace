// «Новый счёт» in a side sheet: which contracts it offers and how a saved draft reads as a document before its issue.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { contractOptions, pickContract, previewDocument, sheetAllowed } from "../../src/ui/invoice-sheet/model.ts";

const nb = " ";
const draft = (patch: Partial<InvoiceView>): InvoiceView => ({ id: "manual:1", source: "manual", clientId: "acme", contractId: "acme", number: "", year: 2026,
  issuedOn: "2026-12-10", dated: "issued", period: null, currency: "EUR", totalMinor: "780000", state: "draft", voided: null, lines: [], note: null, files: 0, revision: 1, ...patch } as InvoiceView);

test("the contracts the sheet offers: autónomo with a settlement currency, by client then contract", () => {
  const clients = [{ id: "b", name: "Vektor Systems" }, { id: "a", name: "Northstar Labs" }, { id: "c", name: "Orion Tech" }];
  const contracts = [{ id: "b1", clientId: "b", reference: "Fixed 2026" }, { id: "a2", clientId: "a", reference: "MSA 2026" }, { id: "a1", clientId: "a", reference: "Hourly 2025" },
    { id: "c1", clientId: "c", reference: "Трудовой договор" }, { id: "d1", clientId: "a", reference: "Без расчётов" }];
  const bindings = new Map<string, { contour: "autonomo" | "employment"; currency: string } | null>([["b1", { contour: "autonomo", currency: "EUR" }],
    ["a2", { contour: "autonomo", currency: "USD" }], ["a1", { contour: "autonomo", currency: "EUR" }], ["c1", { contour: "employment", currency: "RUB" }], ["d1", null]]);
  assert.deepEqual(contractOptions(clients, contracts, bindings), [
    { clientId: "a", clientName: "Northstar Labs", contractId: "a1", reference: "Hourly 2025", label: "Northstar Labs · Hourly 2025 · EUR", currency: "EUR" },
    { clientId: "a", clientName: "Northstar Labs", contractId: "a2", reference: "MSA 2026", label: "Northstar Labs · MSA 2026 · USD", currency: "USD" },
    { clientId: "b", clientName: "Vektor Systems", contractId: "b1", reference: "Fixed 2026", label: "Vektor Systems · Fixed 2026 · EUR", currency: "EUR" },
  ]);
});

test("the preview as a document: the number to come, the lines with quantity and price, the total", () => {
  const view = previewDocument(draft({ lines: [
    { kind: "other", description: "Услуги по разработке ПО", minor: "780000", vat: "client", quantity: { value: "120", unit: "h" }, unitPrice: "65" },
    { kind: "markup", description: "Надбавка", minor: "10000", vat: "client" }], totalMinor: "790000" }), "ACME/2026/3");
  assert.deepEqual(view, { number: "Номер при выпуске: ACME/2026/3", day: "10.12.2026",
    rows: [{ description: "Услуги по разработке ПО", quantity: "120 h", price: `65,00${nb}€`, sum: `7${nb}800,00${nb}€` },
      { description: "Надбавка", quantity: "", price: "", sum: `100,00${nb}€` }],
    totals: [], total: `7${nb}900,00${nb}€` });
  assert.equal(previewDocument(draft({}), null).number, "Номер будет присвоен при выпуске");
});

test("Spanish IVA and a retention stand between the lines and the total; a price keeps up to four decimals", () => {
  const view = previewDocument(draft({ baseMinor: "100000", totalMinor: "106000", retention: { rate: "15", minor: "15000" }, lines: [
    { kind: "other", description: "Consultoría", minor: "100000", vat: "domestic", rate: "21", vatMinor: "21000", quantity: { value: "7.5" }, unitPrice: "133.3333" }] }), null);
  assert.deepEqual(view.rows, [{ description: "Consultoría", quantity: "7,5", price: `133,3333${nb}€`, sum: `1${nb}000,00${nb}€` }]);
  assert.deepEqual(view.totals, [["База", `1${nb}000,00${nb}€`], ["IVA", `210,00${nb}€`], ["Удержание IRPF 15 %", `−150,00${nb}€`]]);
  assert.equal(view.total, `1${nb}060,00${nb}€`);
});

test("the sheet opens for a session that reads the registry and writes the archive; any other is led to «Счета»", () => {
  assert.equal(sheetAllowed(["registry", "archive", "expenses"]), true);
  assert.equal(sheetAllowed(["registry"]), false);
  assert.equal(sheetAllowed(["archive"]), false);
  assert.equal(sheetAllowed([]), false);
});

test("the contract chosen at opening: the one named, else the only one of the context's client, else the only one there is", () => {
  const option = (clientId: string, contractId: string) => ({ clientId, clientName: clientId, contractId, reference: contractId, label: contractId, currency: "EUR" });
  const options = [option("north", "n1"), option("north", "n2"), option("vektor", "v1")];
  assert.equal(pickContract(options, "n2", "vektor")?.contractId, "n2");
  assert.equal(pickContract(options, "", "vektor")?.contractId, "v1");
  // Several contracts of the client: none is chosen for the owner — an invoice on the wrong contract is undone only by a void.
  assert.equal(pickContract(options, "", "north"), undefined);
  // A client with no contract the sheet offers gets no other client's contract chosen for it.
  assert.equal(pickContract([option("north", "n1")], "", "orion"), undefined);
  assert.equal(pickContract(options, "", undefined), undefined);
  assert.equal(pickContract([option("north", "n1")], "", undefined)?.contractId, "n1");
  assert.equal(pickContract(options, "gone", undefined), undefined);
});
