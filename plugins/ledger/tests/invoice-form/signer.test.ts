// Form 2, the name under the signature line: the signatory of the business's organisation card when it is set, fixed in
// the invoice at issue (a later edit of the card never reaches an issued invoice); else the business's name, as before.
// Synthetic values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { inOrder, shown } from "../invoices/print-order.ts";

const text = async (file: { contentBase64: string }) =>
  String((await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true })).text);

test("подпись формы 2: подписант карточки фиксируется при выпуске; без него — имя предпринимателя", { timeout: 120_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const plain = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }]);
  inOrder(await text(await stand.call("invoices.print", { id: plain.id })), ["SIGNATURE / FIRMA Синтетический предприниматель"]);

  const business = (await stand.call("registry.list", { kind: "business" })).items[0];
  const signed = { ...business, card: { signatory: { basis: "position", name: "Juan Sintético", position: "Administrador" } } };
  await stand.call("registry.update", { record: signed, expected: business });
  const invoice = await stand.issue("2026-12-02", [{ description: "Consultoría", minor: "10000" }]);
  const first = await stand.call("invoices.print", { id: invoice.id });
  inOrder(await text(first), ["SIGNATURE / FIRMA Juan Sintético, Administrador"]);
  // The card changes; the issued invoice, printed again from its record, keeps the signer of its issue.
  await stand.call("registry.update", { record: { ...signed, card: { signatory: { basis: "own", name: "Otro Firmante" } } }, expected: signed });
  db.exec("DELETE FROM ledger_invoice_prints");
  const again = await text(await stand.call("invoices.print", { id: invoice.id }));
  inOrder(again, ["SIGNATURE / FIRMA Juan Sintético, Administrador"]);
  assert.equal(shown(again, "Otro Firmante"), false);
  // The earlier invoice (issued without a signatory) keeps the business's name.
  db.exec("DELETE FROM ledger_invoice_prints");
  inOrder(await text(await stand.call("invoices.print", { id: plain.id })), ["SIGNATURE / FIRMA Синтетический предприниматель"]);
});
