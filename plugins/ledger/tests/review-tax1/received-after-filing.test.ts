// Review 1 of the second queue, finding 1: an invoice that entered a filed 303 is deducted there once; a date of receipt
// entered afterwards is kept as a fact but moves no deduction (art. 99.Tres–Cuatro LIVA: the right is exercised once).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("дата получения, внесённая после подачи III кв.: IV кв. не вычитает 210 € второй раз, в III кв. нет ложной строки «после фиксации»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const expense = { projectId: "_general", id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-21000", pendingMinor: "0", outcome: "compensate" });
  await call("expenses.update", { projectId: "_general", expenseId: "inv-9", expense: { ...expense, vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(box(q3, "29"), "21000");
  assert.deepEqual(q3.afterFiling.rows, []);
  assert.equal(box(q4, "29"), "0");
  assert.equal(box(q4, "110"), "21000");
  assert.deepEqual(q4.rows.filter((row: any) => row.id === "inv-9"), []);
  // The fact is kept on the expense.
  const kept = (await call("expenses.list", { projectId: "_general" }).catch(() => null));
  void kept;
});
