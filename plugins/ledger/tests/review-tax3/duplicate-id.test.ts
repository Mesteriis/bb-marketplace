// Review 3 of the second queue, finding 3 (probe twin, review 2 finding 5): an expense id already used in another project
// is refused, for the owner's «create» and for the agent's expense_create and expense_save — a twin would be counted
// apart from the filed composition that names the id, and a move has its own path (the expense's «Изменить»).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("id из другого проекта: expenses.create, expense_create и expense_save отклоняются с объяснением; в своём проекте save правит", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }, { kind: "project", id: "pb", clientId: "cl", name: "Проект Б" }]) await call("registry.add", row);
  const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  const refusal = { code: "conflict", message: "Расход inv-9 уже есть в другом проекте: перенести его — «Изменить» → «Где учитывать» у этого расхода." };
  await assert.rejects(call("expenses.create", { clientId: null, expense: { ...expense, projectId: "pb" } }), refusal);
  await assert.rejects(call("expense_create", { ...expense, projectId: "pb" }), refusal);
  await assert.rejects(call("expense_save", { ...expense, projectId: "pb" }), refusal);
  assert.deepEqual(bb.storage.database().prepare("SELECT project_id FROM ledger_expenses WHERE id='inv-9'").all().map((row: any) => row.project_id), ["pr"]);
  // In its own project the agent's save corrects it as before.
  await call("expense_save", { ...expense, basis: "Factura (исправлено)" });
  assert.equal(JSON.parse(String((bb.storage.database().prepare("SELECT details FROM ledger_expenses WHERE id='inv-9'").get() as any).details)).basis, "Factura (исправлено)");
});

// Review 4 of the second queue, finding 7: twins made before the refusal stay editable by the agent in their own project.
test("старый близнец: inv-9 уже есть в pr и pb — expense_save агента в pr правит свой расход, а не отклоняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }, { kind: "project", id: "pb", clientId: "cl", name: "Проект Б" }]) await call("registry.add", row);
  const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  // The twin of an earlier version, written past today's refusal.
  const db = bb.storage.database();
  const row = db.prepare("SELECT * FROM ledger_expenses WHERE id='inv-9'").get() as Record<string, unknown>;
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ledger_expenses (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...columns.map(column => column === "project_id" ? "pb" : column === "details" ? JSON.stringify({ ...expense, projectId: "pb" }) : row[column]) as never[]);
  await call("expense_save", { ...expense, basis: "Factura (исправлено)" });
  const details = (project: string) => JSON.parse(String((db.prepare("SELECT details FROM ledger_expenses WHERE id='inv-9' AND project_id=?").get(project) as any).details)).basis;
  assert.deepEqual([details("pr"), details("pb")], ["Factura (исправлено)", "Factura"]);
});

// Review of slice A: a repeat of an id in its own project says «уже существует», even when a twin of an earlier version is
// in another project (expenses.create and the agent's expense_create alike).
test("повтор id в своём проекте при близнеце в другом: «Расход с таким идентификатором уже существует.»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "project", id: "pr", clientId: "cl", name: "Проект Синтез" }, { kind: "project", id: "pb", clientId: "cl", name: "Проект Б" }]) await call("registry.add", row);
  const expense = { projectId: "pr", id: "inv-9", supplier: "Synthtools", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  const db = bb.storage.database();
  const row = db.prepare("SELECT * FROM ledger_expenses WHERE id='inv-9'").get() as Record<string, unknown>;
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ledger_expenses (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...columns.map(column => column === "project_id" ? "pb" : column === "details" ? JSON.stringify({ ...expense, projectId: "pb" }) : row[column]) as never[]);
  const refusal = { code: "conflict", message: "Расход с таким идентификатором уже существует." };
  await assert.rejects(call("expenses.create", { clientId: null, expense }), refusal);
  await assert.rejects(call("expense_create", expense), refusal);
});
