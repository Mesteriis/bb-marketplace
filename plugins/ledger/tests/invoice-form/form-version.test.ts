// The printed form is fixed at issue (the owner's choice of 08.12.2026, form 2): an invoice or a rectifying invoice issued
// before this slice prints the earlier form byte for byte (sha256 taken from the code before the change); one issued now
// carries `printForm: 2` and prints the new form; the documents at an invoice (an act) keep their bytes. Synthetic data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { settlementStand } from "../settlements/fixture.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");
/** The PDFs of the code before this slice (fc1c1ee1), for this stand's invoice, rectification and act. */
const before = {
  invoice: "53794e0c21139cbc321cf595cf2e7d69aba688853d119bc66487ee5da82f6d27",
  rectification: "aeae64e1f4a4953c8ff5aaa0bc27741a2f7376dae5258f49c8bb67414627f7c7",
  act: "1939ff96a449f62c01447b4b69b451ed37d7029657c2f82d5e0d855115054162",
};

async function issuedSet(t: Parameters<typeof settlementStand>[0]) {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const issued = await stand.issue("2026-12-04", [{ description: "Desarrollo de software", minor: "100000" }], { period: "2026-11", note: "Nota sintética" });
  const id = issued.id.slice("manual:".length);
  const input = { id, on: "2026-12-21", reason: "Corrección sintética", lines: [{ index: 0, minor: "-10000" }] };
  await stand.call("invoices.rectify", { requestId: "11111111-1111-4111-8111-111111111111", ...input,
    confirmation: (await stand.call("invoices.previewRectify", input)).token });
  const doc = { invoiceId: issued.id, kind: "act", on: "2026-12-05" };
  await stand.call("invoices.createDocument", { requestId: "22222222-2222-4222-8222-222222222222", ...doc,
    confirmation: (await stand.call("invoices.previewDocument", doc)).token });
  const print = async (printId: string) => Buffer.from((await stand.call("invoices.print", { id: printId })).contentBase64, "base64");
  return { stand, db, id, invoiceId: issued.id, print };
}

test("выпущенные до среза: без метки формы — прежняя форма побайтно (счёт, исправительный, акт)", { timeout: 120_000 }, async t => {
  const { db, invoiceId, print } = await issuedSet(t);
  // As written by the code before: no mark of the form, no kept PDF (a copy restored from before the prints).
  db.exec("UPDATE ledger_invoices SET body=json_remove(body, '$.printForm')");
  db.exec("UPDATE ledger_invoice_rectifications SET body=json_remove(body, '$.printForm')");
  db.exec("DELETE FROM ledger_invoice_prints");
  assert.equal(sha(await print(invoiceId)), before.invoice);
  assert.equal(sha(await print("11111111-1111-4111-8111-111111111111")), before.rectification);
  assert.equal(sha(await print("22222222-2222-4222-8222-222222222222")), before.act);
});

test("выпущенные теперь: метка printForm 2 в записи — новая форма счёта и исправительного; акт — прежний", { timeout: 120_000 }, async t => {
  const { db, id, invoiceId, print } = await issuedSet(t);
  // The issue and the rectification set the mark of form 2.
  const mark = (table: string, key: string) => db.prepare(`SELECT json_extract(body, '$.printForm') AS form FROM ${table} WHERE id=?`).get(key)!.form;
  assert.equal(mark("ledger_invoices", id), 2);
  assert.equal(mark("ledger_invoice_rectifications", "11111111-1111-4111-8111-111111111111"), 2);
  const invoice = await print(invoiceId);
  assert.notEqual(sha(invoice), before.invoice);
  const lines = await pdfLines(invoice);
  assert.equal(lines[0], "ISSUER / EMISOR");
  for (const value of ["INVOICE / FACTURA", "Синтетический предприниматель", "DEAL/2026/1", "INVOICE NUMBER / NÚMERO DE FACTURA",
    "BANK DETAILS / DATOS BANCARIOS"]) assert.ok(lines.includes(value), `${value}\n${lines.join("\n")}`);
  const rectification = await pdfLines(await print("11111111-1111-4111-8111-111111111111"));
  assert.ok(rectification.includes("CORRECTIVE INVOICE / FACTURA RECTIFICATIVA"), rectification.join("\n"));
  assert.equal(sha(await print("22222222-2222-4222-8222-222222222222")), before.act);
});
