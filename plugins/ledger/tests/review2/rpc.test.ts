// Review 2 of the installed fixes through the server: q2 (303 paid by its exact debit in the 130's window), q7 (model 100
// paid whole in June) and one answer per obligation whichever reader and month asks (the budget of October, November,
// December and «Обзор»).
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const esAccount = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], requisites: sepa };
const taxRows = (view: BudgetMonthView) => view.ES.mandatory.rows.filter(row => row.kind === "tax").map(row => [row.key, row.minor, row.status]);

async function stand(t: TestContext, now: string) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  const token = await host.unlock();
  const call: Call = (method, input = {}) => host.rpc(method, { token, ...input }) as never;
  const statement = async (lines: string[]) => {
    const { id } = await call<{ id: string }>("accounts.create", esAccount);
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
    return id;
  };
  return { ...host, call, statement };
}

/** q2: III quarter — an invoice of 1 000 € (303 = 210 €), paid by the bank; 130 by Ledger's estimate. */
async function q2(t: TestContext, lines: string[]) {
  const own = await stand(t, "2026-12-03T10:00:00Z");
  await own.call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await own.call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await own.call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = own.bb.storage.database();
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-08', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  const es = await own.statement(["in1,2026-08-10,1210.00,EUR,Transferencia Cliente Síntesis", ...lines]);
  db.prepare("INSERT INTO ledger_bank_payments VALUES (?, 'in1', 'arch', 2026, 7, '121000', '0', 'x', '{}')").run(es);
  return { ...own, es };
}

test("q2: 303 оплачен точно 210 € в общем с 130 окне, 130 — 150 € не той суммой: 303 оплачен везде; 130 «требует сверки», а не долг и не «оплачен»", async t => {
  const { call } = await q2(t, ["t303,2026-10-19,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111", "t130,2026-10-20,-150.00,EUR,Pago de impuestos · Nrc. 0000BBBB2222"]);
  const october = taxRows(await call<BudgetMonthView>("budget.month", { month: "2026-10" }));
  assert.deepEqual(october.filter(row => String(row[0]).startsWith("303")), [["303:2026-10-20", "21000", "paid"]]);
  assert.deepEqual(october.filter(row => String(row[0]).startsWith("130")).map(row => row[2]), ["review"]);
  const december = taxRows(await call<BudgetMonthView>("budget.month", { month: "2026-12" }));
  assert.equal(december.some(row => String(row[0]).startsWith("303")), false);
  assert.deepEqual(december.filter(row => String(row[0]).startsWith("130:2026-10-20")).map(row => row[2]), ["review"]);
  const view = await call<CashflowView>("cashflow.view");
  const lines = view.spain.envelopes.find(row => row.id === "taxes")!.lines.map(row => row.label);
  assert.equal(lines.some(label => /303 · III/u.test(label)), false, JSON.stringify(lines));
  assert.equal(view.taxTarget.quarters[2].state, "review");
});

test("q2: 303 оплачен точно 210 €, 130 не оплачен — 303 оплачен; 130 — долг (его деньгами 303 не закрыт)", async t => {
  const { call } = await q2(t, ["t303,2026-10-19,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111"]);
  const december = taxRows(await call<BudgetMonthView>("budget.month", { month: "2026-12" }));
  assert.equal(december.some(row => String(row[0]).startsWith("303")), false);
  assert.deepEqual(december.filter(row => String(row[0]).startsWith("130:2026-10-20")).map(row => row[2]), ["overdue"]);
  assert.equal((await call<CashflowView>("cashflow.view")).taxTarget.quarters[2].state, "overdue");
});

async function q7(t: TestContext, now: string, lines: string[]) {
  const own = await stand(t, now);
  await own.call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [] });
  await own.call("irpf.saveFiling", { year: 2026, filing: "joint" });
  await own.statement(lines);
  assert.equal((await own.call<{ resultMinor: string }>("irpf.annual", { year: 2026 })).resultMinor, "512925");
  return own;
}

test("q7: модель 100 за 2026 (5 129,25 €) уплачена целиком 29.06.2027 — в ноябре 2027 второго взноса нет, оба взноса оплачены", async t => {
  const { call } = await q7(t, "2027-11-10T10:00:00Z", ["a,2027-06-29,-5129.25,EUR,Pago de impuestos · Nrc. 0000AAAA1111"]);
  assert.deepEqual(taxRows(await call<BudgetMonthView>("budget.month", { month: "2027-11" })), [["100:2026:2", "205170", "paid"]]);
  assert.deepEqual(taxRows(await call<BudgetMonthView>("budget.month", { month: "2027-06" })), [["100:2026:1", "307755", "paid"]]);
});

test("q7: взносы банком в срок — январь 2028 без строк модели 100", async t => {
  const { call } = await q7(t, "2028-01-10T10:00:00Z",
    ["a,2027-06-29,-3077.55,EUR,Pago de impuestos · Nrc. 0000AAAA1111", "b,2027-11-04,-2051.70,EUR,Pago de impuestos · Nrc. 0000BBBB2222"]);
  assert.deepEqual(taxRows(await call<BudgetMonthView>("budget.month", { month: "2028-01" })).filter(row => String(row[0]).startsWith("100")), []);
});

test("один ответ: первый взнос 100 оплачен в июне, во втором окне 300 € не той суммой — «требует сверки» в октябре, ноябре и декабре одинаково", async t => {
  const { call } = await q7(t, "2027-12-10T10:00:00Z",
    ["a,2027-06-29,-3077.55,EUR,Pago de impuestos · Nrc. 0000AAAA1111", "b,2027-10-26,-300.00,EUR,Pago de impuestos · Nrc. 0000BBBB2222"]);
  const rows = async (month: string) => taxRows(await call<BudgetMonthView>("budget.month", { month })).filter(row => String(row[0]).startsWith("100"));
  assert.deepEqual(await rows("2027-06"), [["100:2026:1", "307755", "paid"]]);
  assert.deepEqual(await rows("2027-10"), []);
  assert.deepEqual(await rows("2027-11"), [["100:2026:2", "205170", "review"]]);
  // Today's month carries what is still open, with the same answer.
  assert.deepEqual(await rows("2027-12"), [["100:2026:2", "205170", "review"]]);
  const november = await call<BudgetMonthView>("budget.month", { month: "2027-11" });
  const row = november.ES.mandatory.rows.find(item => item.key === "100:2026:2")!;
  assert.equal(row.reconcile?.obligation, "100:2026");
  assert.deepEqual(row.reconcile?.candidates.map(item => [item.date, item.minor]), [["2027-10-26", "30000"]]);
});
