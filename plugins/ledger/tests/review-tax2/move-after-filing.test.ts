// Review 2 of the second queue, finding 1 through RPC (probes t8, t8b): an invoice of a filed 303 moved to another project
// (and given a date of receipt, in either order) stays in its filed quarter — no second 210 € in the IV quarter, no false
// «не вошло в декларацию» in the III.
import assert from "node:assert/strict";
import { test } from "node:test";
import { restart } from "../review1/restart.ts";
import { setup } from "../server/fixture.ts";

const cases = [
  { name: "проект → общие, затем дата получения", start: "pr", steps: [{ projectId: "_general", received: true }] },
  { name: "дата получения, затем проект → общие", start: "pr", steps: [{ projectId: "pr", received: true }, { projectId: "_general", received: true }] },
  { name: "общие → проект с датой получения", start: "_general", steps: [{ projectId: "pr", received: true }] },
  { name: "туда и обратно", start: "pr", steps: [{ projectId: "_general", received: true }, { projectId: "pr", received: true }] },
];

for (const own of cases) test(`перенос после подачи III кв.: ${own.name} — IV кв. 29 = 0, III кв. без строк «после фиксации»`, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }]) await call("registry.add", row);
  const expense = { projectId: own.start, id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: own.start, expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-21000", pendingMinor: "0", outcome: "compensate" });
  let from = own.start;
  for (const step of own.steps) {
    t.mock.timers.tick(60_000);
    await call("expenses.update", { projectId: from, expenseId: "inv-9", expense: { ...expense, projectId: step.projectId,
      vat: step.received ? { ...expense.vat, receivedOn: "2026-10-05" } : expense.vat } });
    from = step.projectId;
  }
  const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q3, "29"), q3.afterFiling.rows], ["21000", []]);
  assert.deepEqual([box(q4, "29"), box(q4, "110"), q4.rows.filter((row: any) => row.id === "inv-9")], ["0", "21000", []]);
});

test("миграция: перенос, сделанный до журнала переносов, находится по номеру, поставщику и дате; повтор ничего не добавляет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock, bb, harness } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }]) await call("registry.add", row);
  const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: "pr", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-21000", pendingMinor: "0", outcome: "compensate" });
  t.mock.timers.tick(60_000);
  await call("expenses.update", { projectId: "pr", expenseId: "inv-9", expense: { ...expense, projectId: "_general" } });
  // What an earlier version left: the move made, nothing logged.
  const db = bb.storage.database();
  db.exec("DELETE FROM ledger_expense_moves");
  await call("expenses.update", { projectId: "_general", expenseId: "inv-9", expense: { ...expense, projectId: "_general", vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;
  // The update to this version: the start finds the move by the expense's id, supplier and date.
  const side = await restart(harness as never);
  assert.equal(box(await side.call("spainTax.quarter", { year: 2026, quarter: 4 }), "29"), "0");
  assert.deepEqual((await side.call("spainTax.quarter", { year: 2026, quarter: 3 })).afterFiling.rows, []);
  const logged = () => side.db.prepare("SELECT from_key, to_key FROM ledger_expense_moves").all().map((row: any) => [row.from_key, row.to_key]);
  assert.deepEqual(logged(), [["pr\u0000inv-9", "_general\u0000inv-9"]]);
  const again = await restart(side.harness as never);
  await again.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(again.db.prepare("SELECT count(*) AS n FROM ledger_expense_moves").get().n, 1);
});

test("копия: журнал переносов сохраняется в снимке и восстанавливается; испорченная строка отклоняется", async t => {
  const { capture, decode, restore } = await import("../../src/adapters/bb/backup/snapshot.ts");
  const { bb } = await setup(t);
  const source = bb.storage.database();
  source.prepare("INSERT INTO ledger_expense_moves (from_key, to_key, at) VALUES (?, ?, ?)").run("pr\u0000inv-9", "_general\u0000inv-9", "2026-10-25T10:01:00.000Z");
  const ledger = (storage: typeof source) => ({ exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) }) as never;
  const snapshot = decode(capture(ledger(source), "2026-12-03T10:00:00.000Z", 64 * 1024 * 1024));
  assert.deepEqual(snapshot.tables.ledger_expense_moves.map(row => [row[1], row[2]]), [["pr\u0000inv-9", "_general\u0000inv-9"]]);
  const target = (await setup(t)).bb.storage.database();
  restore(ledger(target), snapshot);
  assert.deepEqual(target.prepare("SELECT from_key, to_key FROM ledger_expense_moves").all().map(row => [...Object.values(row as object)]),
    [["pr\u0000inv-9", "_general\u0000inv-9"]]);
  const broken = structuredClone(snapshot);
  broken.tables.ledger_expense_moves[0][2] = "pr\u0000inv-9";
  const other = (await setup(t)).bb.storage.database();
  assert.throws(() => restore(ledger(other), broken));
});

// Merged onto K1 (2e388b8d): the pin reads the filing's list — provisional, or recorded by the owner — not a frozen view.
test("подача, записанная владельцем (recordFiling): перенос и дата получения — IV кв. 29 = 0, III кв. без строк", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }]) await call("registry.add", row);
  const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: "pr", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  const filing = { model: "303", year: 2026, quarter: 3, filedOn: "2026-10-20" };
  const preview = await call("spainTax.previewFiling", filing);
  assert.deepEqual(preview.included.map((row: any) => row.key), ["purchase:inv-9"]);
  await call("spainTax.recordFiling", { ...filing, choices: Object.fromEntries(preview.choose.map((row: any) => [row.key, "in"])), confirmation: preview.token });
  t.mock.timers.tick(60_000);
  await call("expenses.update", { projectId: "pr", expenseId: "inv-9", expense: { ...expense, projectId: "_general", vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q3, "29"), q3.afterFiling.rows], ["21000", []]);
  assert.deepEqual([box(q4, "29"), q4.rows.filter((row: any) => row.id === "inv-9")], ["0", []]);
  assert.deepEqual((await call("expenses.compensationLedger", { year: 2026 })).rows[0].filedIn, { year: 2026, quarter: 3, deducted: true });
});
