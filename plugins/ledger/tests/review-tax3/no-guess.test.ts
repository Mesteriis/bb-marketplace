// Review 3 of the second queue, finding 1 (probe m3): no recovery by a guess (supplier = legal name, date). Merged onto K1,
// a filed 303's list names a purchase by the expense's id: an expense moved before the log existed is found by that id
// alone; none found, or several with no logged move to tell — nothing is linked, the quarter says so, and the deduction
// an unidentified invoice would get elsewhere is never given silently.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { restart } from "../review1/restart.ts";
import { setup } from "../server/fixture.ts";

const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
  basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;

async function filed(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }, { kind: "project", id: "pb", clientId: "cl", name: "Проект Б" }]) await call("registry.add", row);
  await call("expenses.create", { clientId: null, expense });
  // The legal name differs from the supplier as written (probe m3, «legal»).
  await call("spainTax.classifyInvoice", { projectId: "pr", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools Sociedad Limitada", country: "ES", vatNumber: null, reference: "ST-9" });
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-21000", pendingMinor: "0", outcome: "compensate" });
  return { ...host, call, db: host.bb.storage.database() };
}

test("перенос до журнала, юрназвание ≠ поставщик: по id расхода — IV кв. 29 = 0, в журнал ничего не дописано", async t => {
  const { call, db, harness } = await filed(t);
  t.mock.timers.tick(60_000);
  await call("expenses.update", { projectId: "pr", expenseId: "inv-9", expense: { ...expense, projectId: "_general" } });
  db.exec("DELETE FROM ledger_expense_moves");
  const side = await restart(harness as never);
  await side.call("expenses.update", { projectId: "_general", expenseId: "inv-9", expense: { ...expense, projectId: "_general", vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  const q3 = await side.call("spainTax.quarter", { year: 2026, quarter: 3 });
  const q4 = await side.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q3, "29"), q3.afterFiling.rows, box(q4, "29")], ["21000", [], "0"]);
  assert.equal(side.db.prepare("SELECT count(*) AS n FROM ledger_expense_moves").get().n, 0);
});

test("сирота: расхода с id из зафиксированного состава нет — ничего не связано, в III кв. предупреждение", async t => {
  const { call, db } = await filed(t);
  db.prepare("UPDATE ledger_expenses SET id='inv-9x', details=json_set(details, '$.id', 'inv-9x') WHERE id='inv-9'").run();
  db.prepare("UPDATE ledger_spain_tax_invoices SET id=replace(id, 'inv-9', 'inv-9x'), body=json_set(body, '$.expenseId', 'inv-9x')").run();
  await call("registry.add", { kind: "project", id: "pc", clientId: "cl", name: "Проект В" });
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.ok(q3.issues.includes("Счёт inv-9 из состава 303 за III квартал 2026 не найден среди расходов — сверьте вручную."), JSON.stringify(q3.issues));
});

test("два расхода с одним id в поданном квартале (зонд twin): ничего не связано, предупреждение; вычет второго в IV кв. — не молча", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }, { kind: "project", id: "pb", clientId: "cl", name: "Проект Б" }]) await call("registry.add", row);
  await call("expenses.create", { clientId: null, expense });
  const db = host.bb.storage.database();
  // A twin an earlier version allowed (an agent's expense_save with another project): the same id, both of the III quarter.
  db.prepare("INSERT INTO ledger_expenses VALUES ('pb', 'inv-9', ?)").run(JSON.stringify({ ...expense, projectId: "pb", minor: "60500",
    vat: { baseMinor: "50000", rate: "21", vatMinor: "10500" } }));
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  // The twin is received in October after the filing.
  db.prepare("UPDATE ledger_expenses SET details=json_set(details, '$.vat.receivedOn', '2026-10-05') WHERE project_id='pb'").run();
  await call("registry.add", { kind: "project", id: "pc", clientId: "cl", name: "Проект В" });
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.ok(q3.issues.includes("Счёт inv-9 из состава 303 за III квартал 2026: расходов с этим номером несколько — сверьте вручную."), JSON.stringify(q3.issues));
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const twin = q4.rows.find((row: any) => row.expense?.projectId === "pb");
  assert.equal(twin?.deductibleMinor, "10500");
  assert.match(twin?.note ?? "", /Номер inv-9 совпадает со счётом из состава 303 за III квартал 2026 — сверьте вручную, не тот же ли это счёт\./u);
  assert.ok(q4.issues.includes("Synthtools: Номер inv-9 совпадает со счётом из состава 303 за III квартал 2026 — сверьте вручную, не тот же ли это счёт."), JSON.stringify(q4.issues));
});
